# One restorable version per refreshed project tool

Scope: `init --refresh-copies` in `plugins/shipguard/cli/shipguard.mjs` (`refreshProjectCopies`, `finishedBackup`, `releaseSupersededBackups`). Base: `main` `c754b638`.

## Problem

Each refresh that replaced a file created a folder `visual-tests/.copies-backup-*`, and nothing ever removed one. An attempt that failed and put every file back also left its folder. The number of folders had no limit.

## Decision

- An unchanged refresh creates nothing, as before.
- Each file keeps one restorable version: the one replaced by its last refresh. A file that did not change keeps the version it already has, possibly in an older folder.
- Older versions are released only after every new file and every new saved file has been read back and compared.
- A failed attempt removes only its own folder, and only after every project file has been compared with its previous content. If one cannot be put back, or if the result is not the expected one, every backup stays and the message names the folder.
- When a project file was missing before the refresh, the new record "previously absent" does not replace an older saved version.

A folder is released only when it is a real folder of that name, holds a `copies.json`, no link and no other file, and when each saved file still has its recorded hash. Any other folder is left as it is and named in the output: links, added files, files edited by hand, and refreshes in progress or interrupted, which hold `.new`. A refresh only considers folders that existed before its own, so two refreshes at the same time cannot release each other's backup.

Files to copy come from the closed list `COPY_GROUPS`, so a backup folder is never copied or saved in another backup.

## Alternatives rejected

| Alternative | Reason |
|---|---|
| Remove the whole previous folder | A file that did not change would lose its only saved version. |
| Move older versions into the newest folder | It copies backups into backups and adds steps that can fail. |
| Keep a number of folders or a duration | It keeps several versions of a file, or removes the only one. |
| Release before the refresh | A failure would leave nothing to restore. |

## Effects and limits

- The first successful refresh with this version also releases the finished folders left by older versions, for the files that it replaces. Nothing is released by an update of ShipGuard alone, by `--check-copies`, `run` or `review`.
- Several folders can remain when different files were refreshed at different times, but each file has at most one saved version among those written by this version. When older versions left several saved versions of a file, they stay until that file is refreshed again.
- Folders interrupted by a killed process are never removed, because they can hold the only copy of a file.
- The two `SKILL.md` files that describe the refresh remain correct but do not mention the release. The commit check refuses any change to them until their unrelated shell examples are repaired.

## Evidence

`copies-smoke-test.mjs` covers successive changes, an unchanged refresh, a restore, a missing file, a failure while preparing, replacing and restoring, a file changed during the refresh, links, foreign files, edited files and refreshes in progress. Seventeen deliberate faults in the change are all detected.

| Before (`main` `c754b638`) | After |
|---|---|
| ![before](../screenshots/copies-backup-before.png) | ![after](../screenshots/copies-backup-after.png) |
