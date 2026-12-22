import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
import release_evidence as release

ROOT = Path(__file__).resolve().parents[1]


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")


def commit(root):
    release.git(root, "add", ".")
    release.git(root, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                "commit", "-qm", "Fixture")
    return release.git(root, "rev-parse", "HEAD").decode().strip()


def test(work):
    source, pdd, out = work / "source", work / "pdd", work / "out"
    for root in (source, pdd):
        root.mkdir()
        release.git(root, "init", "-q")
    rule = "Synthetic rule.\n"
    identity = {"version": "1.2.3", "sha256": release.sha(rule.encode())}
    write(work / "foreign/pdd/__init__.py", "raise SystemExit(73)\n")
    os.environ.setdefault("PYTHONPATH", str(work / "foreign"))
    write(pdd / "src/pdd/__init__.py", "")
    write(pdd / "src/pdd/resources/rule.md", rule)
    contract = {**identity, "schema": "pdd.rule.v1", "bytes": len(rule), "text": rule}
    write(pdd / "src/pdd/cli.py", f"print({json.dumps(contract)!r})\n")
    identity["commit"] = commit(pdd)
    for path in [*release.MARKETS, "scripts/release_evidence.py", "scripts/check-release-components.mjs",
                 "scripts/release-rule.cjs", "release/messages.json"]:
        (source / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, source / path)
    for path in release.git(ROOT, "ls-files", "-z", release.PLUGIN).decode().split("\0"):
        if path and not path.startswith(release.ANALYZER_SOURCE + "/"):
            (source / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(ROOT / path, source / path)
    plugin = source / release.PLUGIN
    tag = "v" + json.loads((plugin / ".claude-plugin/plugin.json").read_text())["version"]
    analyzer = source / release.ANALYZER_SOURCE
    package = {"name": "pdd-analyzers", "version": "0.2.0"}
    write(analyzer / "package.json", package)
    write(analyzer / "package-lock.json", {**package, "lockfileVersion": 3, "packages": {"": package}})
    write(analyzer / "index.mjs", "export const available = true\n")
    tree = {"analyzers/" + path.name: (0o644, path.read_bytes()) for path in analyzer.iterdir()}
    binding = {key: identity[key] for key in ("version", "sha256")}
    declared = {"version": package["version"], "rule": binding,
                "source_sha256": release.fingerprint(tree, "analyzers")}
    inputs = source / "release/inputs.json"
    write(inputs, {"rule": identity, "analyzers": declared})
    gate = plugin / "cli/zero-comment-gate.mjs"
    write(gate, """import { available } from '../../../analyzers/index.mjs'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const args = process.argv.slice(2)
const command = args[args.indexOf('--pdd') + 1]
const hash = execFileSync(command, ['rule', '--sha256'], {encoding: 'utf8'}).trim()
if (!execFileSync(command, ['rule']).equals(readFileSync('../rule/rule.md'))) process.exit(2)
if (!available || args[args.indexOf('--analyzers') + 1] !== '../analyzers') process.exit(2)
const mismatch = !args.includes(hash)
const violation = readFileSync(args.at(-1), 'utf8').includes('//')
const code = mismatch ? 3 : violation ? 1 : 0
console.log(JSON.stringify({
  schema: 'shipguard/zero-comment-gate/1', exit: code,
  rule: { status: mismatch ? 'mismatch' : 'verified', sha256: hash },
  analyzers: { version: '0.2.0', status: 'ran' },
  files: [{ status: violation ? 'violations' : 'clean', findings: violation ? [{rule:'comment'}] : [] }]
}))
process.exitCode = code
""")
    head = commit(source)

    def build(dest, expected, revision=head, version=tag):
        run = subprocess.run([sys.executable, source / "scripts/release_evidence.py",
                              "build", version, revision, dest, "--pdd", pdd],
                             text=True, capture_output=True)
        assert run.returncode == (0 if not expected else 1), run.stderr
        assert expected in run.stderr, run.stderr
        assert dest.exists() == (not expected)

    build(out, "")
    manifest = json.loads((out / release.MANIFEST).read_bytes())
    bundle = out / release.BUNDLE
    blob = bundle.read_bytes()
    assert manifest["commit"] == head and manifest["tag"] == tag
    assert manifest["bundle"]["sha256"] == release.sha(blob)
    assert manifest["components"]["rule"] == {"path": release.RULE, **identity}
    assert manifest["components"]["analyzers"]["version"] == package["version"]
    assert release.unpack(blob)[release.RULE][1] == rule.encode()
    assert release.unpack(blob)[str(gate.relative_to(source))][1] == gate.read_bytes()
    build(work / "repeat", "")
    assert (work / "repeat" / release.BUNDLE).read_bytes() == blob
    print(release.MESSAGES["package_pass"])

    assert release.check_bundle(manifest, blob, tag, head) == manifest
    with patch("subprocess.run") as gh:
        assert release.verify(out, tag, head) == manifest
        gh.assert_called_once()
        args = gh.call_args.args[0]
        assert args[:3] == ["gh", "attestation", "verify"]
        assert args[3].name == release.MANIFEST
        assert args[4:] == ["--hostname", "github.com", "--repo", "bacoco/ShipGuard",
                            "--signer-workflow", "bacoco/ShipGuard/.github/workflows/release-evidence.yml",
                            "--signer-digest", head, "--source-ref", "refs/tags/" + tag,
                            "--source-digest", head, "--deny-self-hosted-runners"]
        expect(ValueError, lambda: release.verify(out, tag, "0" * 40))
        expect(ValueError, lambda: release.verify(out, "v0.0.0", head))
        for field in ("plugin", "analyzers", "rule"):
            changed = json.loads(json.dumps(manifest))
            changed["components"][field]["sha256"] = "0" * 64
            write(out / release.MANIFEST, changed)
            expect(ValueError, lambda: release.verify(out, tag, head))
        write(out / release.MANIFEST, manifest)
        bundle.write_bytes(blob + b"alteration")
        expect(ValueError, lambda: release.verify(out, tag, head))
        bundle.write_bytes(blob)
        gh.side_effect = subprocess.CalledProcessError(1, "gh")
        expect(subprocess.CalledProcessError, lambda: release.verify(out, tag, head))
    print(release.MESSAGES["verification_pass"])

    failed = work / "failed"
    build(failed, "stale source commit", "0" * 40)
    build(failed, "plugin tag mismatch", version="v0.0.0")
    write(inputs, {"rule": {**identity, "sha256": "0" * 64}, "analyzers": declared})
    build(failed, "stale rule digest", commit(source))
    write(inputs, {"rule": identity, "analyzers": {"version": package["version"]}})
    build(failed, "missing analyzer rule binding", commit(source))
    write(inputs, {"rule": identity, "analyzers": {**declared, "rule": {}}})
    build(failed, "incompatible analyzer rule", commit(source))
    write(inputs, {"rule": identity, "analyzers": declared})
    write(analyzer / "index.mjs", "export const available = false\n")
    build(failed, "stale analyzer sources", commit(source))
    write(analyzer / "index.mjs", "export const available = true\n")
    write(gate, "process.exit(0)\n")
    build(failed, "dirty source checkout", release.git(source, "rev-parse", "HEAD").decode().strip())
    build(failed, "check-release-components.mjs", commit(source))
    write(analyzer / "package.json", {**package, "rule": {"sha256": "0" * 64}})
    build(failed, "incompatible analyzer rule", commit(source))
    write(analyzer / "package.json", {**package, "version": "1.0.0"})
    build(failed, "stale analyzer package", commit(source))
    (analyzer / "package.json").unlink()
    build(failed, "missing analyzer package.json", commit(source))
    write(pdd / "src/pdd/resources/rule.md", "out of date")
    build(failed, "dirty source checkout", release.git(source, "rev-parse", "HEAD").decode().strip())
    identity["commit"] = commit(pdd)
    write(inputs, {"rule": identity, "analyzers": declared})
    build(failed, "rule contract differs from source", commit(source))
    print(release.MESSAGES["refusals_pass"])


def expect(error, action):
    try:
        action()
    except error:
        return
    raise AssertionError(f"expected {error.__name__}")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as work:
        os.environ.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, HOME=work)
        test(Path(work))
