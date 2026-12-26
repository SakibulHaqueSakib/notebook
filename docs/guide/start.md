# Getting started

Notebook keeps your tasks, work, drafts, meetings, thoughts, papers, and AI logs as plain files in a folder on your computer. No account or server is needed.

**Guide:** Getting started (this page) · [Daily use](daily-use.md) · [Sync, copies, and safety](sync-and-safety.md) · [Privacy](privacy.md) · [Connect an AI agent](../agents.md)

## 1. Install

Notebook does not support 32-bit computer systems.

- **Windows**: Most laptops use `x64` (Intel or AMD). For Snapdragon and other ARM PCs, choose `arm64`.
  Check **Settings → System → About → System type**. Windows 11 on ARM can also run the `x64` app through emulation.
- **Linux**: Run `uname -m` in Terminal. If it says `x86_64` (Intel or AMD), take the `amd64.deb` or `x86_64.AppImage`.
  For `aarch64` (Raspberry Pi and other ARM computers), take the `arm64.deb` or `arm64.AppImage`.

Open Downloads in Terminal for the Linux commands below. Use the name of the file you downloaded in place of the example.

- **Linux (`.deb`)** — recommended on Ubuntu, Debian and Raspberry Pi OS:
  ```sh
  sudo apt install ./notebook-0.4.0-amd64.deb
  ```
  This installs the app and puts the `notebook` command on your `PATH`. Upgrading or removing the app keeps your notes and settings.
- **Linux (`.AppImage`)**: make the file executable and run it:
  ```sh
  chmod +x notebook-0.4.0-x86_64.AppImage
  ./notebook-0.4.0-x86_64.AppImage
  ```
  Ubuntu 23.10 and later block the sandbox an AppImage needs; use the `.deb` there.
- **macOS (`.dmg`)**: Take `arm64` for a Mac with an Apple chip, `x64` for an Intel Mac. Open the `.dmg` and drag **Notebook** into **Applications**. The app is not signed by an Apple developer account, so macOS stops it the first time:
  1. Open **Notebook** from Applications. macOS says it cannot check the app. Click **Done**, not **Move to Trash**.
  2. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to the line about Notebook.
  3. Click **Open** and confirm. From then on it opens like any other app.

  If macOS says instead that the app is damaged, and you trust where you got it, run this once in Terminal and open it again:
  ```sh
  xattr -dr com.apple.quarantine /Applications/Notebook.app
  ```
  Wherever this guide says `Ctrl`, press `⌘` on a Mac.
- **Windows (`.exe`)**: Installs for you alone, without administrator rights. It is not signed, so Windows may ask you to confirm the first time (**More info**, then **Run anyway**).

## 2. First run

The first time you open Notebook, five short steps set up your desk, storage, Zotero, AI agents, and extras. You can skip every step after the first and change it later in **Settings**.

### Step 1: Your desk

![Choose how to start](img/first-run.png)

Pick one of five ways to start and click **Continue**.

#### Start a new desk

![Where should your desk go?](img/first-run-new.png)

Notebook suggests a **Notebook** folder in your home folder. Click **Use this folder** to create it, or **Choose another folder** to pick another empty one.

#### Open a desk on this computer

![Where is your desk?](img/first-run-open.png)

For a desk folder you already have here. Click **Choose the desk folder** and pick it.

#### Open a synced desk

![Open a synced desk](img/first-run-synced.png)

For a desk you already use on another computer. Pick its synced folder (or OneDrive or Google Drive, if built into your copy). You see how many files will be copied down, then choose where the local copy goes. Setup skips straight to Zotero.

#### Bring in a copy

Opens a desk saved earlier as a `.zip` file. Pick the file, check how many files will come in, then choose a folder for your new desk. See [Copies by hand](sync-and-safety.md#copies-by-hand) for details.

#### Bring in an Obsidian vault

Copies notes from an Obsidian vault laid out as `PhD/{Thoughts,Meetings,Work,Papers,To explore,AI log}`, `PhD/Tasks.md`, and `literature_notes/*.md`.

1. Click **Choose the vault folder** and pick your vault. It is only read.

   ![Where is your Obsidian vault?](img/first-run-vault.png)

2. Choose where the new desk goes: the suggested folder, or another empty one.

   ![Where should the new desk go?](img/first-run-vault-desk.png)

3. Check the counts and any listed problems. Nothing is copied until you click **Bring these in**.

   ![Bring in your vault](img/first-run-vault-import.png)

Only papers with imported notes, a reading status, or your own text come in. You can run the import again later in **Settings** to add new notes; vault notes changed since the first run are listed, never written over your edits.

Vault import can copy simple local picture embeds. For a Markdown image, use a path relative to its note. For an Obsidian embed, put the picture next to the note or give its path from the vault folder. The import report lists pictures it could not bring in.

### Step 2: Connect storage (optional)

![Connect storage](img/first-run-storage.png)

Connect a synced folder, Google Drive, or OneDrive (the cloud buttons appear only when built with the matching app ID; see [Connect Google Drive](../googledrive-setup.md) and [Connect OneDrive](../onedrive-setup.md)).

You see how many files will be sent, received, or differ before anything moves. Click **Skip** to stay local for now. Details: [Sync, copies, and safety](sync-and-safety.md).

### Step 3: Find Zotero (optional)

![Find Zotero](img/first-run-zotero.png)

Click **Find Zotero** to look where Zotero’s own settings say its data is, and in `~/Zotero`, or **Choose folder myself** to pick the folder holding `zotero.sqlite`. Notebook only reads a temporary copy of Zotero's database and never changes your library.

**No Zotero add-on is needed**, and none for Obsidian. What comes in are the highlights and comments you make in Zotero's own PDF reader.

- Highlights from another PDF program: open the PDF in Zotero, then **File → Import Annotations…**. Zotero takes them out of the PDF, so keep a copy if you need them there.
- Picture highlights come in once Zotero has drawn them: scroll past them in its reader.
- Highlights you make in the Zotero app on a phone or tablet reach your computer through your Zotero account; then click **Update notes**. Notebook on Android shows them, but does not read Zotero itself.
- Citation keys are optional: Notebook shows those in Zotero's **Citation Key** field. The add-on Better BibTeX can make them.

### Step 4: AI agents (optional)

![Let AI agents use your desk?](img/first-run-agents.png)

Choose what AI tools may do on your desk:

- **Off** (default): agents cannot see or change anything.
- **Can read**: agents can read and search notes.
- **Can read and change**: agents can also add and update notes, tasks, papers, summaries, and draft files — never delete.

Any note an agent reads can be sent to its AI provider. You can change this anytime in **Settings**, where you also find copyable setup commands and a fourth level, **Full access**, for when you want an agent to remove notes or tasks, edit every note, or add drafts with their folders (it stays on until you switch back; see [Connect an AI agent](../agents.md)).

### Step 5: Extras (optional)

![Extras](img/first-run-extras.png)

Two features need other programs. What is already on your computer is found and left alone. Tick what you want and click **Install and continue**; it goes on while you start to work, and **Settings → Extras** shows how far it is. Click **Back** to change an earlier step, or **Skip** to install nothing now.

- **LaTeX** makes the PDFs of your drafts (about a minute). Ticked on Windows if you have none. Skip it if you do not write in LaTeX.
- **Docling** reads full papers for AI agents. It is large (about 8 GB, several minutes), so it is never ticked for you.

### Open your desk

![Your desk is ready](img/first-run-ready.png)

Click **Open my desk**. Press `Ctrl+N` to add something, or `Ctrl+K` to search and run commands.

## On an Android phone

The Android app (`.apk`, Android 11 or later) is installed by hand from a release. Open the `.apk` on your phone (allow installs from that app the first time). If you installed an earlier debug build, save a copy of your desk first (**Settings → Save a copy**) and remove the old app before installing a signed release build.

### Use the desk on your computer

1. On your computer, open **Settings → Sync**. Connect your storage first. For example, use a folder synced by OneDrive. Click **Set up a phone** and wait for OneDrive to upload the three files to the folder shown.
2. On Android, sign in to the OneDrive app. Open Notebook and tap **Open your synced desk → Choose the files**. Already brought in a copy of this desk? Go to **Settings → Sync → Choose the files** instead.
3. In Android’s file window, open OneDrive and the folder shown on your computer. Hold one file and tap the other two, then tap **Select**. You can also choose them one at a time. Look for three ticks, check the size, then tap **Open desk** (or **Connect** for a desk you already have).

You can use any app that appears in Android’s file window and lets you keep reading and writing the files.
Open Notebook on one computer now and then so changes reach both sides. [How phone sync works](sync-and-safety.md#sync-an-android-phone).

### Other ways to start

- If **Sign in to OneDrive** appears, you can also sign in directly in **Open your synced desk** and download a synced folder. See [Connect OneDrive](../onedrive-setup.md).
- **Bring in a copy** puts the desk from your computer on the phone without cloud sync. On the computer: **Settings → Save a copy**. Send the ZIP to the phone (OneDrive, Google Drive, mail, a cable), then choose it here, or share it to Notebook from the other app. If you later connect that same desk to OneDrive in **Settings → Sync**, it links cleanly.
- **Start a new desk** makes an empty desk on the phone. Two desks cannot be joined later: if you have one on your computer, open your synced desk or bring in a copy of it.
- **Sync on the phone**: in **Settings → Sync**, see sync state, tap **Sync now**, choose **Automatic** (syncs when you open or return to the app, shortly after changes, and when you leave it — never on a background timer; quiet when offline and retries when back online) or **Only when I press Sync**. Direct account connections also have **Sign out** and **Check every file**.
- **Open in Zotero** copies the paper title and opens Zotero. Paste it into the search box there.
- The bottom bar shows **Today**, **Tasks**, **Papers**, **Work**, and **More** (three bars). Tapping **More** opens a sheet above the bar with the other screens, search, sync, and Settings while keeping the bottom bar visible; tap **More** again, Back, or the shaded page to close it. Android's Back button closes what is open, then steps back.
- **Look:** **Settings → Look** has **Clear**, **Calm** and **Plain**, and **Theme** chooses **Same as system**, **Light**, or **Dark**, and matches the status and navigation bars.
- **Graph:** drag to move, two fingers to zoom. Tap a dot to see its name and links, tap it again to open it. Work has a graph too.
- **Drafts** shows edits, notes and kept versions with their PDF.
- Computer-only features are left out: checking Zotero, importing notes, Docling, LaTeX files and builds, AI agents, linked files of tasks, and the Obsidian import. Highlights and pictures are shown.
- **Backup**: use **Settings → Save a copy**. Android keeps your notes inside Notebook and leaves them out of Google’s backup. Sync before removing the app or clearing its data.
