import os
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

import pr_gate as gate
from release_evidence import ANALYZERS, ANALYZER_SOURCE, git, sha
from test_release_evidence import commit, expect, write


def run(root):
    failure = subprocess.run([sys.executable, "-B", "-E", "-s", gate.__file__], capture_output=True,
                             text=True, env={"PATH": os.environ["PATH"], "TRUSTED": "invalid"})
    assert failure.returncode != 0 and gate.TEXT["failed"] in failure.stdout
    source = root / "trial"
    git(root, "init", "-q", source)
    sample = source / "trial.py"
    write(sample, 'text = """\nx = 1\ny = 2\nz = 3\n"""\n')
    write(source / "removed.py", "x = 0\n")
    write(source / "old.py", "a = 1\n")
    common = commit(source)
    write(sample, sample.read_text().replace("y = 2", "y = 2  # why"))
    base = commit(source)
    write(source / "advanced.py", "x = 2\n")
    advanced = commit(source)
    git(source, "switch", "-q", "--detach", common)
    write(sample, 'text = ""\nx = 1\ny = 2\nz = 3\nprint(text)\n')
    (source / "removed.py").unlink()
    (source / "old.py").rename(source / "-<tag>|\n.py")
    write(source / "data.bin", "uncovered\n")
    write(source / "run.sh", f"touch '{root}/executed'\n")
    (source / "link.py").symlink_to(sample)
    write(source / "plugins/shipguard/cli/zero-comment-gate.mjs", "throw Error('candidate executed')\n")
    write(source / "release/inputs.json", {})
    write(source / "exec.json", {})
    (source / "exec.json").chmod(0o755)
    write(source / "steps.yml", "command: |\n  echo ok\n")
    (source / "module").mkdir()
    git(source, "update-index", "--add", "--cacheinfo", f"160000,{common},module")
    head = commit(source)
    tree = git(source, "merge-tree", "--write-tree", base, head).decode().strip()

    def proposed(first, second, result=tree):
        value = git(source, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                    "commit-tree", result, "-p", first, "-p", second, "-m", "Trial").decode().strip()
        git(source, "update-ref", "refs/pull/1/merge", value)
        return value

    merge = proposed(base, head)
    branch = "refs/heads/target"
    git(source, "update-ref", branch, base)
    event = {"number": 1, "pull_request": {"base": {"sha": base, "ref": "target"}, "head": {"sha": head},
                                         "merge_commit_sha": None}}
    with patch.object(gate, "ROOT", source):
        expect(ValueError, gate.policy)
    pins = gate.policy()
    rule = b"Trial rule\n"
    pins["rule"]["sha256"] = sha(rule)

    def verify():
        with tempfile.TemporaryDirectory(dir=root) as directory:
            work = Path(directory)
            repo = work / "repo.git"
            git(work, "init", "-q", "--bare", repo)
            (work / ANALYZERS).symlink_to(gate.ROOT / ANALYZER_SOURCE)
            write(work / "rule/rule.md", rule.decode())
            output = []
            with patch.object(gate, "REMOTE", str(source)):
                gate.review(repo, event, work, pins, output.append)
            return "\n".join(output)

    before, after = verify().split(gate.TEXT["merge"])
    assert "trial.py  clean" in before and "3:8 comment" not in before
    assert gate.TEXT["incomplete"] in after and gate.TEXT["complete"] not in after
    assert "trial.py  violations" in after and "3:8 comment" in after and merge in after
    assert "removed.py" not in before and "old.py" not in before and "-%3Ctag%3E%7C%0A.py  clean" in before
    assert "link.py  partial" in before and "module  partial" in before and "data.bin  uncovered" in before
    assert "run.sh  clean" in before and not (root / "executed").exists()
    assert "exec.json  indeterminate" in before and f"{common} → {head}" in before
    assert "steps.yml  indeterminate" in before and gate.TEXT["partial"] in before
    assert "zero-comment-gate.mjs  clean" in before and "inputs.json  clean" in before
    event["pull_request"]["base"]["sha"] = common
    assert f"{base} → {merge}" in verify()
    event["pull_request"]["base"]["sha"] = advanced
    assert gate.TEXT["missing"] in verify()
    event["pull_request"]["base"]["sha"] = base
    git(source, "update-ref", "refs/pull/1/merge", head)
    assert gate.TEXT["missing"] in verify()
    event["pull_request"].update(merged=True, merge_commit_sha=merge)
    actual = verify()
    assert gate.TEXT["actual"] in actual and "3:8 comment" in actual
    pr = event["pull_request"]
    pr.update(merged=False, head={"sha": base}, base={"sha": common, "ref": "target"})
    git(source, "update-ref", branch, common)
    clean_tree = git(source, "rev-parse", f"{base}^{{tree}}").decode().strip()
    proposed(common, base, clean_tree)
    complete = verify()
    assert gate.TEXT["complete"] in complete and gate.TEXT["incomplete"] not in complete

    def fake(work, pins, paths):
        return [dict(partial, path=str(path)) if path.name != "check.py" else {"status": "clean"} for path in paths]

    partial = {"status": "unavailable", "inventory": [], "findings": []}
    with patch.object(gate, "check", fake):
        expect(ValueError, verify)
        partial.update(status="violations", findings=[{"line": 1, "column": 1, "rule": "comment"}] * 20000)
        truncated = verify()
        assert gate.TEXT["truncated"] in truncated and gate.TEXT["incomplete"] in truncated
        assert len(truncated.encode()) < 800000
        partial.update(status="clean", findings=[])
        proposed(common, head)
        wrong = verify()
        assert gate.TEXT["missing"] in wrong and gate.TEXT["incomplete"] in wrong
        proposed(advanced, base)
        assert gate.TEXT["missing"] in verify()
        other = proposed(head, base)
        crossed = proposed(merge, other)
        git(source, "update-ref", branch, merge)
        pr["head"]["sha"], pr["base"]["sha"] = other, merge
        ambiguous = verify()
        assert gate.TEXT["common"] in ambiguous and gate.TEXT["incomplete"] in ambiguous and crossed in ambiguous
    pins["rule"]["sha256"] = "0" * 64
    expect(ValueError, verify)
    result = []
    sample.unlink()
    deletion = commit(source)
    gate.inspect(source, head, deletion, "head", root, pins, result.append)
    assert gate.TEXT["empty"] in result
    result.clear()
    record = {"line": 1, "column": 1, "rule": "comment", "needed": "execution"}
    partial = {"status": "uncovered", "inventory": [{"kind": "unread-program"}],
               "findings": [record]}
    with patch.object(gate, "check", fake):
        assert gate.inspect(source, common, base, "head", root, pins, result.append) == "incomplete"
    body = "\n".join(result)
    assert "comment execution" in body and "uncertain=1" in body and "Findings 1" in body
    partial.update(status="failed", inventory=[], findings=[])
    with patch.object(gate, "check", fake):
        assert gate.inspect(source, common, base, "head", root, pins, result.append) == "incomplete"
    assert "trial.py  failed" in "\n".join(result)
    print("PR gate passed: merge-only finding, untrusted inputs, partial coverage, stale merge, rule mismatch")


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder).resolve()
    os.environ["HOME"] = str(root)
    run(root)
