import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

from release_evidence import ANALYZER_SOURCE, ANALYZERS, MESSAGES, VERSION, fingerprint, git, require, sha


def read_tree(root, commit, prefix, *names):
    require(re.fullmatch("[0-9a-f]{40}", commit), MESSAGES["expected_a_full_source_commit"])
    require(git(root, "--no-replace-objects", "cat-file", "-t", commit) == b"commit\n",
            MESSAGES["stale_source_commit"])
    paths = [prefix + "/" + name for name in names] or [prefix]
    tree = git(root, "--no-replace-objects", "ls-tree", "-rz", commit, "--", *paths)
    files = {}
    for record in tree.split(b"\0")[:-1]:
        info, path = record.decode().split("\t", 1)
        mode, kind, oid = info.split()
        require(kind == "blob" and mode in ("100644", "100755") and path.startswith(prefix + "/"),
                MESSAGES["unsupported_source"].format(path=path))
        files[path[len(prefix) + 1:]] = git(root, "--no-replace-objects", "cat-file", "blob", oid)
    return files


def prepare(shipguard, shipguard_commit, pdd, pdd_commit):
    resources = read_tree(pdd, pdd_commit, "src/pdd/resources", "rule.md", "rule.json")
    rule = resources["rule.md"]
    version = json.loads(resources["rule.json"])["version"]
    require(rule.decode().strip(), MESSAGES["empty_rule"])
    require(re.fullmatch(VERSION, version), MESSAGES["invalid_analyzer_rule_contract"])
    binding = {"version": version, "sha256": sha(rule)}
    sources = read_tree(shipguard, shipguard_commit, ANALYZER_SOURCE)
    package = json.loads(sources["package.json"])
    lock = json.loads(sources["package-lock.json"])
    root = lock["packages"][""]
    require(package["name"] == lock["name"] == root["name"] == "pdd-analyzers"
            and re.fullmatch(VERSION, package["version"])
            and package["version"] == lock["version"] == root["version"],
            MESSAGES["invalid_or_stale_analyzer_package"])
    require(package.get("rule", binding) == binding, MESSAGES["incompatible_analyzer_rule"])
    files = {f"{ANALYZERS}/{name}": (None, data) for name, data in sources.items()}
    require(not any("/node_modules/" in path for path in files), MESSAGES["unexpected_vendored_dependencies"])
    tree = git(shipguard, "--no-replace-objects", "rev-parse", f"{shipguard_commit}:{ANALYZER_SOURCE}")
    print(json.dumps({"shipguard": shipguard_commit, "analyzer_tree": tree.decode().strip(),
                      "pdd": pdd_commit}), file=sys.stderr)
    return {"rule": {**binding, "commit": pdd_commit},
            "analyzers": {"version": package["version"], "source_sha256": fingerprint(files, ANALYZERS),
                          "rule": binding}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("shipguard", type=Path)
    parser.add_argument("shipguard_commit")
    parser.add_argument("pdd", type=Path)
    parser.add_argument("pdd_commit")
    try:
        print(json.dumps(prepare(**vars(parser.parse_args())), indent=2))
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(MESSAGES["release_evidence_failed"].format(error=error))
