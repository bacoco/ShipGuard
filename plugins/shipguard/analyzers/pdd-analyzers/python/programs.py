import ast
import io
import re
import sys
from bisect import bisect_right

PREFIX = re.compile(r"([A-Za-z]*)('''|\"\"\"|'|\")")
ESCAPE = re.compile(r"\\(\n|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|N\{[^}]*\}|[0-7]{1,3}|[\\'\"abfnrtv])")
FLAG = re.compile(r"-[A-Za-z]*[cepE].*|--(eval|print|command|execute)(=.*)?|-", re.DOTALL)
SIGNS = re.compile(r"--|/\*|\*/|//|#|\n")
WORDS = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+")
PAGES = {"page", "frame", "tab", "browser", "locator", "driver"}
BASES = {"db", "database", "conn", "connection", "con", "cur", "cursor", "connect", "sql", "sqlite", "engine", "transaction", "tx", "pool", "stmt"}
DATABASE = {"execute", "executemany", "executescript"}
PAGE = {"evaluate": 0, "evaluate_handle": 0, "evaluate_all": 0, "add_init_script": 0, "wait_for_function": 0,
        "execute_script": 0, "execute_async_script": 0, "eval_on_selector": 1, "eval_on_selector_all": 1}
SHARED_PAGE = {"evaluate", "execute_script"}
PASSING = {"cleandoc", "which", "str", "Path", "text"}
SAME = {"format", "format_map", "encode", "expandtabs"}
CHANGING = {"pop", "popitem", "remove", "insert", "clear", "update", "setdefault", "sort", "reverse"}
LEAVING = re.compile(r"raises|suppress|assert", re.IGNORECASE)
LAUNCHERS = {"run", "Popen", "call", "check_call", "check_output"}
REPLACING = {"execl": 1, "execlp": 1, "execv": 1, "execvp": 1, "spawnl": 2, "spawnlp": 2, "spawnv": 2, "spawnvp": 2}
LOST = {"lost": True}
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
LOOPS = (ast.For, ast.AsyncFor, ast.While)
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
EXACT = sys.version_info >= (3, 12)


def stored(nodes):
    names, outer, queue = set(), set(), list(nodes)
    while queue:
        node = queue.pop()
        if isinstance(node, (ast.Global, ast.Nonlocal)):
            outer.update(node.names)
        elif isinstance(node, ast.Name) and not isinstance(node.ctx, ast.Load):
            names.add(node.id)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            names.update((alias.asname or alias.name).split(".")[0] for alias in node.names)
        elif isinstance(node, FUNCTIONS + (ast.ClassDef,)):
            names.add(getattr(node, "name", None))
            queue.extend(getattr(node, "decorator_list", []))
            continue
        elif isinstance(node, COMPREHENSIONS):
            continue
        elif isinstance(node, ast.ExceptHandler) or type(node).__name__ in ("MatchAs", "MatchStar", "MatchMapping"):
            names.add(getattr(node, "name", None) or getattr(node, "rest", None))
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in CHANGING | {"append", "extend"}:
            names.add(getattr(node.func.value, "id", None))
        queue.extend(ast.iter_child_nodes(node))
    return names - outer - {None}


def merged(*states):
    states = [state for state in states if state is not None]
    if not states:
        return None
    result = dict(states[0])
    for state in states[1:]:
        for name, held in state.items():
            if result.get(name) is not held:
                result[name] = tuple(dict.fromkeys(result.get(name, ()) + held))
    return result


class Reader:
    def __init__(self, tree, lines):
        self.lines, self.text = lines, "".join(lines)
        self.wide = [not line.isascii() for line in lines]
        self.starts = [0]
        for line in lines:
            self.starts.append(self.starts[-1] + len(line))
        self.lambdas = {}
        self.names, self.owners, self.imported = set(), {"subprocess"}, set()
        self.kinds = {node.name for node in ast.walk(tree) if isinstance(node, ast.ClassDef)}
        for node in ast.walk(tree):
            if isinstance(node, FUNCTIONS[:2]):
                self.names.add(node.name)
            elif isinstance(node, ast.Assign) and isinstance(node.value, ast.Lambda):
                self.names.update(target.id for target in node.targets if isinstance(target, ast.Name))
            elif isinstance(node, ast.Import):
                self.owners.update(alias.asname for alias in node.names if alias.name == "subprocess" and alias.asname)
            elif isinstance(node, ast.ImportFrom) and node.module == "subprocess":
                self.imported.update(alias.asname or alias.name for alias in node.names if alias.name in LAUNCHERS)
        self.scopes, self.vars, self.defs = [], [], []
        self.classes, self.bases, self.loose, self.returns, self.calls, self.sinks = [], [], set(), [], [], []
        self.scope, self.function, self.state, self.loops, self.blind = None, None, {}, [], 0
        self.imports, self.patched, self.foreign = set(), set(), set()
        self.enter(stored(tree.body) | {name for node in ast.walk(tree) if isinstance(node, ast.Global) for name in node.names}, host=0)
        self.each(tree.body)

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
                if self.text[cursor:cursor + 1] == "#":
                    cursor = self.text.find("\n", cursor) % (end + 1)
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
            if isinstance(node.value, int) and not isinstance(node.value, bool):
                return {"number": max(-1, min(node.value, 1))}
            return self.literals(node, [node.value])[0] if isinstance(node.value, str) and not self.blind else None
        if isinstance(node, ast.JoinedStr):
            if self.blind:
                return None
            chunks = iter(self.literals(node, [part.value for part in node.values if isinstance(part, ast.Constant)]))
            hidden = not EXACT and node.lineno != node.end_lineno
            self.blind += hidden
            found = {"cat": [next(chunks) if isinstance(part, ast.Constant) else self.value(part.value) if part.format_spec is None and part.conversion < 0 else None for part in node.values]}
            self.blind -= hidden
            return found
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            parts = []
            while isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
                parts.append(node.right)
                node = node.left
            return {"cat": [self.value(part) for part in [node, *reversed(parts)]]}
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
            return self.value(node.left)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
            return {"times": [self.value(node.left), self.value(node.right)]}
        if isinstance(node, ast.Name):
            return self.reference(node.id)
        if isinstance(node, ast.Lambda):
            return {"function": self.lambdas[id(node)]} if id(node) in self.lambdas else None
        if isinstance(node, ast.IfExp):
            choices = []
            while isinstance(node, ast.IfExp):
                choices.append(self.value(node.body))
                node = node.orelse
            return {"any": [*choices, self.value(node)]}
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
            sign = -1 if isinstance(key, ast.UnaryOp) and isinstance(key.op, ast.USub) else 1
            key = key.operand if sign < 0 else key
            found = key.value if isinstance(key, ast.Constant) and isinstance(key.value, (str, int)) else None
            return {"item": self.value(node.value), "key": -found if sign < 0 and isinstance(found, int) else found if sign > 0 else None}
        if isinstance(node, ast.Attribute):
            if node.attr == "executable" and getattr(node.value, "id", None) == "sys":
                return {"text": "python3", "runs": [[0, 1, 1, 0]]}
            return self.member(node)
        if isinstance(node, ast.Call):
            name = getattr(node.func, "attr", None) or getattr(node.func, "id", None)
            method = isinstance(node.func, ast.Attribute)
            if name == "join" and method and len(node.args) == 1:
                return {"join": self.value(node.func.value), "of": self.value(node.args[0])}
            if name in self.names:
                return {"call": self.value(node.func)}
            if name == "dedent" and node.args:
                return {"dedent": self.value(node.args[0])}
            if name == "compile" and not method and node.args:
                return self.value(node.args[0])
            if name in PASSING and node.args:
                return self.value(node.args[0])
            if method and (name in SAME or (name in ("strip", "lstrip", "rstrip") and not node.args)):
                return self.value(node.func.value)
            if method and name in ("strip", "lstrip", "rstrip", "replace"):
                first = node.args[0].value if node.args and isinstance(node.args[0], ast.Constant) else None
                kept = name == "replace" and isinstance(first, str) and not SIGNS.search(first)
                return self.value(node.func.value) if kept else {"maybe": self.value(node.func.value)}
            if not method and self.find(name)[0] is not None:
                return {"call": self.value(node.func)}
        return None

    def member(self, node):
        owner = getattr(node.value, "id", None)
        if owner in ("self", "cls"):
            scope = self.scope
            while scope is not None and self.scopes[scope]["class"] is None:
                scope = self.scopes[scope]["parent"]
            return {"attr": node.attr, "class": self.scopes[scope]["class"]} if scope is not None else None
        return {"attr": node.attr, "of": self.value(node.value)} if owner else None

    def enter(self, names, host=None, owner=None):
        outer = self.scope
        self.scopes.append({"parent": outer, "host": len(self.scopes) if host is None else host, "class": owner, "names": {}})
        self.scope = len(self.scopes) - 1
        for name in names:
            self.declare(name)
        return outer

    def declare(self, name):
        self.vars.append({"defs": [], "shared": False})
        self.scopes[self.scope]["names"][name] = len(self.vars) - 1

    def find(self, name, scope=None):
        first = scope = self.scope if scope is None else scope
        while scope is not None:
            held = self.scopes[scope]
            if name in held["names"] and (scope == first or held["class"] is None):
                return held["names"][name], held["host"] == self.scopes[self.scope]["host"]
            scope = held["parent"]
        return None, False

    def reference(self, name):
        key, own = self.find(name)
        if key is None:
            return {"any": [], "name": name}
        return {"var": key, "defs": list((self.state or {}).get(key, ())), "name": name} if own else {"var": key, "name": name}

    def bind(self, target, value):
        if isinstance(target, str):
            key, own = self.find(target)
            if key is None:
                return
            self.defs.append(value)
            self.vars[key]["defs"].append(len(self.defs) - 1)
            if not own:
                self.vars[key]["shared"] = True
                self.foreign.add(len(self.defs) - 1)
            elif self.state is not None:
                self.state[key] = (len(self.defs) - 1,)
        elif isinstance(target, ast.Name):
            self.bind(target.id, value)
        elif isinstance(target, ast.Attribute):
            held = self.member(target)
            if held and "class" in held:
                self.classes[held["class"]].setdefault(target.attr, []).append(value)
            else:
                self.loose.add(target.attr)
                self.patched.add((getattr(target.value, "id", None), target.attr, self.scopes[self.scope]["host"]))
        elif isinstance(target, ast.Subscript):
            if isinstance(target.value, ast.Name):
                self.bind(target.value, {"maybe": self.value(target.value)})
        elif isinstance(target, ast.Starred):
            self.bind(target.value, None)
        elif isinstance(target, (ast.Tuple, ast.List)):
            exact = not any(isinstance(item, ast.Starred) for item in target.elts)
            for index, item in enumerate(target.elts):
                self.bind(item, {"item": value, "key": index} if value and exact else None)

    def branch(self, state, nodes):
        self.state = None if state is None else dict(state)
        self.each(nodes)
        return self.state

    def each(self, nodes):
        for node in nodes:
            if self.state is None:
                break
            self.visit(node)

    def visit(self, node):
        handler = getattr(self, "visit_" + type(node).__name__, None)
        if handler:
            handler(node)
            return
        for child in ast.iter_child_nodes(node):
            self.visit(child)

    def visit_IfExp(self, node):
        while isinstance(node, ast.IfExp):
            self.visit(node.test)
            self.visit(node.body)
            node = node.orelse
        self.visit(node)

    def visit_JoinedStr(self, node):
        hidden = not EXACT and node.lineno != node.end_lineno
        self.blind += hidden
        for child in node.values:
            self.visit(child)
        self.blind -= hidden

    def visit_ClassDef(self, node):
        self.each(node.decorator_list + node.bases)
        self.classes.append({})
        self.bases.append([self.value(item) for item in node.bases])
        own = len(self.classes) - 1
        outer = self.enter(stored(node.body), host=self.scopes[self.scope]["host"], owner=own)
        self.each(node.body)
        for name, key in self.scopes[self.scope]["names"].items():
            self.classes[own].setdefault(name, []).extend(self.defs[item] for item in self.vars[key]["defs"])
        self.scope = outer
        self.bind(node.name, {"owner": own})

    def comprehend(self, node):
        outer = self.enter({item.id for part in node.generators for item in ast.walk(part.target) if isinstance(item, ast.Name)}, host=self.scopes[self.scope]["host"])
        for part in node.generators:
            self.visit(part.iter)
            self.bind(part.target, {"item": self.value(part.iter), "each": True})
            self.each(part.ifs)
        self.each([node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt])
        self.scope = outer

    visit_ListComp = visit_SetComp = visit_DictComp = visit_GeneratorExp = comprehend

    def visit_If(self, node):
        self.visit(node.test)
        state = self.state
        self.state = merged(self.branch(state, node.body), self.branch(state, node.orelse))

    def loop(self, node):
        endless = isinstance(node, ast.While) and isinstance(node.test, ast.Constant) and bool(node.test.value)
        if not isinstance(node, ast.While):
            self.visit(node.iter)
        around = []
        for name in sorted(stored([node])):
            key, own = self.find(name)
            if own and self.state is not None:
                around.append((key, {"any": [{"var": key, "defs": list(self.state.get(key, ()))}]}))
                self.defs.append(around[-1][1])
                self.vars[key]["defs"].append(len(self.defs) - 1)
                self.state[key] = (len(self.defs) - 1,)
        if isinstance(node, ast.While):
            self.visit(node.test)
        before = None if self.state is None else dict(self.state)
        self.loops.append(([], []))
        if not isinstance(node, ast.While):
            self.bind(node.target, {"item": self.value(node.iter), "each": True})
        self.each(node.body)
        breaks, continues = self.loops.pop()
        after = merged(self.state, *continues)
        for key, phi in around:
            if after is not None:
                phi["any"].append({"var": key, "defs": [item for item in after.get(key, ()) if self.defs[item] is not phi]})
        self.state = merged(self.branch(None if endless else before, node.orelse), *breaks)

    visit_For = visit_AsyncFor = visit_While = loop

    def guard(self, node):
        state, marks = self.state, len(self.defs)
        body = self.branch(state, node.body)
        within = None if state is None else dict(state)
        for name in stored(node.body) if state is not None else ():
            key, own = self.find(name)
            if own:
                within[key] = tuple(dict.fromkeys(state.get(key, ()) + tuple(item for item in self.vars[key]["defs"] if item >= marks)))
        ends = [self.branch(body, node.orelse)]
        for handler in node.handlers:
            self.state = None if within is None else dict(within)
            if handler.name:
                self.bind(handler.name, None)
            self.each(handler.body)
            ends.append(self.state)
        end = merged(*ends)
        self.state = merged(end, within)
        self.each(node.finalbody)
        after = self.state
        self.state = end if after is not None else None
        for name in stored(node.finalbody) if self.state is not None else ():
            key, own = self.find(name)
            if own and key in after:
                self.state[key] = after[key]

    visit_Try = visit_TryStar = guard

    def visit_Match(self, node):
        self.visit(node.subject)
        state, ends = self.state, [self.state]
        for case in node.cases:
            self.state = None if state is None else dict(state)
            for name in sorted(stored([case.pattern])):
                self.bind(name, None)
            ends.append(self.branch(self.state, ([case.guard] if case.guard else []) + case.body))
            if type(case.pattern).__name__ == "MatchAs" and case.pattern.pattern is None and not case.guard:
                ends[0] = None
        self.state = merged(*ends)

    def visit_Return(self, node):
        if node.value is not None:
            self.visit(node.value)
            if self.function is not None and self.state is not None:
                self.returns[self.function].append(self.value(node.value))
        self.state = None

    def visit_Raise(self, node):
        self.each(ast.iter_child_nodes(node))
        self.state = None

    def visit_Break(self, node):
        if self.loops:
            self.loops[-1][0].append(self.state)
        self.state = None

    def visit_Continue(self, node):
        if self.loops:
            self.loops[-1][1].append(self.state)
        self.state = None

    def visit_Assign(self, node):
        self.visit(node.value)
        for target in node.targets:
            self.bind(target, self.value(node.value))
        if self.scopes[self.scope]["parent"] is None and isinstance(node.value, (ast.Constant, ast.JoinedStr)):
            self.sink(node, language="sql", of=self.value(node.value), unproven=True)

    def visit_AnnAssign(self, node):
        if node.value is not None:
            self.visit(node.value)
            self.bind(node.target, self.value(node.value))

    visit_NamedExpr = visit_AnnAssign

    def visit_AugAssign(self, node):
        self.visit(node.value)
        self.bind(node.target, {"cat": [self.value(node.target), self.value(node.value)]} if isinstance(node.op, ast.Add) else {"times": [self.value(node.target), self.value(node.value)]} if isinstance(node.op, ast.Mult) else None)

    def visit_With(self, node):
        for item in node.items:
            self.visit(item.context_expr)
            if item.optional_vars is not None:
                self.bind(item.optional_vars, self.value(item.context_expr))
        before = None if self.state is None else dict(self.state)
        self.each(node.body)
        if any(isinstance(item.context_expr, ast.Call) and LEAVING.search(getattr(item.context_expr.func, "attr", None) or getattr(item.context_expr.func, "id", None) or "") for item in node.items):
            self.state = merged(self.state, before)

    visit_AsyncWith = visit_With

    def visit_Import(self, node):
        for alias in node.names:
            self.bind((alias.asname or alias.name).split(".")[0], None)
            self.imports.add(len(self.defs) - 1)

    visit_ImportFrom = visit_Import

    def visit_Delete(self, node):
        for target in node.targets:
            if isinstance(target, ast.Name):
                self.bind(target, None)

    def visit_List(self, node):
        self.each(node.elts)
        self.sequence(node, node.elts)

    visit_Tuple = visit_List

    def define(self, node):
        arguments = node.args
        self.each(getattr(node, "decorator_list", []) + arguments.defaults + [item for item in arguments.kw_defaults if item is not None])
        self.returns.append([])
        key = len(self.returns) - 1
        if getattr(node, "name", None):
            self.bind(node.name, {"function": key})
        positional = arguments.posonlyargs + arguments.args
        static = any(getattr(item, "id", None) == "staticmethod" for item in getattr(node, "decorator_list", []))
        skipped = 1 if self.scopes[self.scope]["class"] is not None and not static else 0
        defaults = dict(zip([item.arg for item in positional[len(positional) - len(arguments.defaults):]], arguments.defaults))
        defaults.update({item.arg: value for item, value in zip(arguments.kwonlyargs, arguments.kw_defaults) if value is not None})
        given = {name: self.value(value) for name, value in defaults.items()}
        body = node.body if isinstance(node.body, list) else [node.body]
        everything = positional + arguments.kwonlyargs + [item for item in (arguments.vararg, arguments.kwarg) if item]
        saved = self.function, self.state, self.loops
        outer = self.enter(stored(body) | {item.arg for item in everything})
        self.function, self.state, self.loops = key, {}, []
        for index, item in enumerate(everything):
            place = index - skipped if index < len(positional) else -1
            received = {"param": key, "index": place, "name": item.arg}
            made = [{"call": self.value(item.annotation)}] if getattr(item.annotation, "id", None) in self.kinds else []
            others = made + ([given[item.arg]] if item.arg in given else [])
            self.bind(item.arg, {"any": [received, *others]} if others else received)
        self.each(body)
        if isinstance(node, ast.Lambda):
            self.returns[key].append(self.value(node.body))
            self.lambdas[id(node)] = key
        self.scope = outer
        self.function, self.state, self.loops = saved

    visit_FunctionDef = visit_AsyncFunctionDef = visit_Lambda = define

    def taken(self, held, attribute, launching):
        key, own = self.find(held) if launching else (None, False)
        host = self.scopes[self.scope]["host"]
        reached = (self.state or {}).get(key, ()) if own else ()
        return (attribute, own, key, host, reached, (*attribute, host) in self.patched or any(item not in self.imports for item in reached))

    def known(self, key, own, reached):
        held = [self.defs[item] for item in (reached if own or key is None else self.vars[key]["defs"])]
        return bool(held) and all(item and "function" in item for item in held)

    def replaced(self, attribute, own, key, host, reached, now):
        changed = [] if key is None else [item for item in self.vars[key]["defs"] if item not in self.imports and (not own or item in self.foreign)]
        return now or bool(changed) or any(item[:2] == attribute and item[2] != host for item in self.patched)

    def sink(self, node, **entry):
        if not self.blind:
            method = isinstance(getattr(node, "func", None), ast.Attribute)
            held = getattr(node.func.value, "id", None) if method else getattr(getattr(node, "func", None), "id", None)
            if held:
                entry["runner"] = self.taken(held, (held, node.func.attr if method else None), not method or held in self.owners or held == "os")
            if method and "language" in entry:
                entry["on"], entry["method"] = self.value(node.func.value), node.func.attr
            self.sinks.append(dict(entry, at=list(self.place(self.offset(node.lineno, node.col_offset)))))

    def sequence(self, node, items):
        if any(isinstance(item, ast.Constant) and isinstance(item.value, str) and FLAG.fullmatch(item.value) for item in items):
            self.sink(node, argv=[self.value(item) for item in items], input=None, unproven=True)

    def visit_Call(self, node):
        self.each(ast.iter_child_nodes(node))
        method = isinstance(node.func, ast.Attribute)
        name = node.func.attr if method else getattr(node.func, "id", None)
        named = {item.arg: item.value for item in node.keywords if item.arg}
        if name in self.names or (not method and name and self.find(name)[0] is not None):
            self.calls.append({"callee": self.value(node.func), "args": [self.value(item) for item in node.args],
                               "named": {key: self.value(item) for key, item in named.items()}})
        first = node.args[0] if node.args else None
        if method and isinstance(node.func.value, ast.Name) and first is not None and name in ("append", "extend"):
            item = self.value(first)
            self.bind(node.func.value, {"list": [{"spread": self.value(node.func.value)}, {"spread": item} if name == "extend" else item]})
        if method and isinstance(node.func.value, ast.Name) and name in CHANGING:
            self.bind(node.func.value, {"maybe": self.value(node.func.value)})
        if name in ("exit", "_exit", "quit") and (not method or getattr(node.func.value, "id", None) in ("sys", "os")) and name not in self.names:
            self.state = None
        if first is None:
            first = next((named[key] for key in ("sql", "statement", "expression", "script", "args", "source") if key in named), None)
        if first is None:
            return
        shell = named.get("shell")
        held = node.func.value if method else None
        held = held.func if isinstance(held, ast.Call) else held
        owner = getattr(held, "attr", None) or getattr(held, "id", None) or ""
        words = {word.lower() for word in WORDS.findall(owner)}
        launched = (name in LAUNCHERS and owner in self.owners) if method else name in self.imported
        if method and name in DATABASE:
            self.sink(node, language="sql", of=self.value(first), strict=name == "execute" and not words & BASES, certain=bool(words & BASES))
        elif method and name in PAGE and (PAGE[name] < len(node.args) or not node.args):
            self.sink(node, language="javascript", of=self.value(node.args[PAGE[name]] if node.args else first), unproven=name in SHARED_PAGE and not words & PAGES)
        elif not method and name in ("exec", "eval"):
            self.sink(node, language="python", of=self.value(first), value=name == "eval")
        elif (method and name in ("system", "popen") and owner == "os") or name in ("getoutput", "create_subprocess_shell") or (isinstance(shell, ast.Constant) and shell.value is True):
            self.sink(node, language="shell", of=self.value(first), unproven=shell is not None and not launched)
        elif launched and not isinstance(first, ast.Starred):
            given = named.get("input")
            self.sink(node, argv=[{"spread": self.value(first)}], input=self.value(given) if given is not None else None)
        elif name == "create_subprocess_exec":
            self.sink(node, argv=[self.value(item) for item in node.args], input=None)
        elif owner == "os" and name in REPLACING:
            rest = [self.value(item) for item in node.args[REPLACING[name]:]]
            self.sink(node, argv=rest if name.replace("spawn", "exec").startswith("execl") else [{"spread": item} for item in rest[:1]], input=None)
        else:
            self.sequence(node, node.args)


def read(tree, text):
    lines = io.StringIO(text, newline=None).readlines() or [""]
    try:
        reader = Reader(tree, lines)
    except Exception:
        return LOST
    if not reader.sinks:
        return None
    kept = []
    for sink in reader.sinks:
        runner = sink.pop("runner", None)
        if runner and reader.replaced(*runner):
            _, own, key, _, reached, _ = runner
            if reader.known(key, own, reached):
                continue
            sink["unproven"] = True
        kept.append(sink)
    return {"vars": reader.vars, "defs": reader.defs, "classes": reader.classes, "bases": reader.bases, "loose": sorted(reader.loose), "returns": reader.returns, "calls": reader.calls, "sinks": kept}
