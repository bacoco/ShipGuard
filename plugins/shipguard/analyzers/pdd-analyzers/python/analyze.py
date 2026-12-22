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
with open(os.path.join(PACKAGE, "parameters.json"), encoding="utf-8") as handle:
    DOC_NAMES = tuple(json.load(handle)["python"]["documentation_names"])
with open(os.path.join(PACKAGE, "messages.json"), encoding="utf-8") as handle:
    TEXTS = json.load(handle)


def say(key, **values):
    return re.sub(r"\{(\w+)\}", lambda match: str(values[match.group(1)]), TEXTS[key])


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
    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr):
            nested.update(id(part) for part in node.values)
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, (str, bytes)):
            findings.append(located(lines, "docstring" if id(node) in documented else "inert-string", node))
            nested.add(id(node.value))
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.JoinedStr):
            findings.append(located(lines, "inert-string", node))
            nested.add(id(node.value))
        elif isinstance(node, ast.Name) and node.id in DOC_NAMES:
            findings.append(located(lines, "doc-reinjection", node))
        elif isinstance(node, ast.Attribute) and node.attr in DOC_NAMES:
            findings.append(located(lines, "doc-reinjection", node))
        elif isinstance(node, ast.Constant) and node.value in DOC_NAMES:
            findings.append(located(lines, "doc-reinjection", node))
            nested.add(id(node))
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
