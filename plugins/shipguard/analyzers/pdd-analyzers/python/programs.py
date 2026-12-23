import ast
import io
import re
from bisect import bisect_right

PREFIX = re.compile(r"([A-Za-z]*)('''|\"\"\"|'|\")")
ESCAPE = re.compile(r"\\(\n|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|N\{[^}]*\}|[0-7]{1,3}|[\\'\"abfnrtv])")
FLAG = re.compile(r"-[A-Za-z]*[cepE].*|--(eval|print|command|execute)(=.*)?|-", re.DOTALL)
SIGNS = re.compile(r"--|/\*|\*/|//|#|\n")
PAGES = re.compile(r"page|frame|tab|browser|locator|driver|element|handle|worker", re.IGNORECASE)
DATABASE = {"execute", "executemany", "executescript"}
PAGE = {"evaluate": 0, "evaluate_handle": 0, "evaluate_all": 0, "add_init_script": 0, "wait_for_function": 0,
        "execute_script": 0, "execute_async_script": 0, "eval_on_selector": 1, "eval_on_selector_all": 1}
PASSING = {"compile", "dedent", "cleandoc", "which", "str", "Path", "text"}
SAME = {"strip", "lstrip", "rstrip", "format", "format_map", "encode", "expandtabs"}
LOST = {"lost": True}
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
LOOPS = (ast.For, ast.AsyncFor, ast.While)
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


class Reader:
    def __init__(self, tree, lines):
        self.lines, self.text = lines, "".join(lines)
        self.wide = [not line.isascii() for line in lines]
        self.starts = [0]
        for line in lines:
            self.starts.append(self.starts[-1] + len(line))
        self.scopes = [{"parent": None, "host": 0, "class": None, "names": {}}]
        self.blocks = [[None, None, 0, False]]
        self.classes, self.returns, self.calls, self.sinks = [], [], [], []
        self.clock, self.block, self.scope, self.function = 0, 0, 0, None
        self.names = {node.name for node in ast.walk(tree) if isinstance(node, FUNCTIONS[:2])}
        self.visit(tree)

    def offset(self, line, column):
        if not self.wide[line - 1]:
            return self.starts[line - 1] + column
        return self.starts[line - 1] + len(self.lines[line - 1].encode("utf-8")[:column].decode("utf-8", "replace"))

    def place(self, index):
        row = min(bisect_right(self.starts, index), len(self.lines))
        return row, index - self.starts[row - 1] + 1

    def hole(self, cursor, end):
        depth, quote = 0, None
        while cursor < end:
            character = self.text[cursor]
            if quote:
                if character == "\\":
                    cursor += 1
                elif self.text.startswith(quote, cursor):
                    cursor += len(quote) - 1
                    quote = None
            elif character in "'\"":
                quote = character * 3 if self.text.startswith(character * 3, cursor) else character
                cursor += len(quote) - 1
            elif character in "([{":
                depth += 1
            elif character in ")]}":
                depth -= 1
                if depth == 0:
                    return cursor + 1
            cursor += 1
        return end

    def written(self, node):
        cursor, end = self.offset(node.lineno, node.col_offset), self.offset(node.end_lineno, node.end_col_offset)
        value, places = [], []
        while cursor < end:
            opening = PREFIX.match(self.text, cursor)
            if not opening:
                if self.text[cursor] == "#":
                    cursor = self.text.find("\n", cursor)
                cursor += 1
                continue
            prefix, quote = opening.group(1).lower(), opening.group(2)
            cursor = opening.end()
            while cursor < end and not self.text.startswith(quote, cursor):
                character = self.text[cursor]
                if "f" in prefix and character in "{}":
                    if self.text[cursor:cursor + 2] != character * 2:
                        cursor = self.hole(cursor, end)
                        continue
                    value.append(character)
                    places.append(cursor)
                    cursor += 2
                    continue
                escape = ESCAPE.match(self.text, cursor) if "r" not in prefix and character == "\\" else None
                if escape:
                    decoded = "" if escape.group(1) == "\n" else ast.literal_eval('"""' + escape.group(0) + '"""')
                    value.extend(decoded)
                    places.extend([cursor] * len(decoded))
                    cursor = escape.end()
                    continue
                if character == "\\" and self.text[cursor + 1:cursor + 2] in ("\\", "'", '"'):
                    value.append(character)
                    places.append(cursor)
                    cursor += 1
                    character = self.text[cursor]
                value.append(character)
                places.append(cursor)
                cursor += 1
            cursor += len(quote)
        return "".join(value), places

    def runs(self, places):
        found, previous = [], None
        for index, place in enumerate(places):
            if previous is None or place != previous + 1 or self.text[previous] == "\n":
                found.append([index, *self.place(place), 1])
            previous = place
        return found

    def literals(self, node, parts):
        value, places = self.written(node)
        exact, cursor, chunks = value == "".join(parts), 0, []
        for part in parts:
            start = self.place(self.offset(node.lineno, node.col_offset))
            chunks.append({"text": part, "runs": (self.runs(places[cursor:cursor + len(part)]) if exact else None) or [[0, *start, 0]]})
            cursor += len(part)
        return chunks

    def value(self, node):
        if isinstance(node, ast.Constant):
            return self.literals(node, [node.value])[0] if isinstance(node.value, str) else None
        if isinstance(node, ast.JoinedStr):
            chunks = iter(self.literals(node, [part.value for part in node.values if isinstance(part, ast.Constant)]))
            return {"cat": [next(chunks) if isinstance(part, ast.Constant) else self.value(part.value) if part.format_spec is None else None for part in node.values]}
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            parts = []
            while isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
                parts.append(node.right)
                node = node.left
            return {"cat": [self.value(part) for part in [node, *reversed(parts)]]}
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mod, ast.Mult)):
            return self.value(node.left)
        if isinstance(node, ast.Name):
            self.clock += 1
            return {"ref": node.id, "scope": self.scope, "pos": self.clock, "block": self.block}
        if isinstance(node, ast.IfExp):
            return {"any": [self.value(node.body), self.value(node.orelse)]}
        if isinstance(node, ast.BoolOp):
            return {"any": [self.value(item) for item in node.values]}
        if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
            return {"list": [self.value(item) for item in node.elts]}
        if isinstance(node, ast.Dict):
            return {"list": [self.value(item) for item in node.values],
                    "keys": [key.value if isinstance(key, ast.Constant) and isinstance(key.value, (str, int)) else None for key in node.keys]}
        if isinstance(node, ast.Starred):
            return {"spread": self.value(node.value)}
        if isinstance(node, (ast.NamedExpr, ast.Await)):
            return self.value(node.value)
        if isinstance(node, ast.Subscript):
            key = getattr(node.slice, "value", node.slice) if type(node.slice).__name__ == "Index" else node.slice
            return {"item": self.value(node.value), "key": key.value if isinstance(key, ast.Constant) and isinstance(key.value, (str, int)) else None}
        if isinstance(node, ast.Attribute):
            if node.attr == "executable" and getattr(node.value, "id", None) == "sys":
                return {"text": "python3", "runs": [[0, node.lineno, 1, 0]]}
            return self.member(node)
        if isinstance(node, ast.Call):
            name = getattr(node.func, "attr", None) or getattr(node.func, "id", None)
            method = isinstance(node.func, ast.Attribute)
            if name == "join" and method and len(node.args) == 1:
                return {"join": self.value(node.func.value), "of": self.value(node.args[0])}
            if name in self.names:
                return {"call": self.value(node.func)}
            if name in PASSING and node.args:
                return self.value(node.args[0])
            if method and (name in SAME or (name == "replace" and node.args and isinstance(node.args[0], ast.Constant)
                                            and isinstance(node.args[0].value, str) and not SIGNS.search(node.args[0].value))):
                return self.value(node.func.value)
        return None

    def member(self, node):
        owner = getattr(node.value, "id", None)
        if owner in ("self", "cls"):
            scope = self.scope
            while scope is not None and self.scopes[scope]["class"] is None:
                scope = self.scopes[scope]["parent"]
            return {"attr": node.attr, "class": self.scopes[scope]["class"]} if scope is not None else None
        return {"attr": node.attr, "of": self.value(node.value)} if owner else None

    def bind(self, target, value):
        self.clock += 1
        if isinstance(target, str):
            scope = self.scope if target not in self.scopes[self.scope].get("outer", ()) else 0
            self.scopes[scope]["names"].setdefault(target, []).append([self.clock, self.block if scope == self.scope else 0, value])
        elif isinstance(target, ast.Name):
            self.bind(target.id, value)
        elif isinstance(target, ast.Attribute):
            held = self.member(target)
            if held and "class" in held:
                self.classes[held["class"]].setdefault(target.attr, []).append(value)
        elif isinstance(target, ast.Starred):
            self.bind(target.value, None)
        elif isinstance(target, (ast.Tuple, ast.List)):
            exact = not any(isinstance(item, ast.Starred) for item in target.elts)
            for index, item in enumerate(target.elts):
                self.bind(item, {"item": value, "key": index} if value and exact else None)

    def nested(self, nodes, statement, branch, exclusive=False):
        outer = self.block
        self.blocks.append([outer, id(statement) % 2 ** 48, branch, exclusive])
        self.block = len(self.blocks) - 1
        for node in nodes:
            self.visit(node)
        self.block = outer

    def enter(self, **extra):
        outer = self.scope
        self.scopes.append({"parent": outer, "host": self.scopes[outer]["host"], "class": None, "names": {}, **extra})
        self.scope = len(self.scopes) - 1
        return outer

    def visit(self, node):
        if isinstance(node, FUNCTIONS):
            self.define(node)
            return
        if isinstance(node, ast.ClassDef):
            self.classes.append({})
            for item in node.decorator_list + node.bases:
                self.visit(item)
            own = len(self.classes) - 1
            outer = self.enter(**{"class": own})
            for item in node.body:
                self.visit(item)
            for name, values in self.scopes[self.scope]["names"].items():
                self.classes[own].setdefault(name, []).extend(value for _, _, value in values)
            self.scope = outer
            self.bind(node.name, {"owner": own})
            return
        if isinstance(node, COMPREHENSIONS):
            outer = self.enter()
            for part in node.generators:
                self.visit(part.iter)
                self.bind(part.target, {"item": self.value(part.iter), "each": True})
                for test in part.ifs:
                    self.visit(test)
            for part in ([node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]):
                self.visit(part)
            self.scope = outer
            return
        if isinstance(node, ast.If):
            self.visit(node.test)
            self.nested(node.body, node, 0, True)
            self.nested(node.orelse, node, 1, True)
            return
        if isinstance(node, LOOPS):
            self.visit(node.test if isinstance(node, ast.While) else node.iter)
            if not isinstance(node, ast.While):
                self.bind(node.target, {"item": self.value(node.iter), "each": True})
            self.nested(node.body, node, 0)
            self.nested(node.orelse, node, 1)
            return
        if isinstance(node, ast.Try) or type(node).__name__ == "TryStar":
            self.nested(node.body + node.orelse, node, 0)
            for index, handler in enumerate(node.handlers):
                if handler.name:
                    self.bind(handler.name, None)
                self.nested(handler.body, node, index + 1)
            for item in node.finalbody:
                self.visit(item)
            return
        if type(node).__name__ == "Match":
            self.visit(node.subject)
            for index, case in enumerate(node.cases):
                for item in ast.walk(case.pattern):
                    for name in (getattr(item, "name", None), getattr(item, "rest", None)):
                        if isinstance(name, str):
                            self.bind(name, None)
                self.nested(([case.guard] if case.guard else []) + case.body, node, index, True)
            return
        for child in ast.iter_child_nodes(node):
            self.visit(child)
        self.record(node)

    def record(self, node):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                self.bind(target, self.value(node.value))
            if self.scope == 0 and isinstance(node.value, (ast.Constant, ast.JoinedStr)):
                self.sink(node, language="sql", of=self.value(node.value), unproven=True)
        elif isinstance(node, (ast.AnnAssign, ast.NamedExpr)) and node.value is not None:
            self.bind(node.target, self.value(node.value))
        elif isinstance(node, ast.AugAssign):
            self.bind(node.target, {"cat": [self.value(node.target), self.value(node.value)]} if isinstance(node.op, ast.Add) else None)
        elif isinstance(node, (ast.With, ast.AsyncWith)):
            for item in node.items:
                if item.optional_vars is not None:
                    self.bind(item.optional_vars, None)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                self.bind((alias.asname or alias.name).split(".")[0], None)
        elif isinstance(node, ast.Global):
            self.scopes[self.scope].setdefault("outer", []).extend(node.names)
        elif isinstance(node, (ast.List, ast.Tuple)):
            self.sequence(node, node.elts)
        elif isinstance(node, ast.Call):
            self.call(node)
        elif isinstance(node, ast.Return) and node.value is not None and self.function is not None:
            self.returns[self.function].append(self.value(node.value))

    def define(self, node):
        arguments = node.args
        for item in getattr(node, "decorator_list", []) + arguments.defaults + [item for item in arguments.kw_defaults if item is not None]:
            self.visit(item)
        self.returns.append([])
        key = len(self.returns) - 1
        name = getattr(node, "name", None)
        if name:
            self.bind(name, {"function": key})
        positional = arguments.posonlyargs + arguments.args
        static = any(getattr(item, "id", None) == "staticmethod" for item in getattr(node, "decorator_list", []))
        skipped = 1 if self.scopes[self.scope]["class"] is not None and not static else 0
        defaults = dict(zip([item.arg for item in positional[len(positional) - len(arguments.defaults):]], arguments.defaults))
        defaults.update({item.arg: value for item, value in zip(arguments.kwonlyargs, arguments.kw_defaults) if value is not None})
        given = {name: self.value(value) for name, value in defaults.items()}
        outer = self.enter(host=len(self.scopes))
        block, function = self.block, self.function
        self.blocks.append([None, None, 0, False])
        self.block, self.function = len(self.blocks) - 1, key
        for index, item in enumerate(positional + arguments.kwonlyargs):
            place = index - skipped if index < len(positional) else -1
            received = {"param": key, "index": place, "name": item.arg}
            self.bind(item.arg, None if index < skipped else {"any": [received, given[item.arg]]} if item.arg in given else received)
        for item in (arguments.vararg, arguments.kwarg):
            if item:
                self.bind(item.arg, None)
        for item in node.body if isinstance(node.body, list) else [node.body]:
            self.visit(item)
        if isinstance(node, ast.Lambda):
            self.returns[key].append(self.value(node.body))
        self.scope, self.block, self.function = outer, block, function

    def sink(self, node, **entry):
        self.sinks.append(dict(entry, at=list(self.place(self.offset(node.lineno, node.col_offset)))))

    def sequence(self, node, items):
        if any(isinstance(item, ast.Starred) or (isinstance(item, ast.Constant) and isinstance(item.value, str) and FLAG.fullmatch(item.value)) for item in items):
            self.sink(node, argv=[self.value(item) for item in items], input=None)

    def call(self, node):
        method = isinstance(node.func, ast.Attribute)
        name = node.func.attr if method else getattr(node.func, "id", None)
        named = {item.arg: item.value for item in node.keywords if item.arg}
        if name in self.names:
            self.calls.append({"callee": self.value(node.func), "args": [self.value(item) for item in node.args],
                               "named": {key: self.value(item) for key, item in named.items()}})
        first = node.args[0] if node.args else None
        if first is None:
            first = next((named[key] for key in ("sql", "statement", "expression", "script", "args", "source") if key in named), None)
        if first is None:
            return
        shell = named.get("shell")
        owner = getattr(node.func.value, "attr", None) or getattr(node.func.value, "id", "") if method else ""
        if method and name in DATABASE:
            self.sink(node, language="sql", of=self.value(first))
        elif method and name in PAGE and (PAGE[name] < len(node.args) or not node.args) and (name != "evaluate" or PAGES.search(owner)):
            self.sink(node, language="javascript", of=self.value(node.args[PAGE[name]] if node.args else first))
        elif not method and name in ("exec", "eval") and name not in self.names:
            self.sink(node, language="python", of=self.value(first), value=name == "eval")
        elif (method and name in ("system", "popen") and owner == "os") or name in ("getoutput", "create_subprocess_shell") or (isinstance(shell, ast.Constant) and shell.value is True):
            self.sink(node, language="shell", of=self.value(first))
        given = named.get("input")
        if given is not None and not isinstance(first, ast.Starred):
            self.sink(node, argv=[{"spread": self.value(first)}], input=self.value(given))
        else:
            self.sequence(node, node.args)


def read(tree, text):
    lines = io.StringIO(text, newline=None).readlines() or [""]
    try:
        reader = Reader(tree, lines)
    except RecursionError:
        return LOST
    if not reader.sinks:
        return None
    return {"scopes": reader.scopes, "blocks": reader.blocks, "classes": reader.classes, "returns": reader.returns, "calls": reader.calls, "sinks": reader.sinks}
