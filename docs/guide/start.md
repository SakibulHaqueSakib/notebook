# Getting started

Thesis Desk keeps your tasks, work, meetings, thoughts, papers, and AI logs as plain Markdown files in a folder on your computer. No account or server is needed.

## 1. Install

- **Linux (`.deb`)**: Open the `.deb` package with your software installer, or run:
  ```sh
  sudo apt install ./thesis-desk-0.1.0-amd64.deb
  ```
  This installs the app and puts the `thesis-desk` command on your `PATH`.
- **Linux (`.AppImage`)**: Make the file executable and run it:
  ```sh
  chmod +x thesis-desk-0.1.0-x86_64.AppImage
  ./thesis-desk-0.1.0-x86_64.AppImage
  ```
- **Windows (`.exe`) and macOS (`.dmg`)**: Installers are built automatically, but are not yet code-signed or tested on those systems. Your system may ask you to confirm opening an unsigned app.

## 2. First run

When you open Thesis Desk for the first time, a four-step setup walks you through your desk, storage, Zotero, and AI agents. Every step after the first can be skipped and changed later in **Settings**.

### Step 1: Choose how to start

![Choose how to start](img/first-run.png)

- **Start a new desk**: Click **Continue** and choose an empty folder. Your notes will stay there as plain text files.
- **Open a synced desk**: Use this if your desk already exists on another computer.
  - Under **In cloud storage or a synced folder**, pick your synced folder (or OneDrive, if enabled in your build). You will see how many files will be copied down, then pick an empty local folder for them. Setup then skips straight to Zotero.
  - If the desk folder is already on this computer, click **Open that folder** at the bottom.
- **Bring in an Obsidian vault**: Copies notes from an earlier Obsidian vault layout (`PhD/{Thoughts,Meetings,Work,Papers,To explore,AI log}`, `PhD/Tasks.md`, `literature_notes/*.md`).
  1. Click **Continue** and pick an **empty folder** for your new desk.
  2. Click **Choose the vault folder** and pick your Obsidian vault.
  3. Review the preview counts and any listed problems. Nothing is copied until you click **Bring these in**. Your vault is only read.
  4. Only papers with imported notes, a reading status, or your own notes are brought in. You can run the import again later in **Settings** to pull in new notes; notes changed in the vault since the first run are listed, never written over your edits.

### Step 2: Connect storage (optional)

Connect a synced folder (such as a mounted OneDrive, Dropbox, or Syncthing folder) or OneDrive directly (available when built with a Microsoft app ID; see [Connect OneDrive](../onedrive-setup.md)).

Before anything moves, you see how many files will be sent, received, or differ on both sides. First connection never removes any files. Click **Skip** if you want to stay local for now.

![Sync and AI agent settings](img/settings-sync-agents.png)

### Step 3: Find Zotero (optional)

Click **Find Zotero** to check your default `~/Zotero` folder, or **Choose folder myself** to pick the folder containing `zotero.sqlite`.

Thesis Desk only reads Zotero through a temporary copy of its database. It never edits your Zotero library.

![Papers screen with Zotero collections](img/papers.png)

### Step 4: AI agents (optional)

Choose what AI tools may do on your desk:

- **Off** (default): Agents cannot see or change anything.
- **Can read**: Agents can read and search notes.
- **Can read and change**: Agents can also add tasks, notes, work items, and import highlights, never delete.

Any note an agent reads can be sent to its AI provider. You can change this switch at any time in **Settings**, where you will also find ready-to-copy setup snippets for Claude Code, Claude Desktop, and Codex (see [Connect an AI agent](../agents.md)).

### Open your desk

![Empty desk ready to start](img/desk-ready.png)

Click **Open my desk**. Press `Ctrl+N` to add your first task or thought, or `Ctrl+K` to search and run commands.
