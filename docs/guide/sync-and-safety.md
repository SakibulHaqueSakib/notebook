# Sync, copies, and safety

Notebook works offline first. Every screen works without a network; sync copies changes between your desk folder and one remote folder.

## Sync an Android phone

Use **one phone** and run Notebook on a computer now and then. With OneDrive, sign in to the same account in the OneDrive app on the phone and on your computer. You can use any app that appears in Android’s file window and lets Notebook read and write the files again.

1. On your computer, go to **Settings → Sync**. Connect storage if needed. Click **Set up a phone**. If your synced folder is called `Lab`, look beside it for `Lab phone`. Your synced folder has to lie inside another folder of your cloud, or there is no room beside it. Wait until OneDrive has uploaded all three files.
2. On the phone, tap **Open your synced desk**. If you brought in a copy of the same desk earlier, open **Settings → Sync**. Tap **Choose the files**. Open the menu in Android’s file window, tap **OneDrive**, and go to `Lab phone`.
3. Hold one file and tap the other two, then tap **Select**. You can choose one at a time. Notebook ticks each file it recognises. If a tick is missing, choose just that file. Check the size, then tap **Open desk** or **Connect**. Leave Notebook open for the first transfer. If interrupted, return to the same screen and continue.

Keep the files in place. **Notebook 1 notes.zip** and **Notebook 2 pictures.zip** come from the computers. The second holds pictures and other large files. **Notebook 3 from phone.zip** takes your changes back. Let Notebook update them; your other computers find them by themselves. They are a second copy of your desk in your cloud, and a picture you remove stays in the second file until that is next written. If one is deleted, moved or replaced by a new file, the phone loses it: **Settings → Sync** on the phone then names it, and you choose only that one again.

**Automatic** sync runs when you open or leave Notebook and shortly after you make a change. The storage app passes the files along. For a quick check, tap **Sync now** on the phone, wait for OneDrive, click **Sync now** on the computer, then sync the phone again. A computer looks every 10 minutes by itself. If changes are slow, compare **Last from your computers** on the phone and **Last from the phone** on the computer. A file from another desk is refused.

If you changed a note on the phone and on a computer, the computer’s words keep the name and the phone’s are saved beside it as a conflict. If you removed many notes on the phone, the computer asks first. One phone at a time: a second one can take over, and the first then says so and stops.

While changes wait for a computer, **Settings → Sync** on the phone says how many, and since when. If a computer cannot read the phone’s file for 10 minutes, it says so in the sidebar and under **Settings → Sync**: your changes are still on the phone. Sync on the phone again.

To stop, go to **Settings → Sync → Stop syncing with the phone** on the computer and confirm. The phone keeps its desk. **Disconnect** on the phone releases access to the files.

## The PDFs of your drafts

The computer that has a draft's LaTeX folder copies its PDF into your desk, after **Make PDF**, at the start of a sync and before **Save a copy**, so that your other devices can read it. The LaTeX files stay in your folder. Each draft has one such PDF, the newest, up to 50 MB; a computer with an older copy of the folder does not put an old PDF back, but one you make there with **Make PDF** counts as the newest. These copies can be made again, so the one they replace is not kept in **Older versions** and you are not asked to approve its removal. Deleting a draft takes its copy along; a copy that a late sync leaves behind goes with a sync after that.

## Storage settings

![Sync settings](img/storage-settings.png)

Open **Settings → Sync** to choose how and when your desk syncs:

- **When to sync** (per device):
  - **Automatic**: on computers, syncs at app start, shortly after local changes, every 10 minutes, and on **Sync now**. On an Android phone, syncs when you open or return to the app, shortly after local changes, and when you leave it — never on a background timer. Going offline on a phone stays quiet and tries again when the network is back.
  - **Only when I press Sync**: waits until you click **Sync** in the sidebar (which counts local changes waiting to go up) or **Sync now** in Settings. AI agents cannot trigger a manual sync.
- **Storage options**:
  - **Synced folder** (computers): any local folder synced by another tool (a OneDrive mount, Dropbox, Nextcloud, Syncthing, or a network drive). AI agents can call `sync_now` for a synced folder.
  - **Google Drive** (computers): shown only when built with a Google client ID (see [Connect Google Drive](../googledrive-setup.md)). Uses the `drive.file` scope and tracks files by Drive ID. Choose an existing Notebook folder or create a new one, then review the preview.
  - **OneDrive** (computers and Android phones): shown only when built with a Microsoft app ID (see [Connect OneDrive](../onedrive-setup.md)). Notebook finds OneDrive folders that already hold a `desk.json` and offers them first. On a phone, initial downloads show progress, can be cancelled, and continue where they stopped. If a phone already has a desk from a copy, connecting to the same desk ID links them; another desk is never mixed.

## Where your desk is

**Settings → Your desk** shows the folder.

- **Move desk…**: pick a place. An empty folder is used as it is; in any other, a new **Notebook** folder is made. It cannot go inside the desk or the storage folder, and not where there is no room. On another disk, every file is copied and compared before the old folder goes to the bin. If the computer stops part way, the next start settles it.
- **Open another desk…**: a new one, one on this computer, or a synced one. The folder you had open is not touched.
- Notebook warns before a desk goes into a git repository (your notes could be committed with code) or into a folder a cloud program syncs (OneDrive, Dropbox, Google Drive): then two programs would change the same files. To have the desk in the cloud, keep it outside and connect that folder as storage.

If you moved the folder by hand, or its disk is not connected, Notebook says so when it starts: **Find it…** or **Try again**. A desk found in a new place keeps its storage, and its next sync removes nothing.

**Two desks, one storage folder.** A desk set up separately on two computers is two desks, even from the same notes, and they cannot share storage. When you connect the second one, Notebook says so, lists the notes this desk has that the other lacks, and offers **Open that desk here**. Nothing is merged by itself: copy over what you want to keep from the old folder.

## Copies by hand

Under **Settings → Sync → Copies by hand**:

- **Save a copy** writes the whole desk to one `.zip` file (outside the desk folder; up to about 4 GB).
- **Bring in a copy** first shows what will come in, then joins it with your desk:
  - Changed only in the copy: the copy's words come in. The old ones go to **Older versions**.
  - Changed only here, or the copy is an old one: nothing happens to your note.
  - Changed on both sides: your note keeps its name, and the one from the copy is saved beside it as a conflict.
  - Removed here: it stays removed, unless it was changed on the other side since.
  - Removed in the copy: it stays here. Remove it here too if you want it gone.
  - On first run, you choose a new folder for the desk from the `.zip`.
  - When a desk is already open, you can only bring in copies of that same desk.

## How sync works

Files are compared by SHA-256 hash against `base` (the last agreed state):

1. Both sides match → nothing to do.
2. Only one side changed → that side wins.
3. One side changed and the other removed the file → the existing file wins.
   Highlights and summaries stay with their paper, also if its file has another name by now.
4. Both sides changed differently → both versions are kept as a conflict. (For `Highlights/*.json`, including `Highlights/legend.json`, the newer timestamp wins and the older copy goes to local history.)

**Safety checks on every run**:

- **Right desk**: remote `desk.json` must be readable and carry your desk ID (catches unmounted, empty, or wrong folders).
- **First connection**: starts from an empty base, previews counts (send, get, differ), and never removes anything.
- **No silent deletions**: listing errors stop the run. Apparent remote deletions are re-checked by name before removing anything locally. Removed files go to local history and remote `.notebook-trash/`.
- **Removals last**: files are removed after everything else is sent and received. If something had to be left for the next run, because a file changed meanwhile, the removals wait for it too.
- **Many removals**: if a run would remove more than `max(5, min(20, 10% of files))`, sync pauses and asks you to approve that exact list. Renamed notes do not count.
- **Timestamp lies**: automatic runs use size and modification time (or OneDrive eTags) as hints; **Check every file** and a once-a-week automatic check read every remote file.
- **Never synced**: `.git`, `node_modules`, `__pycache__`, `.trash`, `.notebook-trash`, `.notebook-tmp-*`, and `*.tmp`.

## Sync conflicts

![Sync conflicts screen](img/conflict.png)

A conflict happens when the same note changes on two computers before they sync. Nothing is deleted: the synced version keeps the original name, and your local version is saved beside it as `name (conflict DEVICE YYYY-MM-DD HHMM <hash>).md` and synced too.

Click **Review conflict** in the banner (or **Settings → Sync → Review**) to compare both versions and pick **Merge…**, **Keep both** (gives the copy a new ID so both notes appear), **Keep the synced one**, or **Keep the one from \<device\>**. Any dropped version goes to local history.

**Merge…** makes one note of the two, for notes and the task list. You see it in one column: lines in both once, under their headings, and lines that only one version has marked with its name, each with a tick you can take away. A task ticked in one is ticked. Where a property, or the due date or links of a task, differ, you choose one; lists such as the people of a meeting are joined. **Save merged note** keeps it under the first name. Both versions stay in **Older versions**. There is no **Merge…** for pictures, PDFs, LaTeX files, a note whose properties cannot be read, or two different notes that only share a file name.

### One note, two names

A note you rename on one computer arrives on the others as renamed, with nothing to do. But if it was changed or renamed on another computer before they synced, it is in two files afterwards. Both are in your lists, marked **In two files**, and the same task in both counts once. **Review conflict** shows them side by side with their names, when each was saved on this computer, and what differs:

- **Keep this one** or **Keep that one**: the other goes to **Older versions**.
- **Keep both**: they become two separate notes. For a paper, the highlights, summaries and Zotero link stay with the file they are named after.
- **Merge…**: one note of both, under the first name.

You can change the words of either before you choose, but not its name. If two computers each keep a different one before they sync, both files come back and you are asked again.

A computer or phone with Notebook 0.2 cannot show this: its lists show neither of the two, and Today says that two notes could not be read. Nothing is lost. Choose on a computer with 0.3 and sync; the note is then back there too.

If a note changes on disk while you type, your words stay in the editor beside the other version with **Keep both**, **Keep mine**, or **Use the other**.

## Older versions

![Older versions screen](img/older-versions.png)

Every overwrite or removal keeps the previous copy on this computer for **90 days** (up to 500 MB; the latest version of a removed note stays the full 90 days). Open **More → Older versions** on any note, or **Settings → Older versions** for all notes.

- Saves of one note within ten minutes group into one line (such as *3 versions*); click it to pick a time.
- Search matches words inside kept versions, as well as titles, kinds, and reasons.
- Preview, then click **Restore**. Restoring over an existing note keeps the current copy first. Restoring a removed paper brings back its highlights and keeps current AI summary requests.
- Anything an AI agent removes with **Full access** is kept here too (and can be undone in one step in **AI log** while still as the agent left it). **Full access** stays on until you change it in **Settings** — switch back when the job is done. Even with **Full access**, only you can change settings (including that switch), storage, sync approvals and conflicts, restore older versions, or undo changes.

## What can and cannot be guaranteed

**Protected**:

- **Interrupted saves and crashes**: local writes go to a temp file, `fsync` to disk, check the expected hash, and copy the old version to local history first. Sync writes a copy before replacing anything, writes `base` last, and names trash/conflict files from content hashes so resuming after a kill converges cleanly.
- **Slow storage**: remote sync runs outside the local save lock, so slow storage never blocks typing.

**Cannot be guaranteed**:

- **External editors**: outside programs do not hold Notebook's lock, so an edit made in the tiny gap between checking and replacing a file can be missed.
- **Mounts without hard links**: folder sync prefers hard links. Without them, it falls back to a checked rename; simultaneous uploads to the same file can overwrite one remote copy (both computers still keep theirs in local history).
- **Hardware, OS, or mount faults**: sudden power loss, disk corruption, bad bytes returned by a mount, or changes created and deleted between scans.
- **Same-computer symlink tampering**: paths reject symlinks and `..` right before use, but another local program with write access to your desk folder could swap a directory in between.
- **Notebook 0.2 on one of the computers**: it still pairs a paper with its highlights by file name. If you rename a file in `Papers/` outside the app and the paper is removed elsewhere, a sync on that computer can take the highlights and summaries along. They stay in **Older versions**. Install 0.3 on every computer.
- **Untested environments**: tested on Linux (local folders, and a real OneDrive folder from one computer) and on Windows 11 (local folders and a network share). OneDrive's own Windows folder and sync on a Mac have not been tested yet.

## Where files live, backup, and leaving

- **Your desk folder** (synced): `desk.json`, `Thoughts/*.md`, `Meetings/*.md`, `Work/*.md`, `Papers/*.md`, `Summaries/*.md`, `Drafts/*.md`, `Drafts/pdf/` (the newest PDF of each draft), `Drafts/versions/`, `AI log/*.md`, `Tasks.md`, `Highlights/*.json` (including `legend.json`), `Highlights/pictures/*`.
- **App state folder** (this computer only — not synced):
  - Linux: `~/.local/state/notebook/` (or `$XDG_STATE_HOME/notebook`)
  - macOS: `~/Library/Application Support/Notebook/`
  - Windows: `%LOCALAPPDATA%\Notebook\`
  - Contains `settings.json`, encrypted sign-in tokens (if signed in), and `desks/<deskId>/` (`history/`, `history.jsonl`, `base.json`, `import.json`, `activity.jsonl`, `drafts/`, `fulltext/`, `lock`).
- **Back up**: sync is not a backup. Copy your desk folder (or use **Save a copy**) regularly to an external drive, and back up your Zotero folder separately.
- **Leave anytime**: notes are plain UTF-8 Markdown with YAML properties and `- [ ]` tasks; highlights are JSON and standard images. Open the folder in any editor — no export needed. Uninstall the app and delete the state folder above for a clean slate.
