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
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import programs
with open(os.path.join(PACKAGE, "parameters.json"), encoding="utf-8") as handle:
    NAMES = json.load(handle)["python"]
DOC_ATTRIBUTES = tuple(NAMES["documentation_attributes"])
DOC_NAMES = DOC_ATTRIBUTES + tuple(NAMES["documentation_readers"])
DYNAMIC_ACCESSORS = tuple(NAMES["dynamic_accessors"])
DYNAMIC_CONSUMERS = tuple(NAMES["dynamic_consumers"])
DYNAMIC_BUILTINS = tuple(NAMES["dynamic_builtins"])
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


COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
SCOPES = (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda) + COMPREHENSIONS


def spelling(node):
    if isinstance(node, ast.Constant):
        return node.value if isinstance(node.value, str) and node.value.startswith("__") and node.value.endswith("__") else None
    for field in ("id", "attr", "name", "arg", "asname"):
        if isinstance(getattr(node, field, None), str):
            return getattr(node, field)
    return None


def safe_text(node):
    text = fold(node)
    return (text is not None and text.isidentifier() and not (text.startswith("__") and text.endswith("__"))
            and text not in DOC_NAMES + DYNAMIC_ACCESSORS + DYNAMIC_CONSUMERS + DYNAMIC_BUILTINS)


def closed(iterable):
    return isinstance(iterable, (ast.Tuple, ast.List)) and all(safe_text(item) for item in iterable.elts)


def unresolved(tree, parent):
    def proven(name, call):
        if safe_text(name):
            return True
        comprehension = parent.get(id(call))
        if not isinstance(name, ast.Name) or not isinstance(comprehension, COMPREHENSIONS):
            return False
        produced = [comprehension.key, comprehension.value] if isinstance(comprehension, ast.DictComp) else [comprehension.elt]
        if not any(call is item for item in produced) or len(comprehension.generators) != 1:
            return False
        generator = comprehension.generators[0]
        if generator.is_async or generator.ifs or not isinstance(generator.target, ast.Name) or generator.target.id != name.id:
            return False
        if not closed(generator.iter):
            return False
        branching = (ast.NamedExpr, ast.Lambda, ast.IfExp, ast.BoolOp, ast.Await, ast.Yield, ast.YieldFrom) + COMPREHENSIONS
        return not any(isinstance(item, branching) for item in ast.walk(comprehension) if item is not comprehension)

    for node in ast.walk(tree):
        text = spelling(node)
        if text in DYNAMIC_CONSUMERS:
            return True
        if text in DYNAMIC_BUILTINS and not isinstance(node, ast.Constant):
            if not isinstance(node, ast.Attribute) or getattr(node.value, "id", None) == "builtins":
                return True
        if text in DYNAMIC_ACCESSORS:
            call = parent.get(id(node))
            if not (isinstance(node, (ast.Name, ast.Attribute)) and isinstance(call, ast.Call) and call.func is node):
                return True
            if len(call.args) < 2 or any(isinstance(item, ast.Starred) for item in call.args[:2]) or not proven(call.args[1], call):
                return True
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
    owner, parent, stack = {}, {}, [(tree, tree)]
    while stack:
        node, scope = stack.pop()
        owner[id(node)] = scope
        inner = node if isinstance(node, SCOPES) else scope
        for child in ast.iter_child_nodes(node):
            parent[id(child)] = node
            stack.append((child, inner))
    if unresolved(tree, parent):
        return set()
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
            if isinstance(scope, COMPREHENSIONS):
                names.update(item.id for generator in scope.generators for item in ast.walk(generator.target) if isinstance(item, ast.Name))
            elif isinstance(scope, (ast.FunctionDef, ast.AsyncFunctionDef)):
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

    def places(value, scope):
        found = [scope]
        remaining = {item.id for item in ast.walk(value) if isinstance(item, ast.Name)
                     and not (isinstance(parent.get(id(item)), ast.Call) and parent[id(item)].func is item)} - local_names(scope)
        while remaining and scope is not tree:
            scope = owner[id(scope)]
            found.append(scope)
            remaining -= local_names(scope)
        return found

    wanted, kinds, reach = {}, {}, {}
    for node, _, others in candidates:
        for value in others:
            reach[id(value)] = places(value, owner[id(node)])
            for place in reach[id(value)]:
                wanted.setdefault(id(place), set()).add(ast.unparse(value))
                kinds.setdefault(id(place), set()).add(type(value))
    facts = {}

    def learn(scope):
        if id(scope) not in facts:
            keys, types = wanted.get(id(scope), set()), kinds.get(id(scope), set())
            used, paired = set(), set()
            for node in ast.walk(scope):
                if type(node) in types and id(node) not in operands and not isinstance(getattr(node, "ctx", None), (ast.Store, ast.Del)):
                    text = ast.unparse(node)
                    if text in keys:
                        used.add(text)
                targets = []
                if isinstance(node, ast.Assign):
                    targets = node.targets
                elif isinstance(node, (ast.For, ast.AsyncFor, ast.comprehension, ast.With, ast.AsyncWith)):
                    targets = [node.target] if not isinstance(node, (ast.With, ast.AsyncWith)) else [item.optional_vars for item in node.items if item.optional_vars is not None]
                for target in targets:
                    if not isinstance(target, ast.Name):
                        paired.update(item.id for item in ast.walk(target) if isinstance(item, ast.Name))
            facts[id(scope)] = (used, paired)
        return facts[id(scope)]

    def open_value(value):
        for place in reach[id(value)]:
            used, paired = learn(place)
            if ast.unparse(value) in used or (isinstance(value, ast.Name) and value.id in paired):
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
    return {"status": "violations" if findings else "clean", "findings": findings, "inventory": inventory, "programs": programs.read(tree, text)}


def aligned(text, token):
    end = token.end_mark.index
    cursor, block = token.start_mark.index, token.style in ("|", ">")
    indent = None
    if block and not token.value:
        return []
    if block:
        header = text[cursor:end].split("\n", 1)[0]
        body = [line for line in text[cursor:end].split("\n")[1:] if line.strip()]
        if not body or any(character.isdigit() for character in header.split("#")[0]):
            return None
        indent = len(body[0]) - len(body[0].lstrip(" "))
        cursor += len(header) + 1
    elif token.style:
        return None

    def margin(index):
        stop = index
        while stop < end and text[stop] in " \t" and (indent is None or (text[stop] == " " and stop - index < indent)):
            stop += 1
        return stop

    marks, fresh = [], block
    cursor = margin(cursor) if block else cursor
    for character in token.value:
        while fresh and character != "\n" and cursor < end and text[cursor] == "\n":
            cursor = margin(cursor + 1)
        folded = character == " " and not fresh and text[cursor:cursor + 1] == "\n"
        if cursor >= end or not (folded or text[cursor] == character):
            return None
        marks.append(cursor)
        fresh = text[cursor] == "\n"
        cursor = margin(cursor + 1) if fresh else cursor + 1
    return marks


NOTABLE = re.compile(
    r"""[\x00-\x08\x0e-\x1f]|#|(?<!\bhttp:)(?<!\bhttps:)//|\bhttps?://(?![\w-]+(\.[\w-]+)+([/:?),;\s]|$))|/\*|--|\(\*|\{-|["`\\]|[$=<>]\(|\besac\b"""
    r"""|(?<![^\W_])(?<![^\W_]')'|(?<![^\W\d_])([rbuf]{1,2}|not|void|typeof|and|or|in|is|if|else|do|delete|await|yield|throw|case)'|(?<![\w.])[\d.][\w.]*(and|or|in|is|if|else)'|^[ \t]*t'[^'\n]*'[ \t]*$"""
    r"""|(^|[;&|({!]|(?<!\S)[^\s=<>]*[=<>]\S*[ \t]|[<>][&|]?[ \t]+\S+[ \t]|\b(if|then|elif|else|do|while|until|time|env|exec|command|builtin|nohup|sudo|doas|nice|eval|coproc)[ \t])[ \t]*:"""
    r"""|^[ \t]*(@?rem\b|[;%!=])""",
    re.IGNORECASE | re.MULTILINE,
)
OPTIONS = re.compile(r"\b(time|env|exec|command|builtin|nohup|sudo|doas|nice|eval|coproc)([ \t]+-\S*)+", re.IGNORECASE)
GLUED = re.compile(r"(?<![^\s'])[^\s']+'")
EXECUTED = re.compile(r"(?<![a-z])(run|scripts?|cmds?|commands?|args|arguments|entrypoint|exec|shell|eval|program|hooks?)(?![a-z])", re.IGNORECASE)
HOSTED = re.compile(r"(ubuntu|macos)-(latest|slim|[0-9.]+)(-[a-z0-9]+)*|linux|macos", re.IGNORECASE)


def notable(value):
    bare = value.replace("'", "")
    for form in (value, bare, OPTIONS.sub(r"\1", bare)):
        sign = NOTABLE.search(form) or next((run for run in GLUED.finditer(form) if re.search("[=<>]", run[0])), None)
        if sign:
            return sign
    return None


def described(yaml, documents):
    data, executed = set(), set()
    seen, stack = set(), [(document, False) for document in documents]
    while stack:
        node, runs = stack.pop()
        if (id(node), runs) in seen:
            continue
        seen.add((id(node), runs))
        if isinstance(node, yaml.MappingNode):
            for key, value in node.value:
                stack.append((key, True))
                stack.append((value, runs or not isinstance(key, yaml.ScalarNode) or bool(EXECUTED.search(re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", key.value)))))
        elif isinstance(node, yaml.SequenceNode):
            stack.extend((item, runs) for item in node.value)
        else:
            (executed if runs else data).add(node.start_mark.index)
    return data - executed


def embedded_commands(yaml, text, document, tokens, at, composed):
    prefix = "tag:yaml.org,2002:"
    shared, seen, stack = set(), {id(document)}, [document]
    while stack:
        node = stack.pop()
        children = [child for pair in node.value for child in pair] if isinstance(node, yaml.MappingNode) else node.value if isinstance(node, yaml.SequenceNode) else []
        for child in children:
            if id(child) in seen:
                shared.add(id(child))
            else:
                seen.add(id(child))
                stack.append(child)

    def fields(node):
        if not isinstance(node, yaml.MappingNode) or node.tag != prefix + "map" or id(node) in shared:
            return {}
        names = [key.value for key, _ in node.value]
        if any(not isinstance(key, yaml.ScalarNode) for key, _ in node.value) or len(set(names)) != len(names):
            return {}
        return {key.value: value for key, value in node.value if key.tag == prefix + "str"}

    spans = {token.start_mark.index: token for token in tokens}
    explained = set()

    def part(node, split):
        start = node.start_mark.index
        entry = dict(text=node.value, split=split, marks=None, **at(start))
        if start in spans:
            marks = aligned(text, spans[start])
            if marks is None:
                return None
            entry["marks"] = [[place["line"], place["column"]] for place in map(at, marks)]
        return entry

    def parts(node):
        if node is None or (isinstance(node, yaml.ScalarNode) and node.tag == prefix + "null"):
            return []
        if isinstance(node, yaml.ScalarNode):
            return [part(node, True)]
        if isinstance(node, yaml.SequenceNode) and node.tag == prefix + "seq" and id(node) not in shared:
            return [part(item, False) if isinstance(item, yaml.ScalarNode) else None for item in node.value]
        return [None]

    commands = []

    def keep(form, items, **extra):
        if None not in items and any(item["marks"] is not None for item in items):
            commands.append(dict(form=form, parts=items, **extra))
            explained.update((item["line"], item["column"]) for item in items if item["marks"] is not None)

    def declared(owner, *path):
        for name in path:
            if not isinstance(owner, yaml.MappingNode) or not any(key.value in (name, "<<") for key, _ in owner.value):
                return None
            owner = fields(owner).get(name)
            if owner is None:
                return ""
        return owner.value if isinstance(owner, yaml.ScalarNode) and owner.tag == prefix + "str" else ""

    root = fields(document)
    triggered = any(key.value == "on" for key, _ in document.value) if root else False
    for job_node in fields(root.get("jobs")).values() if triggered else ():
        job = fields(job_node)
        steps, machine = job.get("steps"), job.get("runs-on")
        labels = machine.value if isinstance(machine, yaml.SequenceNode) else [machine]
        known = any(isinstance(label, yaml.ScalarNode) and HOSTED.fullmatch(label.value) for label in labels)
        for step in steps.value if isinstance(steps, yaml.SequenceNode) and id(steps) not in shared else ():
            block = fields(step).get("run")
            if isinstance(block, yaml.ScalarNode):
                chosen = (declared(owner, *path) for owner, path in ((step, ["shell"]), (job_node, ["defaults", "run", "shell"]), (document, ["defaults", "run", "shell"])))
                shell = next((value for value in chosen if value is not None), "bash" if known else "")
                keep("workflow", [part(block, False)], shell=shell)

    for name, node in fields(root.get("services")).items() if composed else ():
        service = fields(node) if name != "<<" else {}
        keep("exec", parts(service.get("entrypoint")) + parts(service.get("command")))
        health = fields(service.get("healthcheck"))
        disabled = health.get("disable")
        test = health.get("test") if disabled is None or (isinstance(disabled, yaml.ScalarNode) and disabled.value.lower() == "false") else None
        items = parts(test)
        if isinstance(test, yaml.ScalarNode):
            keep("shell", items)
        elif items and items[0] and items[0]["text"] == "CMD":
            keep("exec", items[1:])
        elif len(items) == 2 and items[0] and items[0]["text"] == "CMD-SHELL":
            keep("shell", items[1:])
    return commands, explained, composed or (triggered and "jobs" in root)


def yaml_check(text, composed):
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
    spanning = []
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
                spanning.append(token)
            if has_space(token.value):
                inventory.append(dict(kind="literal", length=token.end_mark.index - start, **at(start)))
    gap(cursor, len(text))
    if unclear:
        return {"status": "indeterminate", "reason": say("yaml-outside", line=unclear[0]["line"]),
                "findings": findings, "inventory": inventory}
    if any(not isinstance(document, (yaml.MappingNode, yaml.SequenceNode)) for document in documents):
        return {"status": "indeterminate", "reason": say("yaml-root"),
                "findings": findings, "inventory": inventory}
    commands, explained, executes = [], set(), composed
    if spanning and len(documents) == 1:
        commands, explained, executes = embedded_commands(yaml, text, documents[0], spanning, at, composed)
    result = {"status": "violations" if findings else "clean", "findings": findings, "inventory": inventory, "commands": commands}
    data = set() if executes or not spanning else described(yaml, documents)
    for token in spanning:
        place = at(token.start_mark.index)
        sign = notable(token.value) if token.start_mark.index in data else None
        if (place["line"], place["column"]) in explained or (token.start_mark.index in data and not sign):
            continue
        reason = say("text-sign", line=place["line"], sign=sign.group(0).strip()[:20]) if sign else say("multi-line", line=place["line"])
        result.update(status="indeterminate", reason=reason)
        break
    return result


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
                results.append(yaml_check(request["text"], request.get("composed", False)))
        except RecursionError:
            results.append({"status": "indeterminate", "reason": say("too-nested")})
    written = []
    for result in results:
        try:
            written.append(json.dumps(result))
        except RecursionError:
            written.append(json.dumps(dict(result, programs=programs.LOST)))
    sys.stdout.write("[" + ",".join(written) + "]")


main()
