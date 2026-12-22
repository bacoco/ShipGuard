import argparse
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

MESSAGES = json.loads((Path(__file__).resolve().parents[1] / "release/messages.json").read_bytes())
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
    require(re.fullmatch("[0-9a-f]{40}", commit)
            and git(root, "rev-parse", "HEAD").decode().strip() == commit, MESSAGES["stale_source_commit"])
    require(not git(root, "status", "--porcelain", "--untracked-files=all"), MESSAGES["dirty_source_checkout"])


def fingerprint(files, root):
    rows = []
    for path, (_, data) in files.items():
        if path.startswith(root + "/"):
            name = ("./" + path[len(root) + 1:]).encode()
            rows.append((name, sha(data).encode() + b"  " + name + b"\n"))
    require(rows, MESSAGES["missing"].format(root=root))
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
                    MESSAGES["invalid_archive_member"].format(path=path))
            files[path] = (entry.mode, archive.extractfile(entry).read())
    require(MARKETS <= files.keys(), MESSAGES["missing_marketplace"])
    return files


def describe(files, tag, commit, rule_commit, blob):
    for engine in ("claude", "codex"):
        plugin = json.loads(files[f"{PLUGIN}/.{engine}-plugin/plugin.json"][1])
        require(plugin["name"] == "shipguard" and "v" + plugin["version"] == tag, MESSAGES["plugin_tag_mismatch"])
    rule = files[RULE][1]
    require(rule.decode("utf-8").strip(), MESSAGES["empty_rule"])
    require(f"{ANALYZERS}/package.json" in files, MESSAGES["missing_analyzer_package"])
    metadata = json.loads(files[f"{ANALYZERS}/package.json"][1])
    lock = json.loads(files[f"{ANALYZERS}/package-lock.json"][1])
    require(metadata["name"] == lock["name"] == "pdd-analyzers"
            and re.fullmatch(VERSION, metadata["version"])
            and metadata["version"] == lock["version"] == lock["packages"][""]["version"],
            MESSAGES["invalid_or_stale_analyzer_package"])
    rule_info = metadata["rule"]
    require(rule_info["sha256"] == sha(rule) and re.fullmatch(VERSION, rule_info["version"]),
            MESSAGES["invalid_analyzer_rule_contract"])
    require(re.fullmatch("[0-9a-f]{40}", rule_commit), MESSAGES["invalid_rule_source"])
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


def dependencies(files, inputs):
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        for name in ("package.json", "package-lock.json"):
            path = f"{ANALYZERS}/{name}"
            require(path in files, MESSAGES["missing_analyzer"].format(name=name))
            (root / name).write_bytes(files[path][1])
        metadata = json.loads((root / "package.json").read_bytes())
        declared = inputs.get("analyzers", {})
        require("rule" in declared, MESSAGES["missing_binding"])
        binding = declared["rule"]
        require(binding == {k: inputs["rule"][k] for k in ("version", "sha256")}
                and metadata.get("rule", binding) == binding, MESSAGES["incompatible_analyzer_rule"])
        require(metadata["version"] == declared["version"], MESSAGES["invalid_or_stale_analyzer_package"])
        require(fingerprint(files, ANALYZERS) == declared["source_sha256"], MESSAGES["stale_analyzer_sources"])
        metadata["rule"] = binding
        files[f"{ANALYZERS}/package.json"] = (0o644, (json.dumps(metadata, indent=2) + "\n").encode())
        subprocess.run(["npm", "ci", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts",
                        "--no-bin-links", "--cache", root / "cache"], cwd=root, check=True)
        if f"{ANALYZERS}/python-dependencies.json" in files:
            for name in ("install-python.mjs", "python-dependencies.json"):
                path = f"{ANALYZERS}/{name}"
                require(path in files, MESSAGES["missing_analyzer"].format(name=name))
                (root / name).write_bytes(files[path][1])
            subprocess.run(["node", root / "install-python.mjs"], cwd=root, check=True)
        for folder in ("node_modules", "python_modules"):
            for file in (root / folder).rglob("*"):
                require(not file.is_symlink(), MESSAGES["linked_dependency"])
                if file.is_file() and file.name != ".package-lock.json":
                    files[f"{ANALYZERS}/{file.relative_to(root)}"] = (0o644, file.read_bytes())


def build(root, pdd, output, tag, commit):
    clean(root, commit)
    inputs = json.loads(git(root, "show", "HEAD:release/inputs.json"))
    rule_commit = inputs["rule"]["commit"]
    clean(pdd, rule_commit)
    rule = git(pdd, "show", "HEAD:src/pdd/resources/rule.md")
    contract = json.loads(subprocess.check_output(
        [sys.executable, "-B", "-E", "-S", "-m", "pdd.cli", "rule", "--json"], cwd=pdd / "src"))
    require(contract == {"schema": "pdd.rule.v1", "text": rule.decode(), "bytes": len(rule),
                         "sha256": sha(rule), "version": inputs["rule"]["version"]},
            MESSAGES["rule_contract_differs_from_source"])
    require(sha(rule) == inputs["rule"]["sha256"], MESSAGES["stale_rule_digest"])
    files = {RULE: (0o644, rule)}
    tree = git(root, "ls-tree", "-rz", commit, "--", PLUGIN, *sorted(MARKETS))
    for record in tree.split(b"\0")[:-1]:
        info, path = record.decode().split("\t", 1)
        mode, kind, oid = info.split()
        require(kind == "blob" and mode in ("100644", "100755"), MESSAGES["unsupported_source"].format(path=path))
        data = (root / path).read_bytes()
        require(hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest() == oid, MESSAGES["changed_source"].format(path=path))
        if path.startswith(ANALYZER_SOURCE + "/"):
            path = ANALYZERS + path[len(ANALYZER_SOURCE):]
        files[path] = (int(mode[-3:], 8), data)
    require(not any("/node_modules/" in path for path in files), MESSAGES["unexpected_vendored_dependencies"])
    dependencies(files, inputs)
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for path, (mode, data) in sorted(files.items()):
            entry = tarfile.TarInfo(path)
            entry.mode, entry.size = mode, len(data)
            archive.addfile(entry, io.BytesIO(data))
    blob = gzip.compress(stream.getvalue(), mtime=0)
    packaged = unpack(blob)
    require(packaged == files, MESSAGES["archive_differs_from_source"])
    manifest = describe(packaged, tag, commit, rule_commit, blob)
    with tempfile.TemporaryDirectory() as work:
        for path, (mode, data) in packaged.items():
            dest = Path(work) / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            dest.chmod(mode)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("NODE_", "SHIPGUARD_"))}
        env["NODE_OPTIONS"] = "--no-global-search-paths"
        subprocess.run(["node", root / "scripts/check-release-components.mjs",
                        sha(rule)], cwd=work, env=env, check=True)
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
                        "--deny-self-hosted-runners"], check=True, stdout=sys.stderr, stdin=subprocess.DEVNULL)
    return check_bundle(json.loads(data), (output / BUNDLE).read_bytes(), tag, commit)


def check_bundle(manifest, blob, tag, commit):
    require(manifest["repository"] == REPO and manifest["commit"] == commit and manifest["tag"] == tag,
            MESSAGES["unexpected_release_source"])
    require(manifest["bundle"] == {"name": BUNDLE, "size": len(blob), "sha256": sha(blob)},
            MESSAGES["bundle_digest_or_size_mismatch"])
    expected = describe(unpack(blob), tag, commit, manifest["components"]["rule"]["commit"], blob)
    require(manifest == expected, MESSAGES["manifest_does_not_match_the_release"])
    return manifest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["build", "verify"])
    parser.add_argument("tag")
    parser.add_argument("commit")
    parser.add_argument("directory", type=Path)
    parser.add_argument("--pdd", type=Path)
    args = parser.parse_args()
    require(re.fullmatch("v" + VERSION, args.tag), MESSAGES["expected_a_stable_tag"])
    require(re.fullmatch("[0-9a-f]{40}", args.commit), MESSAGES["expected_a_full_source_commit"])
    if args.action == "build":
        require(args.pdd, MESSAGES["build_requires_pdd"])
        build(Path(__file__).resolve().parents[1], args.pdd.resolve(), args.directory, args.tag, args.commit)
        print(MESSAGES["staged"])
    else:
        print(json.dumps(verify(args.directory, args.tag, args.commit)))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError, tarfile.TarError) as error:
        sys.exit(MESSAGES["release_evidence_failed"].format(error=error))
