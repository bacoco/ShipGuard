# Older tool versions come from GitHub

Scope: `init --refresh-copies` in `plugins/shipguard/cli/shipguard.mjs`, the list `published-copies.json`, the manifest refresh of `sg-visual-discover`, and the rule "Recovery comes from GitHub" in `AGENTS.md`. Base: `main` `c754b638`.

## Problem

Each refresh that replaced a file created a folder `visual-tests/.copies-backup-*`, and nothing ever removed one. The owner then set a general rule: for code and versioned deliverables, every trace and every previous version come from GitHub, and no persistent local backup is kept. This replaces a first version of this change, which kept one local version per file.

## Decision

- A tool copy is replaced only when its present bytes are on GitHub. The command prints how to get each replaced version back from its full commit SHA.
- "On GitHub" means one of these, checked without network access:
  1. an older ShipGuard version, found by its Git blob name in `published-copies.json`, which maps each published version to a full commit SHA of `bacoco/ShipGuard`;
  2. a commit of the project, or of a ShipGuard checkout, that holds exactly these bytes at this path and is reachable from a remote-tracking branch of a GitHub remote. Every fetch and push address of this remote must name GitHub as its host; a push address that is only a word, such as `no_push`, is ignored. Local replacements (`git replace`) and grafts are ignored, both in the check and in the printed command, because GitHub does not have them. Commits made by a merge count. A copy whose line ends were all converted to CRLF counts as its LF version, and the message says that the recovered version has LF line ends.
- Any other copy is a local change that cannot be rebuilt. It stays in place, together with the other files of the same tool so that versions are not mixed. The other tool is still refreshed. The exit code is 3, and the message says to commit and push, then run the command again.
- The recovery command of each file is printed before the first replacement, so it is known even after a forced stop.
- The refresh prepares the new files in a new folder `visual-tests/.copies-refresh-<process id>-<random>` and releases it after a success or a restore. Each file is replaced by one rename, so it is always whole.
- After an error, the replaced files are put back and compared. A file that someone changed meanwhile is left as it is. If a file cannot be put back, the message gives its SHA.
- After a forced stop, some files can be new and others old, all of them published. The next refresh completes the set and releases the preparation folder of a process that no longer exists, or one that is more than an hour old, because a process number can be reused. It removes a tool file only when its bytes can be rebuilt: the beginning of the current source file, or a version found on GitHub as above. Any other file, links and what they point to stay, and a warning names the folder.
- `sg-visual-discover` no longer writes `<page>.yaml.bak`. It refreshes a manifest only when its present content is pushed to GitHub, and reports the SHA.

## Alternatives rejected

| Alternative | Reason |
|---|---|
| Keep one local version per file | The owner excludes persistent local backups. |
| Replace a copy that is not on GitHub, after a warning | The change would be lost. |
| Commit or push the copy automatically | Publishing is the decision of the project, and the file could hold private data. |
| Ask GitHub during the refresh | It needs network access and, for a private project, an account. |
| Remove older `.copies-backup-*` folders | They can hold the only copy of a local change. Their owner decides. |

## Effects and limits

- A customized copy that was replaced before, with a backup, is now kept until it is pushed.
- Older `.copies-backup-*` folders are neither used nor removed.
- The check trusts the remote-tracking branches of the last fetch or push. A branch deleted or rewritten on GitHub since then is not noticed. If the address of a remote was changed to GitHub without a new push, its older branches wrongly count; the commit itself stays in the local repository.
- A host counts when `github` is a whole part of its name, such as `github.com`, `github.example.org` or an SSH alias `github-work`. Any other name is refused.
- An edit saved in the instant between the last comparison and the replacement of a file, a few microseconds, is lost.
- When two refreshes run at once and one fails, the other can report a success although some files are old again. Nothing is lost, and the next review reports the difference.
- Run `node scripts/published-copies.mjs` when a release changes a copied tool. It refuses an incomplete (shallow) history. A version missing from the list is kept in place instead of being replaced; nothing is lost.
- Only file contents are recovered, not local file modes. A replaced file keeps its present mode.

## Evidence

`copies-smoke-test.mjs` runs the printed command and compares its output with the replaced bytes. It also covers a commit that was not pushed, an edit after the push, fifteen remote addresses, a separate push address, nested remote names, a merge, line ends, an older ShipGuard copy, errors at each step, edits during the refresh, a forced stop, links and foreign files. Thirty-one deliberate faults that change the behavior are all detected. An independent review of the first version found that a linked preparation folder could remove files elsewhere, that some other hosts passed for GitHub, and that versions made by a merge were refused; these cases are now in the test. Its second pass found that a user name with a password (`https://github-ci:key@example.org`) passed for a host; this is corrected too.

A second review, by an independent Codex on `312c6d5`, found three more ways to lose a local change: a commit replaced locally with `git replace` passed for the published one, the cleaning of an interrupted refresh removed a file named like a tool whatever it held, and the manifest rule of `sg-visual-discover` compared a filtered content. All three are corrected, and each of seven parts removed from the correction in a throwaway copy makes the test fail; the manifest rule is an instruction and has no automatic test.

| Before (`main` `c754b638`) | After |
|---|---|
| ![before](../screenshots/copies-backup-before.png) | ![after](../screenshots/copies-backup-after.png) |
