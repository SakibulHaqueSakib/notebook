# Changelog

All notable changes to Notebook are listed here.

## 0.2.0 — Unreleased

### Added

- **Android app** (first version, a test build): the same screens on a phone, with a desk of its own that works without a network. Read and change tasks, thoughts, meetings, work and papers; highlights and pictures are shown. A bar at the bottom for the main screens, one thing at a time, Android's Back button, light and dark. Words are kept as you type them, also when Android stops the app. It cannot sync yet, and Zotero, agents and the vault import stay on the computer.

## 0.1.0 — Unreleased

First version of Notebook.

### Added

- **Plain-file desk**: Stores `Thoughts`, `Meetings`, `Work`, `Papers`, `AI log`, `Tasks.md`, and `Highlights/` as plain Markdown and JSON files in a folder you own. Targeted edits preserve YAML comments, quotes, unknown fields, and line endings.
- **Screens**: Today, Tasks, Papers, Work board, Meetings, Thoughts, AI log, Settings, Quick add (`Ctrl+N`), and Search & commands (`Ctrl+K`). Light and dark themes, keyboard navigation, and live Markdown editor with Write/Read switch.
- **Zotero integration**: Read-only access through a temporary copy of `zotero.sqlite` (+ `-wal`). Collection tree (including group libraries), DOI and title/year deduplication, per-paper **Import notes** / **Update notes** (highlights, comments, pictures, tags, 8-colour editable legend, checked `zotero://` links).
- **Removing work and papers**: **More → Remove…** on a work item or paper, as on meetings and thoughts. A paper takes your notes and its highlights with it; Zotero is not changed. Both can be brought back from **Older versions** for 90 days.
- **Typed dates**: Type a date (`24 Dec`, `24/12`, `2026-12-24`, `tomorrow`) or pick it from the calendar.
- **Search inside older versions**: The search in **Older versions** also finds the words inside them.
- **Local history and Older versions**: Keeps previous copies of overwritten and removed notes for 90 days (up to 500 MB) on this computer, with preview and one-click restore in **Settings → Older versions** and each note's **More** menu.
- **Sync**: Local-first sync via a synced folder or OneDrive (Microsoft Graph, enabled when built with a client ID). Content-hash planning, first-connection preview, conflict viewer (**Keep both** / **Keep the synced one** / **Keep the one from \<device\>**), mass-removal approval, and crash-safe write ordering.
- **Obsidian vault import**: One-time, repeatable read-only import with preview and report. Brings in notes, tasks, paper notes, highlights, and pictures without duplicating on repeat runs.
- **AI agents**: Bundled CLI (`notebook`) and stdio MCP server (`notebook mcp`) with 17 tools, **Off** / **Can read** / **Can read and change** access switch, per-change undo in **AI log**, and copyable setup snippets for Claude Code, Claude Desktop, and Codex.
- **Packaging**: Linux `AppImage` and `deb` installers built and verified; Windows (`nsis`) and macOS (`dmg`) build targets configured in CI.

### Known limits

- Windows and macOS installers are configured in CI and unsigned; they have not yet been tested on those systems.
- No automatic updates or code signing in this version.
- OneDrive sync runs in the desktop app; the CLI/MCP `sync_now` tool supports synced folders only.
