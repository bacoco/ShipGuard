import ast
import io
import re
import tokenize

STRING = re.compile(r"([A-Za-z]*)('''|\"\"\"|'|\")(.*)\2\Z", re.DOTALL)
ESCAPE = re.compile(r"\\(\n|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|N\{[^}]*\}|[0-7]{1,3}|[\\'\"abfnrtv])")
FLAG = re.compile(r"-[A-Za-z]*[cepE].*|--(eval|print|command|execute)(=.*)?|-", re.DOTALL)
DATABASE = {"execute", "executemany", "executescript"}
PAGE = {"evaluate": 0, "evaluate_handle": 0, "evaluate_all": 0, "add_init_script": 0, "wait_for_function": 0,
        "execute_script": 0, "execute_async_script": 0, "eval_on_selector": 1, "eval_on_selector_all": 1}
PASSING = {"compile", "dedent", "cleandoc", "which", "str", "Path", "text"}
SAME = {"strip", "lstrip", "rstrip", "replace", "format", "format_map", "encode", "expandtabs"}
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)


class Reader:
    def __init__(self, tree, lines, tokens):
        self.lines = lines
        self.strings = {token.start: index for index, token in enumerate(tokens) if token.type == tokenize.STRING}
        self.tokens = tokens
        self.scopes = [{"parent": None, "names": {}}]
        self.attributes, self.returns, self.calls, self.sinks, self.returned = {}, {}, {}, [], []
        self.known = {node.name for node in ast.walk(tree) if isinstance(node, FUNCTIONS[:2])}
        self.visit(tree, 0)

    def place(self, line, offset):
        return line, len(self.lines[line - 1].encode("utf-8")[:offset].decode("utf-8", "replace")) + 1

    def constant(self, node):
        start = self.place(node.lineno, node.col_offset)
        fallback = {"text": node.value, "runs": [[0, *start, 0]]}
        index = self.strings.get((start[0], start[1] - 1))
        if index is None:
            return fallback
        value, runs = [], []
        end = self.place(node.end_lineno, node.end_col_offset)
        for token in self.tokens[index:]:
            if (token.start[0], token.start[1] + 1) >= end:
                break
            if token.type != tokenize.STRING:
                continue
            match = STRING.match(token.string)
            if not match:
                return fallback
            line, column = token.start[0], token.start[1] + 1 + match.start(3)
            runs.append([len(value), line, column, 1])
            body, cursor = match.group(3), 0
            while cursor < len(body):
                escape = ESCAPE.match(body, cursor) if "r" not in match.group(1).lower() else None
                size = escape.end() - cursor if escape else 1
                if escape:
                    decoded = "" if escape.group(1) == "\n" else ast.literal_eval('"""' + escape.group(0) + '"""')
                    value.extend(decoded)
                else:
                    value.append(body[cursor])
                if body[cursor + size - 1] == "\n":
                    line, column = line + 1, 1
                else:
                    column += size
                cursor += size
                if escape or body[cursor - 1] == "\n":
                    runs.append([len(value), line, column, 1])
        return {"text": node.value, "runs": runs} if "".join(value) == node.value else fallback

    def joined(self, node):
        cursor, parts = (node.lineno, self.place(node.lineno, node.col_offset)[1] - 1), []
        for part in node.values:
            if isinstance(part, ast.FormattedValue):
                parts.append(self.value(part.value) if part.format_spec is None else None)
                continue
            runs, offset = [], 0
            for piece in part.value.splitlines(True):
                shown = piece.strip().replace("{", "{{").replace("}", "}}")
                line, column = cursor
                while shown and line <= node.end_lineno:
                    found = self.lines[line - 1].find(shown, column)
                    if found >= 0:
                        lead = offset + len(piece) - len(piece.lstrip())
                        runs.append([lead, line, found + 1, 1])
                        for index, brace in enumerate(re.finditer(r"\{\{|\}\}", shown)):
                            runs.append([lead + brace.end() - index - 1, line, found + brace.end() + 1, 1])
                        cursor = (line, found + len(shown))
                        break
                    line, column = line + 1, 0
                else:
                    runs.append([offset, *cursor[:1], cursor[1] + 1, 0])
                offset += len(piece)
            parts.append({"text": part.value, "runs": runs or [[0, node.lineno, 1, 0]]})
        return {"cat": parts}

    def value(self, node):
        if isinstance(node, ast.Constant):
            return self.constant(node) if isinstance(node.value, str) else None
        if isinstance(node, ast.JoinedStr):
            return self.joined(node)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            return {"cat": [self.value(node.left), self.value(node.right)]}
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mod, ast.Mult)):
            return self.value(node.left)
        if isinstance(node, ast.Name):
            return {"ref": node.id, "scope": self.scope}
        if isinstance(node, ast.IfExp):
            return {"any": [self.value(node.body), self.value(node.orelse)]}
        if isinstance(node, ast.BoolOp):
            return {"any": [self.value(item) for item in node.values]}
        if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
            return {"list": [self.value(item) for item in node.elts]}
        if isinstance(node, ast.Dict):
            return {"list": [self.value(item) for item in node.values]}
        if isinstance(node, ast.Starred):
            return {"spread": self.value(node.value)}
        if isinstance(node, (ast.NamedExpr, ast.Await)):
            return self.value(node.value)
        if isinstance(node, ast.Subscript):
            return {"item": self.value(node.value)}
        if isinstance(node, ast.Attribute):
            if node.attr == "executable" and getattr(node.value, "id", None) == "sys":
                return {"text": "python3", "runs": [[0, node.lineno, 1, 0]]}
            return {"attr": node.attr}
        if isinstance(node, ast.Call):
            name = getattr(node.func, "attr", None) or getattr(node.func, "id", None)
            if name == "join" and isinstance(node.func, ast.Attribute) and len(node.args) == 1:
                return {"join": self.value(node.func.value), "of": self.value(node.args[0])}
            if name in self.known:
                return {"call": name}
            if name in PASSING and node.args:
                return self.value(node.args[0])
            if name in SAME and isinstance(node.func, ast.Attribute):
                return self.value(node.func.value)
        return None

    def bind(self, target, value, append=False):
        if isinstance(target, ast.Name):
            names = self.scopes[self.scope]["names"].setdefault(target.id, [])
            if append and names:
                names[-1] = {"cat": [names[-1], value]}
            else:
                names.append(value)
        elif isinstance(target, ast.Attribute):
            self.attributes.setdefault(target.attr, []).append(value)
        elif isinstance(target, (ast.Tuple, ast.List)):
            for item in target.elts:
                self.bind(item, {"item": value} if value else None)

    def visit(self, node, scope):
        self.scope = scope
        if isinstance(node, FUNCTIONS):
            self.function(node, scope)
            return
        if isinstance(node, ast.ClassDef):
            self.scopes.append({"parent": scope, "names": {}})
            inner = len(self.scopes) - 1
            for child in ast.iter_child_nodes(node):
                self.visit(child, inner)
            for name, values in self.scopes[inner]["names"].items():
                self.attributes.setdefault(name, []).extend(values)
            return
        if isinstance(node, ast.Assign):
            for target in node.targets:
                self.bind(target, self.value(node.value))
            if scope == 0 and isinstance(node.value, (ast.Constant, ast.JoinedStr)):
                self.sinks.append({"language": "sql", "of": self.value(node.value), "unproven": True})
        elif isinstance(node, (ast.AnnAssign, ast.NamedExpr)) and node.value is not None:
            self.bind(node.target, self.value(node.value))
        elif isinstance(node, ast.AugAssign) and isinstance(node.op, ast.Add):
            self.bind(node.target, self.value(node.value), True)
        elif isinstance(node, (ast.For, ast.AsyncFor, ast.comprehension)):
            self.bind(node.target, {"item": self.value(node.iter)})
        elif isinstance(node, (ast.List, ast.Tuple)):
            self.sequence(node, node.elts, None)
        elif isinstance(node, ast.Call):
            self.call(node)
        elif isinstance(node, ast.Return) and node.value is not None:
            self.returned.append(self.value(node.value))
        for child in ast.iter_child_nodes(node):
            self.visit(child, scope)
            self.scope = scope

    def function(self, node, scope):
        name = getattr(node, "name", None)
        arguments = node.args
        positional = arguments.posonlyargs + arguments.args
        bound = positional[1:] if positional and positional[0].arg in ("self", "cls") else positional
        self.scopes.append({"parent": scope, "names": {}})
        inner = len(self.scopes) - 1
        names = self.scopes[inner]["names"]
        defaults = dict(zip([item.arg for item in positional[len(positional) - len(arguments.defaults):]], arguments.defaults))
        defaults.update({item.arg: value for item, value in zip(arguments.kwonlyargs, arguments.kw_defaults) if value is not None})
        for index, item in enumerate(bound + arguments.kwonlyargs):
            names[item.arg] = [{"param": name, "index": index if index < len(bound) else -1, "name": item.arg}]
            if item.arg in defaults:
                names[item.arg].append(self.value(defaults[item.arg]))
        outer, self.returned = self.returned, []
        for child in ast.iter_child_nodes(node):
            self.visit(child, inner)
        if name:
            self.returns.setdefault(name, []).extend(self.returned)
        self.returned = outer

    def sequence(self, node, items, given):
        flagged = any(isinstance(item, ast.Constant) and isinstance(item.value, str) and FLAG.fullmatch(item.value) for item in items)
        if flagged or given is not None:
            self.sinks.append({"argv": [self.value(item) for item in items], "input": given and self.value(given)})

    def call(self, node):
        method = isinstance(node.func, ast.Attribute)
        name = node.func.attr if method else getattr(node.func, "id", None)
        named = {item.arg: item.value for item in node.keywords if item.arg}
        if name in self.known:
            self.calls.setdefault(name, []).append({"args": [self.value(item) for item in node.args], "named": {key: self.value(item) for key, item in named.items()}})
        first = node.args[0] if node.args else None
        if first is None:
            first = next((named[key] for key in ("sql", "statement", "expression", "script", "args", "source") if key in named), None)
        if first is None:
            return
        shell = named.get("shell")
        if method and name in DATABASE:
            self.sinks.append({"language": "sql", "of": self.value(first)})
        elif method and name in PAGE and (PAGE[name] < len(node.args) or not node.args):
            self.sinks.append({"language": "javascript", "of": self.value(node.args[PAGE[name]] if node.args else first)})
        elif not method and name in ("exec", "eval") and name not in self.known:
            self.sinks.append({"language": "python", "of": self.value(first), "value": name == "eval"})
        elif (method and name in ("system", "popen") and getattr(node.func.value, "id", None) == "os") or name in ("getoutput", "create_subprocess_shell") or (isinstance(shell, ast.Constant) and shell.value is True):
            self.sinks.append({"language": "shell", "of": self.value(first)})
        given = named.get("input")
        if given is not None and not isinstance(first, ast.Starred):
            self.sinks.append({"argv": [{"spread": self.value(first)}], "input": self.value(given)})
        else:
            self.sequence(node, node.args, None)


def read(tree, text, tokens):
    lines = io.StringIO(text, newline=None).readlines() or [""]
    try:
        reader = Reader(tree, lines, tokens)
    except RecursionError:
        return None
    if not reader.sinks:
        return None
    return {"scopes": reader.scopes, "attributes": reader.attributes, "returns": reader.returns, "calls": reader.calls, "sinks": reader.sinks}
