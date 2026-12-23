# Daily use

## Today

![Today screen](img/today.png)

**Today** puts your day on one screen:

- **Add a task** at the top: type a line and press `Enter` to add a loose task to `Tasks.md`.
- **Do now**: overdue tasks and tasks due in the next 7 days.
- **Working on**: work in **Now**. **Coming up**: work in **Next**, then **Later**.
- **Papers**: papers marked **Reading** or **Planned**, plus **To explore** references.
- **AI did this** and **Latest meetings & thoughts**.

Long lists stay short; click **Show all** to expand one in place. If a file has broken properties or a duplicate ID, a one-line warning appears at the top with **Show details**. Thesis Desk never rewrites a broken file until you fix it.

## Tasks

Any `- [ ]` line in any note (outside fenced code) appears in **Tasks**, grouped by **Overdue**, **Today**, **Next 7 days**, **Later**, **No date**, and (when ticked) **Done**.

- Filter by source: **All**, **Work**, **Meetings**, **Papers**, **AI checks**, **Thoughts**, or **No note**.
- Tick a box to finish it (`done:YYYY-MM-DD`). Hover or focus a task to pick a due date (`due:YYYY-MM-DD`). Click the source tag to open that note.
- Add tasks from Quick add (`Ctrl+N`), Today, or the box under any note.

## Work

Four columns: **Now**, **Next**, **Later**, **Done**. Drag a card, use its status menu, or press `←` / `→` while focused on its title. Moving to **Now** sets **Started**; moving to **Done** sets **Finished**. Click a title to edit **About**, **Area**, dates, notes, and tasks.

## Papers and Zotero

![Paper page](img/paper.png)

- The left tree lists **Desk papers** (papers with imported notes or a status) plus your Zotero library and group collections. Click the link icon on any paper or collection to open it in Zotero.
- Click **Check Zotero** whenever you want to refresh (no background timer). Copies of the same paper in Zotero (same DOI, or same title and year when one lacks a DOI) merge into one card.
- Set **Planned**, **Reading**, or **Read** in one click, and add your own tags with **+ Tag**.
- Click **Import notes** or **Update notes** to pull highlights, comments, pictures, and Zotero tags into `Highlights/`. Your own **My notes**, **To do**, **Similar papers** (shown on both sides), and **References to explore** stay in the paper's Markdown file and are never touched by Zotero updates.
- Filter highlights by colour (edit colour meanings in **Settings**). Each highlight has **Make task**, **Add to explore**, and a page link (`p. 2 ↗`) to Zotero.
- If a figure says *No picture yet*, open the PDF in Zotero so it caches the image, then click **Update notes**.
- On narrow windows (under 1200 px), the paper page switches between **Highlights** and **My notes** tabs.

## Meetings, thoughts, and AI log

- **Meetings** and **Thoughts** open a list beside the Markdown editor. Meetings include **Date**, **With** (comma-separated names), and starter sections (**Notes**, **Decided**, **To do**).
- Away from the cursor line, the editor hides Markdown marks (`##`, `**`, `_`, backticks, `>`, link URLs) and formats `due:`/`done:` dates. Switch between **Write** and **Read** anytime.
- Put your cursor on a line and click **Make task** (`Ctrl+Shift+T`) to turn it into a task.
- Edits save 600 ms after you stop typing, on leaving the field or screen, and on window close. Unsaved text stays in browser storage until written.
- Remove a meeting or thought from **More → Remove…** (asks once; refused while that note has unsaved words).
- **AI log** lists what agents wrote and changed, with **To check** boxes and **Undo** while the note is still as the agent left it.

## Older versions

![Older versions screen](img/older-versions.png)

Every overwrite or removal keeps the previous copy on this computer for **90 days** (up to 500 MB; the latest version of a removed note stays the full 90 days). Open **More → Older versions** on any note, or **Settings → Older versions** for all notes. Search by title, kind, or reason, preview, and click **Restore** (restoring a paper brings back its highlights too; restoring over an existing note saves the current copy first).

## Keyboard shortcuts

| Keys (macOS: `Cmd`) | Action |
| --- | --- |
| `Ctrl+K` | Search notes and run commands (`Check Zotero`, `Sync now`) |
| `Ctrl+N` | Quick add (Task, Thought, Meeting, Work; `Enter` saves, `Ctrl+Enter` saves a Thought) |
| `Ctrl+1` … `Ctrl+7` | Switch screens (Today, Tasks, Papers, Work, Meetings, Thoughts, AI log) |
| `Ctrl+,` | Open Settings |
| `Ctrl+Shift+T` | Turn the current editor line into a task |
| `↑` / `↓` | Move between rows in lists, tasks, and the collection tree |
| `←` / `→` | Move a focused Work card between columns; open/close a Zotero collection |
| `Esc` | Close a dialog or clear a filter box |
