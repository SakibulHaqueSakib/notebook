# Getting started

Notebook keeps your tasks, work, meetings, thoughts, papers, and AI logs as plain Markdown files in a folder on your computer. No account or server is needed.

## 1. Install

- **Linux (`.deb`)**: Open the `.deb` package with your software installer, or run:
  ```sh
  sudo apt install ./notebook-0.1.0-amd64.deb
  ```
  This installs the app and puts the `notebook` command on your `PATH`.
- **Linux (`.AppImage`)**: Make the file executable and run it:
  ```sh
  chmod +x notebook-0.1.0-x86_64.AppImage
  ./notebook-0.1.0-x86_64.AppImage
  ```
- **macOS (`.dmg`)**: Take `arm64` for a Mac with an Apple chip, `x64` for an Intel Mac. Open the `.dmg` and drag **Notebook** into **Applications**. The app is not signed by an Apple developer account, so macOS stops it the first time:
  1. Open **Notebook** from Applications. macOS says it cannot check the app. Click **Done**, not **Move to Trash**.
  2. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to the line about Notebook.
  3. Click **Open** and confirm. From then on it opens like any other app.

  If macOS says instead that the app is damaged, and you trust where you got it, run this once in Terminal and open it again:
  ```sh
  xattr -dr com.apple.quarantine /Applications/Notebook.app
  ```
  Wherever this guide says `Ctrl`, press `⌘` on a Mac.
- **Windows (`.exe`)**: The installer is built automatically, but is not yet code-signed or tested on Windows. Your system may ask you to confirm opening an unsigned app.

## 2. First run

The first time you open Notebook, a four-step setup walks you through your desk, storage, Zotero, and AI agents. Every step after the first can be skipped and changed later in **Settings**.

### Step 1: Your desk

![Choose how to start](img/first-run.png)

Pick one of four ways to start and click **Continue**.

#### Start a new desk

![Where the new desk goes](img/first-run-new.png)

The app suggests a **Notebook** folder in your home folder. Click **Use this folder** and it is made for you, or click **Choose another folder** and pick an empty one. Your notes stay there as plain text files.

#### Open a desk on this computer

![Where the desk is](img/first-run-open.png)

For a desk folder you already have. Click **Choose the desk folder** and pick it.

#### Open a synced desk

![Choose the synced folder](img/first-run-synced.png)

For a desk you use on another computer. Pick the cloud or synced folder it is in (or OneDrive, if enabled in your build). You see how many files will be copied down, then choose where the copy on this computer goes. Setup then skips straight to Zotero.

#### Bring in an Obsidian vault

Copies notes from an Obsidian vault laid out as `PhD/{Thoughts,Meetings,Work,Papers,To explore,AI log}`, `PhD/Tasks.md` and `literature_notes/*.md`.

1. Click **Choose the vault folder** and pick your vault. It is only read.

   ![Where the vault is](img/first-run-vault.png)

2. Say where the new desk goes: the suggested folder, or another empty one.

   ![Where the new desk goes](img/first-run-vault-desk.png)

3. Look at the counts and any listed problems. Nothing is copied until you click **Bring these in**.

   ![What will be brought in](img/first-run-vault-import.png)

Only papers with imported notes, a reading status, or your own notes are brought in. You can run the import again later in **Settings** to pull in new notes; notes changed in the vault since the first run are listed, never written over your edits.

### Step 2: Connect storage (optional)

![Connect storage](img/first-run-storage.png)

Connect a synced folder (such as a mounted OneDrive, Dropbox, or Syncthing folder) or OneDrive directly (available when built with a Microsoft app ID; see [Connect OneDrive](../onedrive-setup.md)).

Before anything moves, you see how many files will be sent, received, or differ on both sides. The first connection never removes any files. Click **Skip** to stay local for now.

### Step 3: Find Zotero (optional)

![Find Zotero](img/first-run-zotero.png)

Click **Find Zotero** to check your default `~/Zotero` folder, or **Choose folder myself** to pick the folder containing `zotero.sqlite`.

Notebook only reads Zotero through a temporary copy of its database. It never edits your Zotero library.

### Step 4: AI agents (optional)

![Choose what agents may do](img/first-run-agents.png)

Choose what AI tools may do on your desk:

- **Off** (default): agents cannot see or change anything.
- **Can read**: agents can read and search notes.
- **Can read and change**: agents can also add tasks, notes, work items, and import highlights, never delete.

Any note an agent reads can be sent to its AI provider. You can change this at any time in **Settings**, where you also find ready-to-copy setup text for Claude Code, Claude Desktop, and Codex (see [Connect an AI agent](../agents.md)).

### Open your desk

![Your desk is ready](img/first-run-ready.png)

Click **Open my desk**. Press `Ctrl+N` to add your first task or thought, or `Ctrl+K` to search and run commands.
