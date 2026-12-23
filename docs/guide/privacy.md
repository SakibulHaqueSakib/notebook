# Privacy

This page describes what the app sends over the network and what it writes to your computer, based on how the code works.

## What leaves your computer

**By default: nothing.**

- No telemetry, analytics, crash reports, or usage tracking.
- No account or Notebook server.
- No automatic update checks.
- No remote images or external scripts in notes. The window's Content Security Policy blocks all network requests (`connect-src 'none'`, `img-src 'self' data:`).

Network access happens when you use the following features.

### 1. Storage you connect

- **Synced folder**: Notebook only reads and writes files in the local folder you picked. Whatever sync tool backs that folder (OneDrive, Dropbox, Nextcloud, Syncthing, etc.) sends those files under its own rules.
- **OneDrive** (only available when built with a OneDrive app ID):
  - Signing in opens `login.microsoftonline.com` in your system browser.
  - Syncing talks to Microsoft Graph (`graph.microsoft.com`) using delegated permissions `Files.ReadWrite` and `offline_access`.
  - To spot changes, OneDrive's delta API reads item metadata across your drive; only files inside the folder you selected are downloaded or uploaded.

- **Google Drive** (only available when built with a Google client ID):
  - Signing in opens Google's sign-in page in your browser.
  - Sync uses the Google Drive API with the `drive.file` scope, for files the app can access.

### 2. Docling installation

Pressing **Install Docling** in Settings downloads Python packages and model files from their providers. PDF reading runs locally, and Notebook does not upload PDFs to those providers.

### 3. AI agents you allow

- Agent access starts **Off**.
- If you set it to **Can read** or **Can read and change** in **Settings**, any AI client you connect (such as Claude Code, Claude Desktop, or Codex) can read your notes through the local CLI or MCP server and **send what it reads to its AI provider**.
- Notebook returns note text in separate data fields and marks it as data, but once an AI client reads a note, Notebook cannot control where that client sends it.
- You can turn agent access back to **Off** at any time; the switch is checked on every tool call, including during an active MCP session.

### 4. Links you click

- Clicking an `https://` link in a note opens your system web browser.
- Clicking a Zotero link (`zotero://...`) opens your local Zotero app. Zotero links are built from validated IDs, never copied raw from note text.

## What is stored where

Everything below lives on your own computer unless you sync your desk folder.

| Location | What is inside | Encrypted? |
| --- | --- | --- |
| **Your desk folder** (you choose it) | Plain Markdown notes (`Thoughts`, `Meetings`, `Work`, `Papers`, `AI log`, `Tasks.md`), `Highlights/*.json`, `Highlights/pictures/*`, `desk.json`. | No (plain files) |
| **App state folder** (`settings.json`) | Paths to your desk, Zotero, and connected storage; device name; theme; agent access level; highlight colour names. | No |
| **App state folder** (`desks/<deskId>/`) | Local history (`history/` and `history.jsonl`, kept 90 days / up to 500 MB), sync base (`base.json`), vault import hashes (`import.json`), agent undo log (`activity.jsonl`), lock file. | No |
| **App state folder** (`onedrive-tokens-<clientId>`) | OneDrive sign-in tokens (only if you sign in to OneDrive). If your OS has no secure keychain (such as Linux without a keyring), tokens stay in memory only for that session and are not saved to disk. | Yes (OS keychain via Electron `safeStorage`) |
| **App state folder** (`google-tokens-<clientId hash>`) | Google Drive sign-in tokens, saved only with a secure OS keychain. | Yes (Electron `safeStorage`) |
| **App window storage** (Electron Chromium `localStorage`) | Small UI choices (collapsed Zotero collections, narrow paper tab) and temporary unsaved editor drafts until they are written to disk. | No |
| **System temp folder** (briefly during **Check Zotero**) | Temporary copy of `zotero.sqlite` (and `-wal`), deleted as soon as the check finishes. | No |

On an Android phone both folders are inside the app's own storage, which other apps cannot read, and are left out of Google's backup. This version of the phone app has no permission to use the network at all.

App state folder paths:

- **Linux**: `~/.local/state/notebook/` (or `$XDG_STATE_HOME/notebook`)
- **macOS**: `~/Library/Application Support/Notebook/`
- **Windows**: `%LOCALAPPDATA%\Notebook\`
