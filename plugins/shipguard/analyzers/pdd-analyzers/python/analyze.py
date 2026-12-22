import ast
import io
import json
import os
import re
import sys
import tokenize


def column(lines, lineno, offset):
    return len(lines[lineno - 1].encode("utf-8")[:offset].decode("utf-8", "replace")) + 1


def has_space(value):
    return any(character.isspace() for character in value)


def located(lines, rule, node):
    entry = {"line": node.lineno, "column": column(lines, node.lineno, node.col_offset)}
    if rule == "literal":
        entry["kind"] = "literal"
    else:
        entry["rule"] = rule
    end = getattr(node, "end_lineno", None)
    if end == node.lineno:
        entry["length"] = column(lines, end, node.end_col_offset) - entry["column"]
    return entry


PACKAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(PACKAGE, "python_modules"))
with open(os.path.join(PACKAGE, "parameters.json"), encoding="utf-8") as handle:
    NAMES = json.load(handle)["python"]
DOC_ATTRIBUTES = tuple(NAMES["documentation_attributes"])
DOC_NAMES = DOC_ATTRIBUTES + tuple(NAMES["documentation_readers"])
NAMESPACE_READERS = tuple(NAMES["namespace_readers"])
NAMESPACE_ATTRIBUTES = tuple(NAMES["namespace_attributes"])
COMPARISON_METHODS = tuple(NAMES["comparison_methods"])
with open(os.path.join(PACKAGE, "messages.json"), encoding="utf-8") as handle:
    TEXTS = json.load(handle)


def say(key, **values):
    return re.sub(r"\{(\w+)\}", lambda match: str(values[match.group(1)]), TEXTS[key])


def fold(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left, right = fold(node.left), fold(node.right)
        return left + right if left is not None and right is not None else None
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
        for text, count in ((node.left, node.right), (node.right, node.left)):
            value = fold(text)
            if value is not None and isinstance(count, ast.Constant) and type(count.value) is int and 0 <= count.value <= 64:
                return value * count.value
        return None
    if isinstance(node, ast.JoinedStr):
        parts = []
        for part in node.values:
            value = fold(part.value) if isinstance(part, ast.FormattedValue) and part.conversion == -1 and part.format_spec is None else fold(part)
            if value is None:
                return None
            parts.append(value)
        return "".join(parts)
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "join" and len(node.args) == 1
            and not node.keywords and isinstance(node.args[0], (ast.List, ast.Tuple))):
        glue, items = fold(node.func.value), [fold(item) for item in node.args[0].elts]
        return glue.join(items) if glue is not None and None not in items else None
    return None


def textual(node):
    return any(isinstance(item, (ast.JoinedStr,)) or (isinstance(item, ast.Constant) and isinstance(item.value, (str, bytes)))
               for item in ast.walk(node))


def pure(node):
    if isinstance(node, ast.Constant):
        return True
    if isinstance(node, ast.JoinedStr):
        return all(pure(part) for part in node.values)
    if isinstance(node, ast.FormattedValue):
        return pure(node.value) and (node.format_spec is None or pure(node.format_spec))
    if isinstance(node, ast.IfExp):
        return pure(node.test) and pure(node.body) and pure(node.orelse)
    if isinstance(node, ast.BinOp):
        return pure(node.left) and pure(node.right)
    if isinstance(node, ast.UnaryOp):
        return pure(node.operand)
    if isinstance(node, ast.BoolOp):
        return all(pure(value) for value in node.values)
    if isinstance(node, ast.Compare):
        return pure(node.left) and all(pure(value) for value in node.comparators)
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        return all(pure(value) for value in node.elts)
    return False


def guarded(tree):
    candidates = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Compare):
            values = [node.left, *node.comparators]
            named = [value for value in values if fold(value) in DOC_ATTRIBUTES]
            if named:
                candidates.append((node, named, [value for value in values if fold(value) not in DOC_ATTRIBUTES]))
    if not candidates:
        return set()
    spelled = {getattr(node, field, None) for node in ast.walk(tree) for field in ("id", "attr", "name", "arg", "value")}
    if any(method in spelled for method in COMPARISON_METHODS):
        return set()
    scopes = (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
    owner, parent, stack = {}, {}, [(tree, tree)]
    while stack:
        node, scope = stack.pop()
        owner[id(node)] = scope
        inner = node if isinstance(node, scopes) else scope
        for child in ast.iter_child_nodes(node):
            parent[id(child)] = node
            stack.append((child, inner))
    escaping = (ast.Lambda, ast.Return, ast.Yield, ast.YieldFrom, ast.Assign, ast.AnnAssign, ast.AugAssign, ast.NamedExpr)

    def in_place(node):
        if any(isinstance(item, ast.NamedExpr) for item in ast.walk(node)):
            return False
        while not isinstance(node, (ast.stmt, ast.Module)):
            node = parent[id(node)]
            if isinstance(node, escaping):
                return False
        return True

    candidates = [candidate for candidate in candidates if in_place(candidate[0])]
    operands = {id(operand) for node in ast.walk(tree) if isinstance(node, ast.Compare) for operand in [node.left, *node.comparators]}
    locals_of = {}

    def local_names(scope):
        if id(scope) not in locals_of:
            names = set()
            if isinstance(scope, (ast.FunctionDef, ast.AsyncFunctionDef)):
                arguments = scope.args
                positional = arguments.posonlyargs + arguments.args
                receiver = positional[:1] if isinstance(parent.get(id(scope)), ast.ClassDef) else []
                every = positional + arguments.kwonlyargs + [item for item in (arguments.vararg, arguments.kwarg) if item]
                names.update(item.arg for item in every if item not in receiver)
                declared = set()
                for node in ast.walk(scope):
                    if owner[id(node)] is scope and isinstance(node, (ast.Global, ast.Nonlocal)):
                        declared.update(node.names)
                    elif owner[id(node)] is scope and isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                        names.add(node.id)
                names -= declared
            locals_of[id(scope)] = names
        return locals_of[id(scope)]

    def shared(value, scope):
        if scope is tree:
            return False
        if isinstance(scope, ast.ClassDef):
            return True
        names = local_names(scope)
        return any(isinstance(item, ast.Name) and item.id not in names
                   and not (isinstance(parent.get(id(item)), ast.Call) and parent[id(item)].func is item)
                   for item in ast.walk(value))

    wanted, kinds, reach = {}, {}, {}
    for node, _, others in candidates:
        scope = owner[id(node)]
        for value in others:
            reach[id(value)] = [scope, tree] if shared(value, scope) else [scope]
            for place in reach[id(value)]:
                wanted.setdefault(id(place), set()).add(ast.unparse(value))
                kinds.setdefault(id(place), set()).add(type(value))
    facts = {}

    def accessor(node):
        if isinstance(node, ast.Attribute) and node.attr in NAMESPACE_ATTRIBUTES:
            return True
        return isinstance(node, ast.Call) and (getattr(node.func, "id", None) in NAMESPACE_READERS or getattr(node.func, "attr", None) in NAMESPACE_READERS)

    def learn(scope):
        if id(scope) in facts:
            return facts[id(scope)]
        keys = wanted.get(id(scope), set())
        types = kinds.get(id(scope), set())
        used, paired, direct, readers = set(), set(), set(), {}
        for node in ast.walk(scope):
            if type(node) in types and id(node) not in operands and not isinstance(getattr(node, "ctx", None), (ast.Store, ast.Del)):
                text = ast.unparse(node)
                if text in keys:
                    used.add(text)
            pairs = []
            if isinstance(node, ast.Assign):
                pairs = [(target, node.value) for target in node.targets]
            elif isinstance(node, (ast.AnnAssign, ast.AugAssign, ast.NamedExpr)) and node.value is not None:
                pairs = [(node.target, node.value)]
            elif isinstance(node, (ast.For, ast.AsyncFor, ast.comprehension)):
                pairs = [(node.target, node.iter)]
            elif isinstance(node, (ast.With, ast.AsyncWith)):
                pairs = [(item.optional_vars, item.context_expr) for item in node.items if item.optional_vars is not None]
            for target, value in pairs:
                names = [name.id for name in ast.walk(target) if isinstance(name, ast.Name)]
                if not isinstance(target, ast.Name):
                    paired.update(names)
                inner = list(ast.walk(value))
                if any(accessor(item) for item in inner):
                    direct.update(names)
                for item in inner:
                    if isinstance(item, ast.Name):
                        readers.setdefault(item.id, set()).update(names)
        tainted, queue = set(direct), list(direct)
        while queue:
            for name in readers.get(queue.pop(), ()):
                if name not in tainted:
                    tainted.add(name)
                    queue.append(name)
        facts[id(scope)] = (used, paired, tainted)
        return facts[id(scope)]

    def open_value(value):
        for place in reach[id(value)]:
            used, paired, tainted = learn(place)
            if ast.unparse(value) in used:
                return True
            if any(accessor(item) or (isinstance(item, ast.Name) and item.id in tainted) for item in ast.walk(value)):
                return True
            if isinstance(value, ast.Name) and value.id in paired:
                return True
        return False

    exempt = set()
    for node, named, others in candidates:
        if not any(open_value(value) for value in others):
            exempt.update(id(value) for value in named)
    return exempt


def python(text):
    lines = io.StringIO(text, newline=None).readlines() or [""]
    try:
        tree = ast.parse(text)
        tokens = list(tokenize.generate_tokens(io.StringIO(text, newline=None).readline))
    except (SyntaxError, tokenize.TokenError, ValueError) as error:
        return {"status": "invalid", "reason": say("python-syntax", error=error.args[0] if error.args else error)}
    findings = []
    inventory = []
    for token in tokens:
        if token.type == tokenize.COMMENT:
            rule = "shebang" if token.start == (1, 0) and token.string.startswith("#!") else "comment"
            findings.append({"rule": rule, "line": token.start[0], "column": token.start[1] + 1, "length": len(token.string)})
    documented = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                documented.add(id(first))
    nested = set()
    compared = guarded(tree)
    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr):
            nested.update(id(part) for part in node.values)
    for node in ast.walk(tree):
        if id(node) in nested:
            continue
        if isinstance(node, ast.Expr) and pure(node.value) and textual(node.value):
            findings.append(located(lines, "docstring" if id(node) in documented else "inert-string", node))
            nested.update(id(item) for item in ast.walk(node.value))
        elif isinstance(node, ast.expr) and id(node) not in compared and fold(node) in DOC_ATTRIBUTES:
            findings.append(located(lines, "doc-reinjection", node))
            nested.update(id(item) for item in ast.walk(node))
        elif isinstance(node, ast.Name) and node.id in DOC_NAMES:
            findings.append(located(lines, "doc-reinjection", node))
        elif isinstance(node, ast.Attribute) and node.attr in DOC_NAMES:
            findings.append(located(lines, "doc-reinjection", node))
        elif isinstance(node, ast.ImportFrom) and any(alias.name in DOC_NAMES for alias in node.names):
            findings.append(located(lines, "doc-reinjection", node))
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in nested and has_space(node.value):
            inventory.append(located(lines, "literal", node))
        elif isinstance(node, ast.JoinedStr) and any(isinstance(part, ast.Constant) and has_space(part.value) for part in node.values):
            inventory.append(located(lines, "literal", node))
    findings.sort(key=lambda entry: (entry["line"], entry["column"]))
    inventory.sort(key=lambda entry: (entry["line"], entry["column"]))
    return {"status": "violations" if findings else "clean", "findings": findings, "inventory": inventory}


def yaml_check(text):
    try:
        import yaml
    except ImportError:
        return {"status": "unavailable", "reason": say("pyyaml-missing")}
    if os.path.dirname(os.path.realpath(yaml.__file__)) != os.path.realpath(os.path.join(PACKAGE, "python_modules", "yaml")):
        return {"status": "unavailable", "reason": say("pyyaml-missing")}
    try:
        tokens = list(yaml.scan(text, Loader=yaml.SafeLoader))
        documents = list(yaml.compose_all(text, Loader=yaml.SafeLoader))
    except yaml.YAMLError as error:
        return {"status": "invalid", "reason": say("yaml-syntax", error=str(error).splitlines()[0])}
    findings = []
    inventory = []
    starts = [0]
    for index, character in enumerate(text):
        if character == "\n":
            starts.append(index + 1)

    def at(index):
        low, high = 0, len(starts) - 1
        while low < high:
            middle = (low + high + 1) // 2
            if starts[middle] <= index:
                low = middle
            else:
                high = middle - 1
        return {"line": low + 1, "column": index - starts[low] + 1}

    unclear = []

    def gap(start, end):
        index = start
        while index < end:
            character = text[index]
            if character == "#":
                stop = text.find("\n", index, end)
                stop = end if stop < 0 else stop
                findings.append(dict(rule="comment", length=stop - index, **at(index)))
                index = stop
            elif character in " \t\r\n\ufeff":
                index += 1
            else:
                unclear.append(at(index))
                index += 1

    cursor = 0
    embedded = []
    for token in tokens:
        start = token.start_mark.index
        if start > cursor:
            gap(cursor, start)
        cursor = max(cursor, token.end_mark.index)
        if isinstance(token, yaml.ScalarToken):
            if token.style in ("|", ">"):
                header = start + 1
                while header < len(text) and text[header] in "+-0123456789":
                    header += 1
                stop = len(text)
                for index in range(header, len(text)):
                    if text[index] in "\r\n":
                        stop = index
                        break
                gap(header, stop)
            if token.style in ("|", ">") or token.start_mark.line != token.end_mark.line:
                embedded.append(at(start))
            if has_space(token.value):
                inventory.append(dict(kind="literal", length=token.end_mark.index - start, **at(start)))
    gap(cursor, len(text))
    if unclear:
        return {"status": "indeterminate", "reason": say("yaml-outside", line=unclear[0]["line"]),
                "findings": findings, "inventory": inventory}
    if any(not isinstance(document, (yaml.MappingNode, yaml.SequenceNode)) for document in documents):
        return {"status": "indeterminate", "reason": say("yaml-root"),
                "findings": findings, "inventory": inventory}
    if embedded:
        return {"status": "indeterminate", "findings": findings, "inventory": inventory,
                "reason": say("multi-line", line=embedded[0]["line"])}
    return {"status": "violations" if findings else "clean", "findings": findings, "inventory": inventory}


ACTING = (ast.Call, ast.Import, ast.ImportFrom, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Assign,
          ast.AugAssign, ast.NamedExpr, ast.Delete, ast.Global, ast.Nonlocal, ast.Raise, ast.With, ast.AsyncWith,
          ast.For, ast.AsyncFor, ast.While, ast.If, ast.Try, ast.Return, ast.Yield, ast.YieldFrom, ast.Await, ast.Lambda)


def acts(node):
    if isinstance(node, ACTING) or (isinstance(node, ast.AnnAssign) and node.value is not None):
        return True
    return any(acts(child) for child in ast.iter_child_nodes(node))


def python_program(text):
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return {"program": False}
    for statement in tree.body:
        if acts(statement):
            return {"program": True, "line": statement.lineno}
    return {"program": False}


def main():
    requests = json.load(sys.stdin)
    results = []
    for request in requests:
        try:
            if request["language"] == "python":
                results.append(python(request["text"]))
            elif request["language"] == "python-program":
                results.append(python_program(request["text"]))
            else:
                results.append(yaml_check(request["text"]))
        except RecursionError:
            results.append({"status": "indeterminate", "reason": say("too-nested")})
    json.dump(results, sys.stdout)


main()
