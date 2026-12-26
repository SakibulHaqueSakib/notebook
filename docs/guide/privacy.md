# Privacy

This page describes what Notebook sends over the network and what it stores on your computer.

## What leaves your computer

**By default: nothing.**

- No telemetry, analytics, crash reports, or usage tracking.
- No account or Notebook server.
- No automatic update checks.
- No remote images or external scripts in notes. The window's Content Security Policy blocks network requests (`connect-src 'none'`, `img-src 'self' data:`).

Network access happens only when you use these features:

**The PDF of a draft now goes to your storage with the desk; its LaTeX files do not.** (A version you save with **Keep a version** holds both, and syncs, as before.) This is also so for copies by hand and the three files of a phone.

### 1. Storage you connect

- **Synced folder**: Notebook only reads and writes the local folder you picked. Whatever tool syncs that folder sends files under its own rules.
- **Google Drive** (only when built with a Google client ID):
  - Signing in opens Google's sign-in page in your system browser.
  - Sync uses the Google Drive API with the `drive.file` scope only (files created by Notebook or explicitly shared with it).
- **OneDrive** (only when built with a OneDrive app ID):
  - Signing in opens `login.microsoftonline.com` in your system browser (on Android, returning to `app.notebook://signin`).
  - Sync talks to Microsoft Graph (`graph.microsoft.com`) and your OneDrive file host (such as `<tenant>-my.sharepoint.com` for university/work accounts) using delegated permissions `Files.ReadWrite`, `offline_access`, `openid`, and `profile`.
  - OneDrive's delta API reads item metadata across your drive to spot changes; only files inside your chosen folder are uploaded or downloaded.

### 2. Extras you install

Only when you press an **Install** button (first run, **Settings → Extras**, or a draft):

- **LaTeX** downloads TinyTeX from its makers' page on `github.com`, and then `synctex`, or a LaTeX package you asked for, from the TeX Live package server TinyTeX uses (`tlnet.yihui.org`; once TeX Live has moved on to the next year, `ftp.math.utah.edu`). It goes into the app state folder. On Windows, if the path of that folder has spaces or other than English letters, it goes into `C:\ProgramData\Notebook-latex-…`, which only you and administrators can open.
- **Docling** downloads Python packages and model files from their providers. If you have no `uv`, that comes from its makers' page on `github.com` first, with a Python of its own.

TinyTeX and `uv` are taken only if they are exactly the version Notebook knows (SHA-256). The servers see your internet address, as with any download, and nothing about your desk. **Remove** in **Settings → Extras** deletes what was installed.

Once installed, PDF reading runs offline on this computer — Notebook never uploads your PDFs.

### 3. AI agents you allow

- Agent access starts **Off**.
- If you choose **Can read**, **Can read and change**, or **Full access**, any AI client you connect (such as Claude, Codex, or Antigravity) can read your notes, summaries, paper text, or linked draft files through the local CLI or MCP server and **send what it reads to its AI provider**.
- **Full access** also allows removing notes and tasks, editing every note, and adding drafts with folders inside your home folder (never hidden folders). It stays on until you change it; switch back when the job is done.
- Notebook returns desk text in separate data fields and marks it as data, but cannot control where a connected AI client sends it.
- The switch is checked on every tool call, including inside a running MCP session. Even with **Full access**, only you can change settings (including this switch), storage, sync approvals and conflicts, restore older versions, or undo changes.

### 4. Calendars you add

Only for a calendar you add with its private link (Google, Outlook or another), on a computer:

- Notebook asks the server in that link, and any address it sends the app on to, for the calendar file: when you add it, when the app opens, every 30 minutes while it is open, and on **Refresh**. Only `https`. The server sees your internet address and the link; nothing from your desk is sent.
- **The link is a secret**: anyone who has it can read the calendar. It stays in the app state folder of the computer you pasted it on, encrypted where the system has a safe store, else as plain text that only your account can read. It is never written in the desk, a log or an error message.
- The events (title, times, place; no descriptions, guests or files), from two months back to thirteen months ahead, are written to `Calendar/` in your desk. So they go wherever your desk goes: your storage, your phone, copies you make.
- Agents get no tool for these calendars and never see a link. An agent that can read the desk folder itself can read the files with the events.

**Remove** deletes the events from the desk and, on the computer that has it, the link.

### 5. Links you click

- Clicking an `https://` link opens your system browser.
- To show Zotero reading times and open papers, Notebook reads the matching profile’s saved session and a temporary database copy. It checks whether Zotero is running by contacting only `127.0.0.1:23119/connector/ping` on this computer. Agents with read access can request these lists.
- On a computer, clicking a `zotero://` link opens your local Zotero app. Zotero links are built from checked IDs, never taken raw from note text.

### 6. Reminders

- Reminders are calculated locally on each device from its own copy of the desk. **Nothing is sent over the network** — there is no push server and no account.
- Notification text holds title, time, and place only. Whether notifications appear on a locked screen follows your device’s own system setting.
- On Linux, turning on **Start with this computer** writes a small desktop entry in `$XDG_CONFIG_HOME/autostart/notebook.desktop` (and removes it again when switched off). On Windows and macOS, it uses the system’s login-item setting.

## What is stored where

| Location | What is inside | Encrypted? |
| --- | --- | --- |
| **Your desk folder** (you choose it) | Plain Markdown notes (`Thoughts`, `Meetings`, `Work`, `Papers`, `Summaries`, `Drafts`, `AI log`, `Tasks.md`), `Drafts/pdf/`, `Drafts/versions/`, `Highlights/*.json` (including `legend.json`), `Highlights/pictures/*`, `Calendar/*.json` (events of calendars you added), `desk.json`. | No (plain files) |
| **App state folder** (`settings.json`) | Paths to your desk, Zotero, Docling, and connected storage; device name; theme; sync mode; agent access level; reminder, background, and start-with-computer settings. | No |
| **App state folder** (`reminders-shown.json`) | IDs and timestamps of reminders already shown on this computer (pruned after 35 days) so restarts or multiple windows do not show one twice. | No |
| **App state folder** (`desks/<deskId>/calendars.json`) | The private links of the calendars added on this computer. | Yes, where the system has a safe store (Electron `safeStorage`) |
| **App state folder** (`links.json`) | Where you found a task’s linked file that was not on this computer. | No |
| **App state folder** (`desks/<deskId>/`) | Local history (`history/`, `history.jsonl`, 90 days / up to 500 MB), sync base (`base.json`), vault import hashes (`import.json`), agent undo log (`activity.jsonl`), draft folder links and build output (`drafts/`), local Docling output (`fulltext/`), lock file. | No |
| **App state folder** (`google-tokens-<clientId hash>`) | Google Drive sign-in tokens. If your OS has no secure keychain (e.g. Linux without a keyring), tokens stay in memory only until you close the app. | Yes (OS keychain via Electron `safeStorage`) |
| **App state folder** (`onedrive-tokens-<clientId>`) | OneDrive sign-in tokens, saved only when a secure keystore is available. | Yes (OS keychain via Electron `safeStorage`, or Android keystore) |
| **App state folder** (`latex/`, `docling/`, `docling-models/`, `uv/`) | The extras you installed. | No |
| **App window storage** (Chromium `localStorage`) | Small UI choices (list/graph view, Zotero tags switch, collapsed collections, narrow paper tab) and unsaved editor drafts until written to disk. | No |
| **System temp folder** (briefly during Zotero checks and reading list refreshes) | Temporary copy of `zotero.sqlite` (and `-wal`), deleted as soon as the check finishes. | No |

On an Android phone, both folders live inside the app's private storage, outside other apps' reach and excluded from Google backup.

### The Android app and the network

- The standard app has no access to the internet or to your files. Android remembers which three files you chose for sync. Notebook can read and write them after a restart. Your storage app, such as OneDrive, transfers them over its own connection.
- For reminders it may show notifications (Android 13 and later ask you, when you turn reminders on), set alarms to the minute, and set them again after the phone restarts. Your phone shows the reminders itself; nothing is sent anywhere. The app keeps the next ones (title, time, place) in its own private storage.
- Builds with a OneDrive app ID also have internet access, for direct sign-in and sync.
- On Android, **Open in Zotero** copies the paper title to the clipboard and opens the Zotero app.
- The direct sign-in build can reach only Microsoft's addresses for signing in and for your files: `graph.microsoft.com`, `login.microsoftonline.com`, `*.sharepoint.com`, `*.1drv.com` and `my.microsoftpersonalcontent.com`, always encrypted (`https`). Every other address is refused, also when one of these sends the app on to it.
- The screens themselves load nothing from the network, as on a computer. Android's own usage reports about the app's window are switched off.
- You sign in in your phone's browser (`app.notebook://signin`), so Notebook never sees your password.
- Sign-in tokens are encrypted with a key that never leaves the phone. On a new or restored phone, you sign in again.

App state folder paths:

- **Linux**: `~/.local/state/notebook/` (or `$XDG_STATE_HOME/notebook`)
- **macOS**: `~/Library/Application Support/Notebook/`
- **Windows**: `%LOCALAPPDATA%\Notebook\`
