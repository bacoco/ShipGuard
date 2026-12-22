import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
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


def test_members():
    def archive(*entries):
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode="w:gz") as tar:
            for entry in entries:
                tar.addfile(entry)
        return release.unpack(stream.getvalue())

    markets = [tarfile.TarInfo(name) for name in sorted(release.MARKETS)]
    assert archive(*markets).keys() == release.MARKETS
    expect(ValueError, lambda: archive(markets[0]))
    link = tarfile.TarInfo("analyzers/link")
    link.type, link.linkname = tarfile.SYMTYPE, markets[0].name
    unsafe = tarfile.TarInfo("analyzers/writable")
    unsafe.mode = 0o666
    for entry in (markets[0], link, unsafe, tarfile.TarInfo("analyzers/../other"),
                  tarfile.TarInfo("analyzers/a\\b"), tarfile.TarInfo("other")):
        expect(ValueError, lambda: archive(*markets, entry))


def test_dependencies(tree, inputs):
    def install(args, *, cwd, check):
        assert check
        if args[0] == "node":
            assert args[1] == cwd / "install-python.mjs"
            write(cwd / "python_modules/yaml/__init__.py", "loaded = True")
            return
        assert args[:2] == ["npm", "ci"]
        path = cwd / "node_modules/example/index.js"
        if linked:
            path.parent.mkdir(parents=True)
            path.symlink_to(cwd / "package.json")
        else:
            write(path, "export default 1")

    with patch("subprocess.run", side_effect=install):
        linked = False
        files = tree.copy()
        release.dependencies(files, inputs)
        assert files["analyzers/node_modules/example/index.js"] == (0o644, b"export default 1")
        assert "analyzers/python_modules/yaml/__init__.py" not in files
        python = {**tree, "analyzers/python-dependencies.json": (0o644, b"{}"),
                  "analyzers/install-python.mjs": (0o644, b"")}
        pinned = {**inputs, "analyzers": {**inputs["analyzers"],
                                          "source_sha256": release.fingerprint(python, "analyzers")}}
        release.dependencies(python, pinned)
        assert python["analyzers/python_modules/yaml/__init__.py"] == (0o644, b"loaded = True")
        partial = {key: value for key, value in python.items() if not key.endswith("install-python.mjs")}
        pinned["analyzers"]["source_sha256"] = release.fingerprint(partial, "analyzers")
        expect(ValueError, lambda: release.dependencies(partial, pinned))
        linked = True
        expect(ValueError, lambda: release.dependencies(tree.copy(), inputs))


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
    write(pdd / "src/pdd/resources/rule.json", {"version": identity["version"]})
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
    test_dependencies(tree, json.loads(inputs.read_bytes()))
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
const violation = /\/\/|#/.test(readFileSync(args.at(-1), 'utf8'))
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

    def prepare(revision, expected="", producer=identity["commit"]):
        run = subprocess.run([sys.executable, "-B", ROOT / "scripts/prepare_release_inputs.py",
                              source, revision, pdd, producer], text=True, capture_output=True)
        if expected:
            assert run.returncode == 1 and not run.stdout and expected in run.stderr, run
            return
        assert run.returncode == 0, run.stderr
        oid = release.git(source, "rev-parse", revision + ":" + release.ANALYZER_SOURCE).decode().strip()
        assert json.loads(run.stderr) == {"shipguard": revision, "analyzer_tree": oid, "pdd": producer}
        return json.loads(run.stdout)

    reference = inputs.read_bytes()
    assert prepare(head) == json.loads(reference)
    prepare("HEAD", "expected a full source commit")
    prepare(head, "expected a full source commit", identity["commit"][:8])
    assert inputs.read_bytes() == reference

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
        for damaged in (blob + b"alteration", blob[:-1]):
            bundle.write_bytes(damaged)
            expect(ValueError, lambda: release.verify(out, tag, head))
        bundle.unlink()
        expect(FileNotFoundError, lambda: release.verify(out, tag, head))
        bundle.write_bytes(blob)
    (work / "gh").symlink_to(shutil.which("false"))
    with patch.dict(os.environ, PATH=str(work)):
        expect(subprocess.CalledProcessError, lambda: release.verify(out, tag, head))
    print(release.MESSAGES["verification_pass"])

    failed = work / "failed"
    build(failed, "expected a stable tag", version=tag + "-rc.1")
    original = gate.read_bytes()
    release.git(source, "update-index", "--assume-unchanged", gate.relative_to(source))
    gate.write_bytes(original + b"\n")
    build(failed, "changed source " + str(gate.relative_to(source)))
    gate.write_bytes(original)
    release.git(source, "update-index", "--no-assume-unchanged", gate.relative_to(source))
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
    changed = commit(source)
    build(failed, "stale analyzer sources", changed)
    assert prepare(changed)["analyzers"]["source_sha256"] != declared["source_sha256"]
    write(analyzer / "index.mjs", "export const available = true\n")
    write(gate, "process.exit(0)\n")
    build(failed, "dirty source checkout", release.git(source, "rev-parse", "HEAD").decode().strip())
    build(failed, "check-release-components.mjs", commit(source))
    write(analyzer / "package.json", {**package, "rule": {"sha256": "0" * 64}})
    conflict = commit(source)
    build(failed, "incompatible analyzer rule", conflict)
    prepare(conflict, "incompatible analyzer rule")
    write(analyzer / "package.json", {**package, "version": "1.0.0"})
    mismatch = commit(source)
    build(failed, "stale analyzer package", mismatch)
    prepare(mismatch, "stale analyzer package")
    (analyzer / "package.json").unlink()
    build(failed, "missing analyzer package.json", commit(source))
    write(pdd / "src/pdd/resources/rule.md", "out of date")
    assert prepare(head) == json.loads(reference)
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
        test_members()
        test(Path(work))
