import argparse
import gzip
import hashlib
import io
import json
import re
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

REPO = "bacoco/ShipGuard"
WORKFLOW = f"{REPO}/.github/workflows/release-evidence.yml"
MANIFEST = "shipguard-manifest.json"
BUNDLE = "shipguard-bundle.tar.gz"
PLUGIN = "plugins/shipguard"
RULE = "rule/rule.md"
ANALYZER_SOURCE = PLUGIN + "/analyzers/pdd-analyzers"
ANALYZERS = "analyzers"
MARKETS = {".agents/plugins/marketplace.json", ".claude-plugin/marketplace.json"}
VERSION = r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def git(root, *args):
    return subprocess.check_output(["git", "-C", root, *args])


def clean(root, commit):
    require(re.fullmatch("[0-9a-f]{40}", commit) and git(root, "rev-parse", "HEAD").decode().strip() == commit, "stale source commit")
    require(not git(root, "status", "--porcelain", "--untracked-files=all"), "dirty source checkout")


def fingerprint(files, root):
    rows = []
    for path, (_, data) in files.items():
        if path.startswith(root + "/"):
            name = ("./" + path[len(root) + 1:]).encode()
            rows.append((name, sha(data).encode() + b"  " + name + b"\n"))
    require(rows, f"missing {root} files")
    return sha(b"".join(row for _, row in sorted(rows)))


def unpack(blob):
    files = {}
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
        for entry in archive:
            path = entry.name
            require(entry.isreg() and entry.mode in (0o644, 0o755)
                    and path not in files and not re.search(r"[\\\x00-\x1f]", path)
                    and all(part not in ("", ".", "..") for part in path.split("/"))
                    and (path in MARKETS | {RULE} or path.startswith((PLUGIN + "/", ANALYZERS + "/"))),
                    f"invalid archive member {path!r}")
            files[path] = (entry.mode, archive.extractfile(entry).read())
    require(MARKETS <= files.keys(), "missing marketplace")
    return files


def describe(files, tag, commit, rule_commit, blob):
    for engine in ("claude", "codex"):
        plugin = json.loads(files[f"{PLUGIN}/.{engine}-plugin/plugin.json"][1])
        require(plugin["name"] == "shipguard" and "v" + plugin["version"] == tag, "plugin tag mismatch")
    rule = files[RULE][1]
    require(rule.decode("utf-8").strip(), "empty rule")
    require(f"{ANALYZERS}/package.json" in files, "missing analyzer package")
    metadata = json.loads(files[f"{ANALYZERS}/package.json"][1])
    lock = json.loads(files[f"{ANALYZERS}/package-lock.json"][1])
    require(metadata["name"] == lock["name"] == "pdd-analyzers"
            and re.fullmatch(VERSION, metadata["version"])
            and metadata["version"] == lock["version"] == lock["packages"][""]["version"],
            "invalid or stale analyzer package")
    rule_info = metadata["rule"]
    require(rule_info["sha256"] == sha(rule) and re.fullmatch(VERSION, rule_info["version"]),
            "invalid analyzer rule contract")
    require(re.fullmatch("[0-9a-f]{40}", rule_commit), "invalid rule source")
    return {
        "schema": 1, "repository": REPO, "tag": tag, "commit": commit,
        "bundle": {"name": BUNDLE, "size": len(blob), "sha256": sha(blob)},
        "components": {
            "plugin": {"path": PLUGIN, "version": tag[1:], "sha256": fingerprint(files, PLUGIN)},
            "rule": {"path": RULE, "version": rule_info["version"], "sha256": sha(rule),
                     "commit": rule_commit},
            "analyzers": {"path": ANALYZERS, "version": metadata["version"],
                          "sha256": fingerprint(files, ANALYZERS)},
        },
    }


def dependencies(files, rule):
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        for name in ("package.json", "package-lock.json"):
            path = f"{ANALYZERS}/{name}"
            require(path in files, f"missing analyzer {name}")
            (root / name).write_bytes(files[path][1])
        metadata = json.loads((root / "package.json").read_bytes())
        binding = {"version": rule["version"], "sha256": rule["sha256"]}
        require(metadata.get("rule", binding) == binding, "incompatible analyzer rule")
        metadata["rule"] = binding
        files[f"{ANALYZERS}/package.json"] = (0o644, (json.dumps(metadata, indent=2) + "\n").encode())
        subprocess.run(["npm", "ci", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts",
                        "--no-bin-links", "--cache", root / "cache"], cwd=root, check=True)
        for file in (root / "node_modules").rglob("*"):
            require(not file.is_symlink(), "linked dependency")
            if file.is_file() and file.name != ".package-lock.json":
                files[f"{ANALYZERS}/{file.relative_to(root)}"] = (0o644, file.read_bytes())


def build(root, pdd, output, tag, commit):
    clean(root, commit)
    inputs = json.loads(git(root, "show", "HEAD:release/inputs.json"))
    rule_commit = inputs["rule"]["commit"]
    clean(pdd, rule_commit)
    rule = git(pdd, "show", "HEAD:src/pdd/resources/rule.md")
    contract = json.loads(subprocess.check_output(
        [sys.executable, "-B", "-m", "pdd.cli", "rule", "--json"], cwd=pdd / "src"))
    require(contract == {"schema": "pdd.rule.v1", "text": rule.decode(), "bytes": len(rule),
                         "sha256": sha(rule), "version": inputs["rule"]["version"]},
            "rule contract differs from source")
    require(sha(rule) == inputs["rule"]["sha256"], "stale rule digest")
    files = {RULE: (0o644, rule)}
    tree = git(root, "ls-tree", "-rz", commit, "--", PLUGIN, *sorted(MARKETS))
    for record in tree.split(b"\0")[:-1]:
        info, path = record.decode().split("\t", 1)
        mode, kind, oid = info.split()
        require(kind == "blob" and mode in ("100644", "100755"), f"unsupported source {path}")
        data = (root / path).read_bytes()
        require(hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest() == oid, f"changed source {path}")
        if path.startswith(ANALYZER_SOURCE + "/"):
            path = ANALYZERS + path[len(ANALYZER_SOURCE):]
        files[path] = (int(mode[-3:], 8), data)
    require(not any("/node_modules/" in path for path in files), "unexpected vendored dependencies")
    dependencies(files, inputs["rule"])
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for path, (mode, data) in sorted(files.items()):
            entry = tarfile.TarInfo(path)
            entry.mode, entry.size = mode, len(data)
            archive.addfile(entry, io.BytesIO(data))
    blob = gzip.compress(stream.getvalue(), mtime=0)
    packaged = unpack(blob)
    require(packaged == files, "archive differs from source")
    manifest = describe(packaged, tag, commit, rule_commit, blob)
    with tempfile.TemporaryDirectory() as work:
        for path, (mode, data) in packaged.items():
            dest = Path(work) / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            dest.chmod(mode)
        subprocess.run(["node", root / "scripts/check-release-components.mjs", sha(rule)], cwd=work, check=True)
    clean(root, commit)
    clean(pdd, rule_commit)
    output.mkdir()
    (output / BUNDLE).write_bytes(blob)
    (output / MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def verify(output, tag, commit):
    data = (output / MANIFEST).read_bytes()
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / MANIFEST
        path.write_bytes(data)
        subprocess.run(["gh", "attestation", "verify", path, "--hostname", "github.com",
                        "--repo", REPO, "--signer-workflow", WORKFLOW, "--signer-digest", commit,
                        "--source-ref", "refs/tags/" + tag, "--source-digest", commit,
                        "--deny-self-hosted-runners"], check=True, stdout=sys.stderr)
    manifest = json.loads(data)
    require(manifest["repository"] == REPO and manifest["commit"] == commit and manifest["tag"] == tag,
            "unexpected release source")
    blob = (output / BUNDLE).read_bytes()
    require(manifest["bundle"] == {"name": BUNDLE, "size": len(blob), "sha256": sha(blob)},
            "bundle digest or size mismatch")
    expected = describe(unpack(blob), tag, commit, manifest["components"]["rule"]["commit"], blob)
    require(manifest == expected, "manifest does not match the release")
    return manifest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["build", "verify"])
    parser.add_argument("tag")
    parser.add_argument("commit")
    parser.add_argument("directory", type=Path)
    parser.add_argument("--pdd", type=Path)
    args = parser.parse_args()
    require(re.fullmatch("v" + VERSION, args.tag), "expected a stable tag")
    require(re.fullmatch("[0-9a-f]{40}", args.commit), "expected a full source commit")
    if args.action == "build":
        require(args.pdd, "build requires --pdd")
        build(Path(__file__).resolve().parents[1], args.pdd.resolve(), args.directory, args.tag, args.commit)
        print("Staged local artifacts. Provenance has not been verified.")
    else:
        print(json.dumps(verify(args.directory, args.tag, args.commit)))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError, tarfile.TarError) as error:
        sys.exit(f"release evidence failed: {error}")
