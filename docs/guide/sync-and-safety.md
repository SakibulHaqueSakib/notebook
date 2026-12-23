# Sync and safety

Notebook is local first. Every screen works offline; sync copies changes between your desk folder and one remote folder.

## How sync works

Connect one of two storage types in **Settings**:

- **Synced folder**: Any local folder synced by another tool (a OneDrive mount, Dropbox, Nextcloud, Syncthing, or a network drive).
- **OneDrive**: Direct sync through Microsoft Graph (shown only if your build includes a OneDrive app ID; see [Connect OneDrive](../onedrive-setup.md)). AI agents can trigger sync for a synced folder; OneDrive sync runs in the app.

Sync runs at app start, ~1.5 seconds after local changes, every 10 minutes, and on **Sync now**. It does not run at quit; the next start sends what is left.

Files are compared by SHA-256 byte hash against `base` (the last agreed state):

1. Both sides match → nothing to do.
2. Only one side changed → that side wins.
3. One side changed and the other deleted the file → the existing file wins.
4. Both sides changed differently → both are kept as a conflict. (For `Highlights/*.json`, the newer Zotero import wins and the older copy goes to local history.)

**Safety checks on every run**:

- **Right desk**: Remote `desk.json` must be readable and carry your desk ID (catches unmounted, empty, or wrong folders).
- **First connection**: Starts from an empty base, previews counts (send, get, differ), and never removes anything.
- **No silent deletions**: Listing errors stop the run. Apparent remote deletions are re-checked by name before touching your local copy. Removed files go to local history and remote `.notebook-trash/`.
- **Many removals**: If a run would remove more than `max(5, min(20, 10% of files))`, sync pauses and asks you to approve that exact list.
- **Timestamp lies**: Automatic runs use size and modification time as hints; **Sync now** and a once-a-day scan hash every remote file's bytes.
- **Never synced**: `.git`, `node_modules`, `__pycache__`, `.trash`, `.notebook-trash`, `.notebook-tmp-*`, and `*.tmp`.

## What a conflict is

![Sync conflicts screen](img/conflict.png)

A conflict happens when the same note changes on two computers before they sync. Nothing is deleted: the remote version keeps the original name, and your local version is saved beside it as `name (conflict DEVICE YYYY-MM-DD HHMM <hash>).md` and synced too.

Open **Review conflict** in the banner (or **Settings → Sync conflicts**) to compare lines and pick **Keep both** (assigns a new note ID so both notes appear), **Keep the synced one**, or **Keep the one from \<device\>**. Any dropped version goes to local history.

If a note changes on disk while you type, your words stay in the editor beside the other version with **Keep both**, **Keep mine**, or **Use the other** (asks twice).

## What can and cannot be guaranteed

**Protected**:

- **Interrupted saves and crashes**: Local writes stage to a temp file, `fsync` to disk, check the expected hash, and copy the old version to local history first. Sync creates a copy before replacing anything, writes `base` last, and derives trash/conflict names from content hashes so resuming after a kill converges cleanly (tested with real process kills).
- **Slow storage**: Remote sync runs outside the local save lock, so slow storage does not block typing.

**Cannot be guaranteed**:

- **External editors**: Outside programs do not hold Notebook's lock. An edit made in the tiny gap between checking a file and replacing it can be missed.
- **Mounts without hard links**: Folder sync prefers hard links so two computers cannot overwrite each other. On mounts without hard links, it falls back to a checked rename; if two computers upload the exact same file at the exact same instant, one remote version can be overwritten (both computers still keep their own copy in local history).
- **Hardware, OS, or mount faults**: Sudden power loss, disk corruption, a mount returning bad bytes or falsely reporting a write succeeded, or changes created and deleted completely between scans.
- **Same-computer symlink tampering**: Paths refuse symlinks and `..` right before use, but another program on this computer with write access to your desk folder could swap a directory in between.
- **Untested environments**: Tested on Linux with local folders and simulated delays, and on Windows 11 with local folders and a network share; real slow network mounts, OneDrive's own Windows folder, and macOS have not yet been tested end-to-end. Renaming a note so that only capital letters change (for example by hand in the folder) stops sync with "Names differ only by case".

## Where files live, backup, and leaving

- **Your desk folder** (synced): `desk.json`, `Thoughts/*.md`, `Meetings/*.md`, `Work/*.md`, `Papers/*.md`, `AI log/*.md`, `Tasks.md`, `Highlights/*.json`, `Highlights/pictures/*`.
- **App state folder** (this computer only):
  - Linux: `~/.local/state/notebook/` (or `$XDG_STATE_HOME/notebook`)
  - macOS: `~/Library/Application Support/Notebook/`
  - Windows: `%LOCALAPPDATA%\Notebook\`
  - Contains `settings.json`, encrypted OneDrive tokens (if signed in), and `desks/<deskId>/` (`history/`, `history.jsonl`, `base.json`, `import.json`, `activity.jsonl`, `lock`).
- **Back up**: Sync is not a backup. Copy your desk folder regularly to an external drive or backup tool, and back up your Zotero folder separately.
- **Leave anytime**: Your notes are plain UTF-8 Markdown with YAML properties and `- [ ]` tasks; highlights are JSON and standard images. Open the folder in any editor—no export needed. Uninstall the app and delete the state folder above if you want a clean slate.
