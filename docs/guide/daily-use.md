# Daily use

This page follows the left menu from top to bottom. For setup, see [Getting started](start.md); for sync, copies, conflicts, and older versions, see [Sync, copies, and safety](sync-and-safety.md).

On desktop and laptop computers, you can drag the hairline between sidebars and panes to resize them, or focus a border and use the arrow keys, `Home`, and `End`. Double-click any border to return it to its standard size. Press `Ctrl+B` (`Cmd+B` on macOS), click the sidebar button at the top of the left bar, or drag the left bar narrow to fold it to icons only. Sizes are remembered on this computer.

Each kind of thing has its own icon and quiet colour, the same everywhere: tasks, papers, work, drafts, meetings, calendar, thoughts and the AI log. A small icon next to a task shows where it comes from. A **!** before a date means it is overdue. **Settings → Look** has three looks: **Clear**, **Calm** (without tints) and **Plain** (without these colours).

## Menus and adding

- Every thought, meeting, draft, work item, paper and task has a **⋯** button (it shows when you point at the row), and the same menu on a right click. From the keyboard, use `Tab` to reach **⋯**, or press the menu key or `Shift+F10` on the row. It has what you can do with that row: rename, status, **Older versions**, a new one, and **Delete** at the end.
- In the left bar, point at **Tasks**, **Papers**, **Work**, **Drafts**, **Meetings** or **Thoughts** and press **+** to add one there; the cursor is already in its title. A right click on the name, or on the empty part of a list, offers the same. Papers come from Zotero, so their **+** takes you to your collections.
- **Delete** asks first, and the note can be brought back for 90 days under **Older versions**, or at once with **Undo**. Deleting the open note opens the one next to it.

## Today

![Today screen](img/today.png)

**Today** puts your day on one screen:

- **Add a task** at the top: type a line and press `Enter` to save a loose task to `Tasks.md`.
- **On your calendar**: today’s meetings, entries, drafts, and linked calendar events in order of time, plus tomorrow in one quiet line (hidden when nothing is scheduled).
- **Do now**: overdue tasks and tasks due in the next 7 days, plus **No date yet**.
- **Working on**: work in **Now**. **Coming up**: work in **Next**, then **Later**.
- **Papers**: papers marked **Reading** or **Planned**, plus **To explore** references.
- **AI did this** and **Latest meetings & thoughts**.

Long lists stay short; click **Show all** to expand one in place. If a file has broken properties or a duplicate ID, a warning appears at the top with **Show details**. Notebook never rewrites a broken file until you fix it.

## Tasks

Any `- [ ]` line in any note (outside fenced code) appears in **Tasks**, grouped by **Overdue**, **Today**, **Next 7 days**, **Later**, **No date**, and (when **Show completed** is ticked) **Done**.

- Filter by source: **All**, **Work**, **Meetings**, **Papers**, **AI checks**, **Thoughts**, **Drafts**, or **No note**.
- Tick a box to finish it (`done:YYYY-MM-DD`). Hover or focus a task to set a due date (`due:YYYY-MM-DD`). Click its source tag to open that note — or its file/line link on a draft edit.
- **Link a file** to a task (also an edit of a draft): **⋯ → Link a file…** on the task, or drop the file on it, or **Link a file…** in Quick add. The same box finds a paper, draft, work item or note on your desk. Give a line number if you want the file to open there.
  - A link is a small chip. Press it for **Open**, **Show in folder**, **Copy path** or **Remove link**. Code and text open inside Notebook, read only. Documents such as PDF, Word and pictures open in their usual program. Scripts, programs and other kinds are only shown in their folder, because notes can come from another computer or an AI agent.
  - In the note it is written in the task’s line, for example `- [ ] Fix the axis link:~/code/plot.py:40`. `~` is your home folder; spaces are written `%20`. Files on a server address (`\\server\…`) cannot be linked.
  - On another computer a file may be elsewhere. The chip then says **Not on this computer**: press **Find it…**. The answer stays on that computer, and is offered for other files from the same folder.
- **⋯ → Delete task** takes only that line out of its note. Press **Undo** in the message at the bottom, or `Ctrl+Z`, to bring it back.
- Every date box accepts typing or the calendar button. Type `24 Dec`, `24/12`, `2026-12-24`, `today`, or `tomorrow`, then press `Enter`. Numeric dates are day-first; without a year, Notebook picks the nearest one.

## Papers

![My papers and the Zotero collections](img/papers.png)

The left tree shows **My papers** (papers with imported notes, a status, or an AI request) plus your Zotero library and group collections. Click the external-link icon on any paper or collection to open it in Zotero.

- **Check Zotero** refreshes the Zotero view (no background timer). It appears on the Papers screen and on each paper page, beside the time of the last check. Copies of the same paper (same DOI, or same title and year when one lacks a DOI) merge into one card.
- On a computer, **All of Zotero** includes papers outside collections and in group libraries. Choose **Sort → Recently opened in Zotero** to see the newest PDF first. Copies share the latest time. Papers with no recorded time stay at the end. Older Zotero versions may lack these times.
- Press **Open in Zotero** to see papers with a PDF in a tab or a separate window. When Zotero is closed, you see its last saved tabs. Combine this with status and search in **My papers**, **All of Zotero** or a collection.
- Notebook remembers the sort and the filter. Reading times and tabs refresh when you choose either control, press **Check Zotero**, or return to the window with either on. If a paper was added in Zotero since the last check, Notebook tells you to press **Check Zotero** to include it.
- After a check, **New highlights** marks papers with more to import. **Update all (N)** reads Zotero once and updates every marked paper in the list.
- Set **Planned**, **Reading**, or **Read** in one click (click the chosen status again to clear it), in the list or on the paper. The chosen one is filled with its colour. Point at a row, or reach it with `Tab`, for **Update notes** and **Open in Zotero**.
- Type a Zotero tag in **Filter papers** to find it in **My papers**, **All of Zotero** or a collection.
- **Check Zotero** refreshes tags, related papers and the BibTeX entry. Use **Update notes** on an older import to keep these details on your desk and phone, even if the highlights are the same.
- On a paper’s page, add your own tags with **+ Tag**. Zotero tags appear quietly beside them under **From Zotero** (read only; press **+N more** when there are more than eight).
- **Import notes** / **Update notes** reads Zotero first, so one press pulls in highlights, comments, pictures, Zotero tags, related papers, and BibTeX. Your own **My notes**, **To do**, **Similar papers** (shown on both sides), and **References to explore** live in the paper's Markdown file and are never touched by Zotero updates.
- Under **Similar papers**, **Related in Zotero** lists papers linked in Zotero’s Related box so you can open them or press **Add to similar**. Below **References to explore**, **BibTeX** shows the citation entry with a **Copy** button.
- **Delete paper…** (in **⋯** on the row or paper page) removes the paper, your notes, and its highlights from your desk (recoverable for 90 days; Zotero is not changed).

### Paper page and highlight meanings

![Paper page highlights](img/paper.png)

- Filter highlights by colour. Zotero only stores colours; what they mean is up to you. Click **Edit meanings** next to the chips (or open **Settings → Zotero and highlight colours**). Leave a meaning empty to show the colour's name. Meanings are stored in `Highlights/legend.json`, so they sync across computers (the later change wins).
- Each highlight has **Make task**, **Add to explore**, and a page link (`p. 2 ↗`) to Zotero.
- If a figure says *No picture yet*, open the PDF in Zotero so it caches the image, then click **Update notes**.
- On windows narrower than 1200 px, the paper page switches between **Highlights** and **My notes** tabs.

### Summaries by AI

Each paper page has a **For AI** section with two tick boxes: **Summarise my notes** and **Read and summarise the full paper**.

- Ticking a box saves the request on the paper. The next AI agent that connects (with **Can read and change** or **Full access**) finds waiting requests via `list_ai_requests`, writes the summary to its own file under `Summaries/`, and clears the tick. Your **My notes** and `Highlights/` are never touched.
- Each summary is folded under its tick box: click its line to read it there, or **Open summary** to read it on its own. **Summaries** in the left bar lists all of them, the newest first; they are read only. If your notes or the paper change later, Notebook notes that the summary is out of date; tick again to request a new one (the old copy goes to local history).
- Full papers are converted to Markdown and figure images on this computer with **Docling** — the agent reads that output, never PDF pages as images. Once a paper has been converted on this computer, **Open paper text** opens the Markdown file in your usual program and **Show in folder** shows it with its pictures. The files are not synced, and your changes to them do not go into the desk. To set it up, open **Settings → Extras** (or press **Open Settings** under the tick box) and click **Install Docling** (downloads about 4 GB, uses about 8 GB, takes several minutes; it brings the installer `uv` along if you have none). Pages without text (scans) are read with OCR. The same place shows the version, removes Docling again, or takes one you installed yourself with **Choose program**. You can also set a **Linked PDF folder** for Zotero linked attachments.
- Start your AI agent and say “Do what is waiting for you in Notebook.” It needs no other explanation. Docling misreads some formulas, so check an equation against the PDF before you use it.
- Remember: any agent allowed to read can send what it reads to its AI provider.

### Graph

![Papers graph](img/graph.png)

Switch to the **Graph** (mind-map) tab in the top bar of **Papers** to see papers and tags as dots. Paper shapes show reading status, squares are tags, and the thicker coloured lines join similar papers.

- Drag the background to pan, scroll to zoom, or use **+**, **−**, and **Fit**. Drag a dot to move it while you work.
- Point at a dot to light up its neighbours. Paper titles appear as you zoom in.
- Click a paper to open it. Click a tag to show only its papers; click **Tag: … ×** to clear it.
- Search by title, author, year, or tag, and filter by status. Untick **Zotero tags** to show only your own tags.
- **Show in graph** (the mind-map symbol on a paper page) centres the graph on that paper.
- **As a list** shows the exact same links as a plain list for keyboards and screen readers.

## Work

Four columns: **Now**, **Next**, **Later**, and **Done**. Drag a card, use its status menu, or press `←` / `→` while focused on its title. Moving to **Now** sets **Started**; moving to **Done** sets **Finished**. Click a title to edit **About**, **Area**, dates, notes, and tasks. **Delete work…** (in **⋯** on the card or item) removes the item and its tasks.

### What belongs to a work item

A work item can gather things that live elsewhere: tasks, papers, drafts, meetings, thoughts, other work items and files of your computer. Nothing moves, and taking something out never deletes it.

- On the work item, **Belongs to this work → Add…** finds open tasks and notes as you type, or **Choose a file…**. The box stays open, so you can add several. Press **Done** when you have them all.
- Or start from the thing itself: **Add to work…** in the **⋯** menu of a task, paper, draft, meeting or thought. Tick the work items it belongs to, or type a new one.
- What belongs shows a small label with the work’s title wherever it is listed. Press it to open the work item. On a task it is the task’s link to that work, with **Open** and **Remove link**.
- To take something out, press it under **Belongs to this work** (a task: **⋯**) and choose **Remove from this work**, or untick the work under **Add to work…**. A note you have deleted shows as **Not on this desk** and can be removed the same way.
- The task count of a work item includes the tasks from elsewhere that belong to it.

### Graph of the work

**Graph** on a work item (also in its **⋯** on the board) puts it in the middle. Around it are its tasks, papers, files, drafts and notes, and behind those what they are linked to: above all the other work items that use the same paper or file.

- **Click** anything (on a phone, tap) to read its links at the side. Each link is a button. **Open** opens the thing itself (with the **←** back button to return to the same dot in the middle); a second click on the dot does the same. A file opens by the same rules as a file linked to a task.
- **Show its links** puts that thing in the middle, so you can go from a paper to the next work item. **←** returns to where you were.
- The **Graph** (mind-map) tab in the top bar of **Work** shows all work items and what connects them. What hangs on one work item only is quieter; papers and notes that belong to no work are left out.
- Show only **Tasks**, **Papers**, **Files**, **Drafts** or **Notes** beside the work items. **Done tasks** and **Finished work** are off at first.
- Each kind has its own shape; the row under the graph names them. **As a list** has the same links for the keyboard and screen readers.

## Drafts

![Draft page](img/drafts.png)

Use **Drafts** to track papers, reports, thesis chapters, or slides you write in LaTeX. Click **+** (**New draft**) to start one.

- **Metadata:** open **Details** under the draft title to set **Kind** (Paper, Report, Thesis, Slides, Other), **Status** (Writing, In review, Submitted, Done), **Where it goes**, **Due**, and an optional linked **Work item**.
- **Folder:** click **Choose folder** and pick your LaTeX folder. Your files stay there — edit them here or in your own editor, and click **Open folder** to jump to them. The path is remembered on this computer only; on your other devices the draft has its PDF instead (next point), and notes, edits and kept versions work as usual.
- **On your other devices (PDF only):** sync brings the draft's newest PDF to your other computers and your phone. The LaTeX files stay on the computer with the folder. There, the list tags the draft **PDF only**, and the page says **PDF only on this device**, whose PDF it is and from when. Read it, select words and press **Add edit** or **Add to notes**, or press **Add edit on this page** (for a scan, or a remark about the whole page). On a phone, press **Read PDF** at the top of the draft. Sync, and the edit is on your computer: click its page there and the words are marked, on another page if they have moved. If they are gone, Notebook says **These words have changed since**. When storage is connected, the computer with the folder says under the PDF tab what your other devices get: **Other devices get this PDF**, with its time or **with the next sync**, or that they have a newer PDF, and whose. A PDF that is over 50 MB or not complete is not sent. If you have the folder on a second computer too, press **Choose folder** there. With no PDF yet, make it on the computer with the folder, then sync both.
- **Edits and notes:** drag the borders to resize edits against the PDF or edits against notes. Add what needs changing, optionally tied to a file and line. In the **Files** tab, click a line number to write an edit about that line. Edits are tasks, so they also appear under **Tasks** with a link back to the line.
- **Quote the draft:** select text in **PDF** or **Files**, then choose **Add edit**, **Add to notes**, or **Copy**. Type what to change when adding an edit. Its link opens the file or PDF and marks the quote. Use **Read** in Notes to follow a quote link. With the reader focused, select text with **Shift + arrow keys**, then press **Shift+F10** to reach the selection buttons.
- **From the PDF to the LaTeX:** hold `Ctrl` (`Cmd` on a Mac) and click a word in the PDF. **Files** opens at the line that made it, with the word marked. You can also right-click the page, or select words, and choose **Show LaTeX**. From the separate window, the main window comes to the front. A PDF made before version 0.4 has to be made once more. A PDF you made elsewhere needs its `.synctex.gz` file next to it. The table of contents and the list of references are written by LaTeX itself, so they have no line of yours. Kept versions and other marked-up PDFs do not offer this. If the PDF changes while you click, try the word again on the new page.
- **Change a file:** in **Files**, press **Edit**, double-click a line, or press `Enter`. **Save** (`Ctrl+S`) writes the file; **Cancel** drops what you typed, after asking. Words you have not saved stay on this computer when you go elsewhere or close the app, and a bar at the top reminds you. If another program (Overleaf, VS Code) changed the file meanwhile, nothing is overwritten: copy your text, load the file again, and put your words in. **Make PDF** uses the saved files. **Open in my editor** opens the file in your usual program instead.
- **Changing folders:** copy any edits you still want before linking a different folder. Make the PDF again in the new folder. A file with the same name there can belong to a different paper.
- **Before a large edit**, press **Keep a version**. You can open that copy in **Versions** and copy lines back into the current file. **Older versions** lists notes. It leaves out files in your LaTeX folder.
- **Bring in PDF comments:** press **Take in comments from this PDF**, or **Choose PDF for comments** to open another marked-up PDF. Tick **Add edit**, **Add to notes**, or both, then press **Take in selected**. You can repeat this without adding duplicates. A chosen PDF has a local copy for reopening its links on this computer.
- **Cite a paper:** press **Add reference** in Edits or Notes. Search the papers on your desk, choose a paper, and optionally choose one of its highlights. The reference includes the citation key when available and opens the paper in Notebook.
- **PDF and Make PDF:** pick **Main file** and the LaTeX program (`pdflatex`, `xelatex`, or `lualatex`), then click **Make PDF** (needs LaTeX, see the next point). Your own build files stay untouched, and problems are listed with file and line links. If the PDF is newer in your folder, Notebook shows that one unless you pick it explicitly.
- **Install LaTeX:** without LaTeX on this computer, the draft says so and has an **Install LaTeX** button; **Settings → Extras** has the same. It installs **TinyTeX**, a small LaTeX (74 MB to download and about 290 MB on the disk on Windows, less on Linux and a Mac; takes about a minute). No administrator rights are needed, and you can go on working. A LaTeX of your own (TeX Live, MiKTeX, TinyTeX) is always used first. If it lacks a part, **Settings → Extras** names it: MiKTeX needs Perl for `latexmk`, and `synctex` is what `Ctrl`+click uses. When a PDF fails because a LaTeX package is missing, press **Install** beside the problem, then **Make PDF** again. This works with the LaTeX that Notebook installed; with your own, add the package there. **Remove LaTeX** waits until no PDF is being made with it.
- **Large PDF & second window:** press **Full screen** (`F`, `Esc` to leave) to fill the screen with the PDF while keeping your page and zoom, or press **New window** to open the PDF in its own window (for example on a second screen). That window updates automatically after **Make PDF** at the same page and also works for a kept version’s PDF. Use **Fit width**, **Fit page**, `Ctrl+wheel`, `Ctrl+` / `Ctrl-` / `Ctrl+0`, and `PageUp` / `PageDown` to read.
- **Security note:** on Linux with `bubblewrap` installed, LaTeX is walled off so it can read only your draft folder and TeX installation. Elsewhere, the page warns you that an untrusted `.tex` file could read other files, and only you (not an AI agent) can press **Make PDF**.
- **Versions:** click **Keep a version** to copy the `.tex`, `.bib`, `.sty`, `.cls`, and `.bst` files plus the PDF into `Drafts/versions/` in your desk (up to 50 MB). Kept versions sync and never change; open one or compare the text of two. **Remove** takes one off your desk; its files stay in the app's history folder for 90 days, if there is room (you are asked again if not).
- **AI agents:** with **Can read and change** access, agents can list drafts, read notes/edits/files, make exact text replacements, tick edits done, and run **Make PDF** (when walled off). With **Full access**, they can also add and update drafts, link a folder inside your home folder (never a hidden one), set its main files, and keep a version. Changes to the draft note can be undone in **AI log**, and changes to its files while the same folder stays linked; a linked folder, the chosen files and kept versions you change on the draft itself.
- **Delete draft…** (in **⋯** on the row or draft) removes the draft note, its notes, and its edits from your desk. Your LaTeX folder and kept versions stay.

## Find words

Press `Ctrl+F` (`Cmd+F` on a Mac), or the magnifier button, in a draft’s file, a PDF or a note. Selected words are filled in. Every match is marked, the current one more strongly, and the bar says which one it is (“3 of 17”).

- `Enter` or `F3` goes to the next match, with `Shift` to the previous one. `Esc` closes the bar and leaves you at the match. **Aa** makes capitals count.
- **Replace** and **Replace all** are there while you change a file or write a note. `Ctrl+Z` brings back what **Replace all** changed, in one step. A draft’s file is still only saved with **Save**.
- **All files** (in a draft’s **Files**) lists the lines of all its text files that have the words, up to 200. Click one to go there. It looks in the files as they are saved.
- In a PDF you can find a phrase across lines and pages. A word split at a line end can match with or without the hyphen. A scan needs a text layer for Find to work.
- On screens without such a text, `Ctrl+F` opens the search of the whole app, like `Ctrl+K`: notes, tasks, papers, drafts, draft files and files linked from tasks by name. From the find bar, press `Ctrl+F` once more to search the whole app for the same words.

## Meetings and thoughts

**Meetings** and **Thoughts** open a list beside the Markdown editor. Meetings add **Date**, **Time**, **Place**, **With** (comma-separated names), **Repeat**, and starter headings (**Notes**, **Decided**, **To do**).

- **Repeating meetings**: choose how often a meeting repeats (every day, every weekday, every week, every 2 weeks, every month, or every year) and optionally when it ends. Later dates are worked out automatically without creating empty files. Under **Upcoming dates**, press **Write notes** on a date to create its own note, **Leave out** to skip a single date, or **Stop repeating** to end future dates while keeping notes you already wrote. Removing a repeating meeting removes future dates and keeps written notes; removing the note of one date leaves that date out. Date, time and place on the first note change the whole series; dates with their own notes stay as they are.
- In **Write**, Markdown marks (`##`, `**`, `_`, backticks, `>`, link URLs) hide away from your cursor line, and `due:`/`done:` dates stay readable. Switch between **Write** and **Read** anytime.
- Maths between `$…$`, `$$…$$`, `\(…\)`, or `\[…\]` is rendered; in **Write**, the cursor line shows the raw syntax. Prices like `$5` and code stay plain text.
- Put your cursor on a line and press **Make task** (`Ctrl+Shift+T`) to turn it into a task.
- Edits save 600 ms after you stop typing, on leaving the field or screen, and on window close. Unsaved text stays in window storage until written to disk.
- Delete any meeting, thought, work item, paper, or draft from its **⋯** menu. Deleting asks once and refuses while that note has unsaved text.

## Calendar

**Calendar** (`Ctrl+0`) shows your meetings, plain calendar entries, tasks and drafts by due date, and linked Google or Outlook calendars in **Month**, **Week**, or **List** view.

- Click a day, an hour, or **+** (**New**) to add a **Meeting**, **Task**, or **Entry** (your last choice is remembered). Use the arrow keys in Month view to move between days and `Enter` to add on that day.
- What you type in **New** stays until you save it or empty it. Changes to an entry that you did not save are offered when you open it again.
- Your other computers and your phone need Notebook 1.2.0 for the calendar; an older one shows plain entries among its meetings.
- Tick or untick kinds and linked calendars at the top to filter what is shown (remembered on this device).
- Click any entry to open its note, **Write notes** on a repeating date, **Leave out this date**, **Add task**, edit, delete, or send it to **Google** or **Outlook**. Click a task to tick it done, move its due date, open it where it is, or **Plan a time** for it. For repeating entries, Outlook on the web takes no repeat, so choose **Save as calendar file…** and open the `.ics` file in Outlook.
- **Add to calendar…** appears in the **⋯** menu of tasks, work items, papers, drafts, thoughts, and meetings, and in `Ctrl+K`. Entries created this way link back to the item they came from.
- **Google and Outlook calendars**: add a calendar in **Settings → Calendars** on your computer using its private iCalendar link (read only; no sign-in needed). On Google: *Settings of that calendar → Integrate calendar → Secret address in iCal format*. On Outlook: *Settings → Calendar → Shared calendars → Publish a calendar → ICS link*. Anyone with the link can read that calendar, and a university or workplace may have switched private links off. The link stays on that computer and is never shown again; events sync to your other devices and phone.
- Linked calendar events update when Notebook opens, every 30 minutes while it is open, and on **Refresh** — so changes come with a delay of up to 30 minutes, and Google or Outlook may add their own delay. Click a linked event and press **Make meeting notes** or **Make task** to turn it into a meeting note or a task on that day.

## Reminders

Each device reminds by itself from the desk it holds — there is no server, no account, and nothing is sent anywhere. Because of that, a computer that is turned off says nothing, and a phone only knows what it last synced.

- **Turn on once**: the first time you have a timed event or a due task, **Today** shows a single quiet line: **Reminders for meetings and due tasks? Turn on · Not now**. Choosing **Not now** leaves them off and does not ask again. You can change everything later in **Settings → Reminders**, separately on each device.
- **Timed items**: choose how early to be reminded before meetings, calendar entries, and (optionally) linked calendar events — at start time, 5, 10, 15, 30, or 60 minutes, or 1 day before. A left-out date, a done task, or a cancelled event gives no reminder.
- **Morning summary**: optionally get one message each morning (at a time you pick) with tasks and drafts due that day, overdue items, and whole-day events. Days without any send nothing.
- **Show one now**: sends a sample notification immediately so you can check that system notifications are allowed. Clicking a reminder opens its calendar entry, note, or **Today**.
- **On computers**: Notebook must be running to show reminders. Turn on **Keep running in the background** in **Settings → Reminders** so closing the window hides Notebook in the system tray (with **Open**, **Sync**, and **Quit**). On Linux desktops without a tray icon, Notebook still runs in the background; open Notebook again from your apps menu to bring the window back, and press `Ctrl+Q` (`Cmd+Q` on macOS) to quit. Turn on **Start with this computer** to launch Notebook hidden when you sign in. If a reminder came while your computer slept, it shows on waking if the meeting has not ended yet.
- **On a phone**: Notebook hands the next 30 days of reminders to Android whenever your desk changes or syncs, so reminders still fire while the app is closed or after a restart.

### Pictures, clips and links

On a computer, paste a screenshot or file into a note, drop a file there, or press **Add picture or file**. Click a picture to see it at full size. Clips have playback controls. For other files, use **Show in folder**. PDFs also have **Open**.

Paste a web address to make a link. Select words before pasting to make those words the link. In **Write**, hold Ctrl (Cmd on a Mac) while clicking. In **Read**, click the link to open it in your browser.

Pictures can be up to 25 MB and other files up to 200 MB. Files of 50 MB or more make sync slow. Attachments travel with desk copies and sync. On the phone, you can view pictures that are already attached.

**Settings → Pictures and files** shows the size of files your notes no longer use. **Move unused files to bin** moves them to your computer’s bin. If a note or task on another computer still uses one, sync brings it back.

## AI log

**AI log** lists what AI agents wrote and changed, with **To check** boxes and an **Undo** button for each agent change while the file is still as the agent left it.

In **Settings → AI agents**, you can also switch on **Full access** so agents can remove notes and tasks, edit every note, and add drafts with their folders. Anything they remove is kept in **Older versions**, and one **Undo** in **AI log** brings all its files back while still as the agent left it. **Full access** stays on until you change it — switch back when the job is done. Even with **Full access**, only you can change settings (including this switch), connect or change storage, approve sync removals, solve sync conflicts, restore older versions, or undo changes.

## Undo and redo

`Ctrl+Z` takes back what you did with a click, one step at a time: a tag, a status, a date, a tick, a link, a new or deleted task, a reference, or a deleted note. `Ctrl+Shift+Z` or `Ctrl+Y` does it again. **Undo** and **Redo** are also commands in `Ctrl+K`, and after you remove something, the message at the bottom has an **Undo** button.

- Words you typed since then stay. If the same place has changed since, Notebook says so and changes nothing; the old text is in **Older versions**.
- In a text field or an editor, `Ctrl+Z` takes back typing, as everywhere.
- Notebook remembers the last 100 steps until you close it or open another desk. New notes, imports, syncs, settings and changes by AI agents are not among them. Agents’ changes have their own **Undo** in **AI log**.

## Keyboard shortcuts

| Keys (macOS: `Cmd`) | Action |
| --- | --- |
| `Ctrl+K` | Search notes, tasks and draft files, and run commands (`Check Zotero`, `Sync now`) |
| `Ctrl+F` | Find in the open file, PDF or note. Pressed again, or where there is nothing to find in: the same search as `Ctrl+K` |
| `Enter` or `F3` / `Shift+Enter` or `Shift+F3` | Next / previous match, while the find bar is open |
| `Ctrl+N` | Quick add (Task, Thought, Meeting, Work, Entry; `Enter` saves, `Ctrl+Enter` saves a Thought) |
| `Ctrl+1` … `Ctrl+9`, `Ctrl+0` | Switch screens: 1 Today, 2 Tasks, 3 Papers, 4 Work, 5 Drafts, 6 Meetings, 7 Thoughts, 8 AI log, 9 Summaries, 0 Calendar |
| `Ctrl+,` | Open Settings |
| `Ctrl+B` | Fold or expand the left sidebar (desktop) |
| `Ctrl+Shift+T` | Turn the current editor line into a task |
| `Shift+F10` or the menu key | Open the menu of the focused row |
| `Ctrl+Z` | Undo the last thing done with a click. While you type: undo typing |
| `Ctrl+Shift+Z` or `Ctrl+Y` | Redo |
| `Ctrl`+click | In a draft PDF: open the LaTeX of that word |
| `Ctrl+S` | Save the LaTeX file you are changing |
| `F` / `Esc` | Toggle full screen on a draft PDF / leave full screen |
| `PageUp` / `PageDown` | Previous / next page in a draft PDF |
| `Ctrl+` / `Ctrl-` / `Ctrl+0` | Zoom in, zoom out, or fit width in a draft PDF |
| `↑` / `↓` | Move between rows in lists, tasks, and the Zotero collection tree; resize a horizontal pane border |
| `←` / `→` | Move a focused Work card between columns; open/close a Zotero collection; resize a vertical pane border |
| `Esc` | Close the find bar or a dialog, leave PDF full screen, or clear a filter box |
