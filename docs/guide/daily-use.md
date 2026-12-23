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
- Click **Check Zotero** whenever you want to refresh (no background timer). It is on the Papers screen and on each paper page, with the time of the last check. Copies of the same paper in Zotero (same DOI, or same title and year when one lacks a DOI) merge into one card.
- After a check, **New highlights** marks a paper with more to import. **Update all (N)** reads Zotero once, then imports them for every marked paper in the list.
- Set **Planned**, **Reading**, or **Read** in one click, and add your own tags with **+ Tag**.
- Click **Import notes** or **Update notes** to pull highlights, comments, pictures, and Zotero tags into `Highlights/`. It reads Zotero first, so one press is enough, and then says what changed. If Zotero cannot be read, it says so and nothing changes. Your own **My notes**, **To do**, **Similar papers** (shown on both sides), and **References to explore** stay in the paper's Markdown file and are never touched by Zotero updates.
- Filter highlights by colour. Zotero only stores colours; what they mean is up to you: **Edit meanings** next to the chips, or **Settings**. A meaning belongs to your desk, so it is the same on all your computers (the later change wins). Leave one empty to show the colour’s name. Each highlight has **Make task**, **Add to explore**, and a page link (`p. 2 ↗`) to Zotero.
- If a figure says *No picture yet*, open the PDF in Zotero so it caches the image, then click **Update notes**.
- **More → Remove paper…** takes the paper, your notes on it and its highlights off your desk. Zotero is not changed.
- On narrow windows (under 1200 px), the paper page switches between **Highlights** and **My notes** tabs.

## Graph

**Papers → Graph** draws the papers on your desk: round dots are papers (the shape shows the status), squares are tags, and the thicker coloured lines join similar papers.

- Drag the background to move around, scroll to zoom, or use **+**, **−** and **Fit**. Drag a dot to move it.
- Point at a dot to light up what it is linked to. Paper names appear when you zoom in.
- Click a paper to open it. Click a tag to see only its papers; click **Tag: … ×** to see all again.
- Search by title, author, year or tag, and filter by status. Untick **Zotero tags** to see only your own tags.
- **Show in graph** on a paper page puts that paper in the middle.
- **As a list** shows the same links in words, for the keyboard and screen readers.
- Dots stay where they are while you work. They are arranged afresh when you restart the app.

## Drafts

For the papers and reports you write in LaTeX. **Drafts** lists them by status; **New draft** adds one.

- **Folder:** press **Choose folder** and pick the folder with the LaTeX files. Your files stay there; you write in your own editor, and **Open folder** takes you to them. The folder is remembered on this computer only. On another computer the page says **Not on this computer**; notes, edits and kept versions still work.
- **Edits:** type what needs changing, and pick a file and line if you like. In **Files**, press a line number to write an edit about that line. Edits are tasks, so they also show under **Tasks**, with the place as a link.
- **Make PDF** needs `latexmk` (it comes with TeX Live, MacTeX and MiKTeX). Your own build files are not touched. Problems are listed with file and line.
- **Keep a version** copies the LaTeX files and the PDF into your desk, at most 50 MB. Kept versions never change. Open one, or compare the text of two. **Remove** takes one off your desk; its files stay in the app's history folder for 90 days. If it is too large for that, you are asked again first. **Older versions** lists notes only, not these files.

On Linux with `bubblewrap` installed, LaTeX is walled off: it can read only your draft's folder and the TeX installation. Elsewhere the page warns you, because a LaTeX file you did not write could read your files; there, only you can press **Make PDF**, not an AI agent.

With **Can read and change**, an AI agent can read a draft, do its open edits, make the PDF, tick them and write to the AI log. **Undo** in the AI log puts a file back while nothing else has changed it. An agent cannot choose or change the folder.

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

- **Bring in a copy** puts the desk from your computer on the phone. On the computer: **Settings → Save a copy**. Send the ZIP to the phone (OneDrive, Google Drive, mail, a cable), then choose it here, or share it to Notebook from the other app.
- **Start a new desk** makes an empty desk on the phone. Two desks cannot be joined later: if you have one on your computer, bring in a copy of that.
- The phone does **not** sync yet. Carry changes over with a copy, in both directions, as often as you like: see [Storage and copies](#storage-and-copies).
- The bar at the bottom has Today, Tasks, Papers and Work. **More** has the rest, with search and Settings.
- Android's Back button closes what is open, then goes back the way you came.
- **Graph:** drag to move, two fingers to zoom. Tap a dot to see its name and links, tap it again to open it.
- **Drafts** shows edits, notes and kept versions with their PDF. The LaTeX files and **Make PDF** are on the computer.
- What needs a computer is not there: checking Zotero, importing notes, agents, Docling and the Obsidian import. Highlights and pictures are shown.
- **There is no backup** unless you make one: **Settings → Save a copy**. The notes are inside the app, where other apps cannot read them. They do not go into Google's backup of your phone. If you remove the app, clear its data or lose the phone, they are gone. When you set up a new phone directly from the old one, Android may copy them over.

## Keyboard shortcuts

| Keys (macOS: `Cmd`) | Action |
| --- | --- |
| `Ctrl+K` | Search notes and run commands (`Check Zotero`, `Sync now`) |
| `Ctrl+N` | Quick add (Task, Thought, Meeting, Work; `Enter` saves, `Ctrl+Enter` saves a Thought) |
| `Ctrl+1` … `Ctrl+8` | Switch screens (Today, Tasks, Papers, Work, Meetings, Thoughts, AI log, Drafts) |
| `Ctrl+,` | Open Settings |
| `Ctrl+Shift+T` | Turn the current editor line into a task |
| `↑` / `↓` | Move between rows in lists, tasks, and the collection tree |
| `←` / `→` | Move a focused Work card between columns; open/close a Zotero collection |
| `Esc` | Close a dialog or clear a filter box |

### Ask AI to read a paper

On a paper, use **For AI** to request a summary of your notes or the full paper. The request waits until an agent connects and finishes it. Summaries appear on the paper and can be requested again. For full papers, install Docling in **Settings → Full paper reading**. It needs several GB of downloads and reads PDFs on this computer. An agent with reading access can send what it reads to its AI provider.

## Storage and copies

In Settings, choose **When to sync**. Automatic sends changes as you work. **Only when I press Sync** waits until you press Sync in the sidebar. The sidebar counts local files waiting to sync. During a first upload you can keep working. The sidebar shows how many files have synced. Agents cannot start a manual sync.

If enabled in your build, sign in to Google Drive, choose a Notebook folder or make a new one, and review the preview before connecting.

**Save a copy** writes the whole desk to one ZIP file. **Bring in a copy** first shows what will come in, then joins it with your desk:

- Changed only in the copy: the copy's words come in. The old ones go to **Older versions**.
- Changed only here, or the copy is an old one: nothing happens to your note.
- Changed on both sides: your note keeps its name, and the one from the copy is saved beside it as a conflict.
- Removed here: it stays removed, unless it was changed on the other side since.
- Removed in the copy: it stays here. Remove it here too if you want it gone.

Choose a new location for a ZIP during first run. If you already have a desk open, only copies of that desk can be brought in.
