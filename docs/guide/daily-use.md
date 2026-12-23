# Daily use

## Today

![Today screen](img/today.png)

**Today** puts your day on one screen:

- **Add a task** at the top: type a line and press `Enter` to add a loose task to `Tasks.md`.
- **Do now**: overdue tasks and tasks due in the next 7 days.
- **Working on**: work in **Now**. **Coming up**: work in **Next**, then **Later**.
- **Papers**: papers marked **Reading** or **Planned**, plus **To explore** references.
- **AI did this** and **Latest meetings & thoughts**.

Long lists stay short; click **Show all** to expand one in place. If a file has broken properties or a duplicate ID, a one-line warning appears at the top with **Show details**. Notebook never rewrites a broken file until you fix it.

## Tasks

Any `- [ ]` line in any note (outside fenced code) appears in **Tasks**, grouped by **Overdue**, **Today**, **Next 7 days**, **Later**, **No date**, and (when ticked) **Done**.

- Filter by source: **All**, **Work**, **Meetings**, **Papers**, **AI checks**, **Thoughts**, or **No note**.
- Tick a box to finish it (`done:YYYY-MM-DD`). Hover or focus a task to give it a due date (`due:YYYY-MM-DD`). Click the source tag to open that note.
- Add tasks from Quick add (`Ctrl+N`), Today, or the box under any note.
- Every date box takes typing or the calendar button. Type `24 Dec`, `24/12`, `2026-12-24`, `today` or `tomorrow`, then press `Enter`. In numbers the day comes first. Without a year you get the one nearest to today.

## Work

Four columns: **Now**, **Next**, **Later**, **Done**. Drag a card, use its status menu, or press `←` / `→` while focused on its title. Moving to **Now** sets **Started**; moving to **Done** sets **Finished**. Click a title to edit **About**, **Area**, dates, notes, and tasks. **More → Remove work…** removes the item and the tasks in it.

## Papers and Zotero

![My papers and the Zotero collections](img/papers.png)

![Paper page](img/paper.png)

- The left tree lists **My papers** (papers with imported notes or a status) plus your Zotero library and group collections. Click the link icon on any paper or collection to open it in Zotero.
- Click **Check Zotero** whenever you want to refresh (no background timer). Copies of the same paper in Zotero (same DOI, or same title and year when one lacks a DOI) merge into one card.
- After a check, **New highlights** marks a paper with more to import. **Update all (N)** imports them for every marked paper in the list, one after another.
- Set **Planned**, **Reading**, or **Read** in one click, and add your own tags with **+ Tag**.
- Click **Import notes** or **Update notes** to pull highlights, comments, pictures, and Zotero tags into `Highlights/`. Your own **My notes**, **To do**, **Similar papers** (shown on both sides), and **References to explore** stay in the paper's Markdown file and are never touched by Zotero updates.
- Filter highlights by colour (edit colour meanings in **Settings**). Each highlight has **Make task**, **Add to explore**, and a page link (`p. 2 ↗`) to Zotero.
- If a figure says *No picture yet*, open the PDF in Zotero so it caches the image, then click **Update notes**.
- **More → Remove paper…** takes the paper, your notes on it and its highlights off your desk. Zotero is not changed.
- On narrow windows (under 1200 px), the paper page switches between **Highlights** and **My notes** tabs.

## Meetings, thoughts, and AI log

- **Meetings** and **Thoughts** open a list beside the Markdown editor. Meetings include **Date**, **With** (comma-separated names), and starter sections (**Notes**, **Decided**, **To do**).
- Away from the cursor line, the editor hides Markdown marks (`##`, `**`, `_`, backticks, `>`, link URLs) and formats `due:`/`done:` dates. Switch between **Write** and **Read** anytime.
- Put your cursor on a line and click **Make task** (`Ctrl+Shift+T`) to turn it into a task.
- Maths between `$…$`, `$$…$$`, `\(…\)` or `\[…\]` is drawn. In **Write** it shows as typed on the line your cursor is on. Money like `$5` and anything in code stays text.
- Edits save 600 ms after you stop typing, on leaving the field or screen, and on window close. Unsaved text stays in browser storage until written.
- Remove a meeting or thought from **More → Remove…** (asks once; refused while that note has unsaved words).
- **AI log** lists what agents wrote and changed, with **To check** boxes and **Undo** while the note is still as the agent left it.

## Older versions

![Older versions screen](img/older-versions.png)

Every overwrite or removal keeps the previous copy on this computer for **90 days** (up to 500 MB; the latest version of a removed note stays the full 90 days). Open **More → Older versions** on any note, or **Settings → Older versions** for all notes.

- Saves of one note close together (within ten minutes) show as one line, such as *3 versions*; click it to pick a time.
- Search finds words inside the kept versions, as well as titles, kinds and reasons.
- Preview, then click **Restore**. Restoring over an existing note keeps the current copy first.
- A removed meeting, thought, work item or paper comes back this way; a paper brings its highlights.

## On an Android phone

The phone app is a first version: a file (`.apk`) you install by hand, for Android 11 or later.

- **Start a new desk** makes an empty desk on the phone. It works without a network. It does **not** sync yet, and this desk cannot be joined with a desk on your computer later. Use it to try the app.
- The bar at the bottom has Today, Tasks, Papers and Work. **More** has the rest, with search and Settings.
- Android's Back button closes what is open, then goes back the way you came.
- What needs a computer is not there: checking Zotero, importing notes, agents and the Obsidian import. Highlights and pictures are shown.
- **There is no backup.** The notes are inside the app, where other apps cannot read them. They do not go into Google's backup of your phone. If you remove the app, clear its data or lose the phone, they are gone. When you set up a new phone directly from the old one, Android may copy them over.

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
