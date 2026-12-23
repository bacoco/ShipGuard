import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote_from_bytes
from urllib.request import urlopen

from prepare_release_inputs import read_tree
from release_evidence import ANALYZERS, ANALYZER_SOURCE, REPO, dependencies, git, require, sha

ROOT = Path(__file__).resolve().parents[1]
TEXT = json.loads((ROOT / "scripts/pr-gate-messages.json").read_bytes())
REMOTE = f"https://github.com/{REPO}.git"
GATE = ROOT / "plugins/shipguard/cli/zero-comment-gate.mjs"


def commit(value):
    require(isinstance(value, str) and re.fullmatch("[0-9a-f]{40}", value), TEXT["identity"])
    return value


def policy():
    path = ROOT / "release/inputs.json"
    require(path.is_file(), TEXT["rule"])
    pins = json.loads(path.read_bytes())
    rule = pins.get("rule")
    require(isinstance(rule, dict) and rule.get("version") and rule.get("commit")
            and re.fullmatch("[0-9a-f]{64}", rule.get("sha256") or ""), TEXT["rule"])
    return pins


def prepare(work, trusted, pins):
    require(git(ROOT, "rev-parse", "HEAD").decode().strip() == commit(trusted), TEXT["identity"])
    rule = pins["rule"]
    revision = commit(rule["commit"])
    url = f"https://raw.githubusercontent.com/bacoco/progressive-disclosure-documentation/{revision}/src/pdd/resources/rule.md"
    try:
        with urlopen(url, timeout=30) as response:
            data = response.read()
    except OSError as error:
        raise ValueError(TEXT["rule"]) from error
    require(data.strip() and sha(data) == rule["sha256"], TEXT["rule"])
    (work / "rule").mkdir()
    (work / "rule/rule.md").write_bytes(data)
    sources = read_tree(ROOT, trusted, ANALYZER_SOURCE)
    files = {f"{ANALYZERS}/{name}": (None, value) for name, value in sources.items()}
    dependencies(files, pins)
    for name, (_, value) in files.items():
        path = work / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value)


def check(work, pins, paths):
    run = subprocess.run(["node", GATE, "--pdd", shutil.which("node"), "--rule-sha256", pins["rule"]["sha256"],
                          "--analyzers", work / ANALYZERS, "--", *paths], cwd=work / "probe",
                         stdout=subprocess.PIPE, timeout=380, env={"PATH": os.environ["PATH"],
                         "HOME": str(work), "NODE_OPTIONS": "--no-global-search-paths"})
    result = json.loads(run.stdout)
    require(result["schema"] == "shipguard/zero-comment-gate/1" and result["exit"] == run.returncode
            and result["rule"]["status"] == "verified" and result["rule"]["sha256"] == pins["rule"]["sha256"],
            TEXT["rule"])
    analyzer = result["analyzers"]
    require(analyzer["status"] == "ran" and analyzer["name"] == "pdd-analyzers"
            and analyzer["version"] == pins["analyzers"]["version"]
            and len(result["files"]) == result["summary"]["files"] == len(paths), TEXT["analyzer"])
    for path, file in zip(paths, result["files"]):
        require(file["path"] == str(path) and not file["stale"] and file["sha256"] == sha(path.read_bytes()),
                TEXT["analyzer"])
    return result["files"]


def tree(repo, revision):
    entries = {}
    for record in git(repo, "ls-tree", "-rlz", commit(revision)).split(b"\0")[:-1]:
        info, path = record.split(b"\t", 1)
        entries[path] = info.split()
    return entries


def inspect(repo, start, end, label, work, pins, emit):
    before = tree(repo, start)
    changed = [(path, entry) for path, entry in tree(repo, end).items() if before.get(path) != entry]
    emit(TEXT["scope"].format(label=TEXT[label], count=len(changed)))
    emit(f"{start} → {end}")
    if not changed:
        emit(TEXT["empty"])
    details = []
    budget = 256 * 1024 * 1024
    unavailable = False
    partial = findings = inventory = 0
    with tempfile.TemporaryDirectory(dir=work) as folder:
        paths = {}
        for i, (path, (mode, kind, oid, size)) in enumerate(changed):
            name = quote_from_bytes(path)
            leaf = path.split(b"/")[-1]
            if (mode not in (b"100644", b"100755") or kind != b"blob" or int(size) > min(budget, 8388608)
                    or leaf in (b"", b".", b"..") or len(leaf) > 255 or os.fsdecode(leaf).encode("utf-8", "ignore") != leaf):
                partial += 1
                details.append(f"    {name}  {TEXT['skipped']}")
                continue
            budget -= int(size)
            target = Path(folder) / str(i) / os.fsdecode(leaf)
            target.parent.mkdir()
            target.write_bytes(git(repo, "cat-file", "blob", oid))
            target.chmod(int(mode, 8) & 0o777)
            paths[target] = name
        batch = list(paths)
        for i in range(0, len(batch), 64):
            for file in check(work, pins, batch[i:i + 64]):
                name = paths[Path(file["path"])]
                state = file["status"]
                unknown = sum(item["kind"] in ("unread-program", "unproven-program") for item in file["inventory"])
                partial += state not in ("clean", "violations") or unknown > 0
                unavailable |= state == "unavailable"
                findings += len(file["findings"])
                inventory += len(file["inventory"])
                details.append(f"    {name}  {state}  inventory={len(file['inventory'])}  uncertain={unknown}")
                for item in file["findings"]:
                    details.append(f"      {item['line']}:{item['column']} {item['rule']} {item.get('needed', '')}".rstrip())
    emit(TEXT["total"].format(findings=findings, inventory=inventory, partial=partial))
    if partial:
        emit(TEXT["partial"])
    body = "\n".join(details).encode()
    emit(body[:350000].decode("utf-8", "ignore"))
    if len(body) > 350000:
        emit(TEXT["truncated"])
    if unavailable:
        return "unavailable"
    return "incomplete" if partial or len(body) > 350000 else "complete"


def review(repo, event, work, pins, emit):
    pr = event["pull_request"]
    head, base = commit(pr["head"]["sha"]), commit(pr["base"]["sha"])
    number = event["number"]
    require(type(number) is int and number > 0, TEXT["identity"])
    emit(TEXT["event"].format(number=number, base=base, head=head))
    probe = work / "probe"
    probe.mkdir()
    shutil.copyfile(ROOT / "scripts/release-rule.cjs", probe / "rule")
    sample = probe / "check.py"
    sample.write_text("x = 1\n")
    require(check(work, pins, [sample])[0]["status"] == "clean", TEXT["analyzer"])
    fetch = ["fetch", "-q", "--no-tags", "--no-recurse-submodules", REMOTE]
    merged = pr.get("merged") is True
    results = []
    if not merged:
        git(repo, *fetch, base, head)
        common = subprocess.run(["git", "-C", repo, "merge-base", "--all", base, head], stdout=subprocess.PIPE)
        bases = common.stdout.decode().split()
        if common.returncode == 0 and len(bases) == 1:
            results.append(inspect(repo, commit(bases[0]), head, "head", work, pins, emit))
        else:
            emit(TEXT["common"])
            results.append("incomplete")
    try:
        if merged:
            merge = commit(pr["merge_commit_sha"])
            git(repo, *fetch, merge)
        else:
            branch = "refs/heads/" + pr["base"]["ref"]
            git(repo, "check-ref-format", branch)
            git(repo, *fetch, f"refs/pull/{number}/merge:refs/check/merge", f"{branch}:refs/check/base")
            merge = commit(git(repo, "rev-parse", "refs/check/merge").decode().strip())
            current = commit(git(repo, "rev-parse", "refs/check/base").decode().strip())
        parents = git(repo, "rev-list", "--parents", "-1", merge).decode().split()[1:]
    except subprocess.CalledProcessError:
        if merged:
            raise
        parents = []
    if (len(parents) == 2 and parents[1] == head
            and (merged or (parents[0] == current and subprocess.run(
                ["git", "-C", repo, "merge-base", "--is-ancestor", base, current]).returncode == 0))):
        results.append(inspect(repo, parents[0], merge, "actual" if merged else "merge", work, pins, emit))
    else:
        emit(TEXT["missing"])
        results.append("incomplete")
    require("unavailable" not in results, TEXT["analyzer"])
    emit(TEXT["incomplete" if "incomplete" in results else "complete"])


def report(message):
    print(message, flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
            print(message, file=output, end="\n\n")


if __name__ == "__main__":
    report(TEXT["title"])
    report(TEXT["policy"])
    try:
        trusted = commit(os.environ["TRUSTED"])
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
        pins = policy()
        report(TEXT["trusted"].format(commit=trusted, rule=pins["rule"]["sha256"], version=pins["analyzers"]["version"]))
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder).resolve()
            prepare(work, trusted, pins)
            repo = work / "objects.git"
            git(work, "init", "-q", "--bare", repo)
            review(repo, event, work, pins, report)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
        report(TEXT["failed"])
        if str(error) in TEXT.values():
            report(str(error))
        sys.exit(str(error) if str(error) in TEXT.values() else type(error).__name__)
