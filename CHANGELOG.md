# Changelog

All notable changes to Notebook are listed here.

## 1.3.0 — 2026-12-26

### Added

- **Reminders**: each device reminds by itself from the desk it holds (no server, no account, nothing sent). Get notifications before timed meetings, calendar entries, and optionally linked calendar events (at start time, 5, 10, 15, 30, 60 minutes, or 1 day before), plus an optional morning summary of due and overdue tasks, drafts, and whole-day events. Clicking a reminder opens its calendar entry, note, or **Today**. On the phone they also come with the app closed; Android asks once whether Notebook may show them.
- **Settings → Reminders** and a one-time quiet prompt on **Today** (**Turn on** · **Not now**), with **Show one now** to test system notifications.
- **Keep running in the background and Start with this computer (computers)**: optionally hide Notebook in the system tray (**Open**, **Sync**, **Quit**) when closing the window, and launch hidden on sign-in (`Ctrl+Q` / `Cmd+Q` or **Quit** really quits and waits for a running sync). Reminders missed while the computer slept show on waking if the meeting has not ended.

### Changed

- **Pages use the whole window on computers**: Today (three columns from 1700 px), Tasks, Drafts, AI log, Settings, Calendar’s list, Papers, Sync conflicts, Merge, Summaries, and open work items, meetings and thoughts now use the full window width side by side instead of stopping at a narrow column on the left. Open notes place properties, series dates, tasks and linked items beside the text while keeping lines readable; on ultrawide screens (above about 2600 px) pages stop at a comfortable width and stay centred.
- Meeting start and end time fields now have room to show full times (such as `10:00 AM`) without cutting them off.

### Fixed

- **Sync brings the phone’s changes also when they are still on their way.** What the phone sent takes a minute or two through the cloud. After you press **Sync** on a computer, it goes on looking for the phone’s file for 90 seconds, in the background, and takes it in by itself. Pressing **Sync** again always looks into the file once more, also within a minute.
- **Large files are announced.** When a sync moves 20 MB or more, Notebook says so: they can take a few minutes, or another **Sync**, to reach your other devices.

## 1.2.0 — 2026-12-26

### Added

- **Calendar** (`Ctrl+0`): Month, Week (with side-by-side overlaps, whole-day strip, and a line for now), and List views showing meetings, plain calendar entries, tasks and drafts by due date, and linked Google or Outlook calendars. Works by keyboard and on a phone at 360 px.
- **Make meetings and tasks from Calendar**: click a day, an hour, or **New** (or press `Enter` on a day) to add a **Meeting**, **Task**, or **Entry**; tick or reschedule tasks and **Plan a time** from a task popover, **Make task** from a linked calendar event, or **Add task** straight into a meeting’s **To do**.
- **Repeating meetings**: set start and end times, place, and repeat rules on meetings and calendar entries. Upcoming dates can have notes written individually (**Write notes**), be skipped (**Leave out**), or stopped (**Stop repeating**) while keeping written notes.
- **Google and Outlook calendars**: connect read-only calendars by their private iCalendar link in **Settings → Calendars** (no sign-in needed). Events refresh every 30 minutes (Google or Outlook may add their own delay) and sync to your other devices and phone.
- **Send to Google or Outlook**: open any meeting or entry prefilled in Google Calendar or Outlook on the web, or save a repeating entry as an `.ics` file for Outlook.
- **Add to calendar…**: available from the menus of tasks, work items, papers, drafts, thoughts, and meetings, from `Ctrl+K`, and as **Entry** in Quick add (`Ctrl+N`).
- **Today**: a new **On your calendar** section shows today’s schedule in order of time and tomorrow in one quiet line.
- **Merge…** in a sync conflict: one note made of both versions, beside keeping one of them or both. Lines that only one side has are marked and can be left out; where a property differs you choose.
- Phone sync through three files says when the phone’s file cannot be read, and the phone says how many changes wait for a computer.

Your other computers and your phone need 1.2.0 for the calendar; an older Notebook shows plain calendar entries among its meetings.

### Changed

- **Symbols in top bars and notes (all devices)**: top-bar add buttons show **+** (with tooltip and shortcut on computers), back buttons show **←** before the title on every sub-page, note action menus use **⋯** as rows do, and **List** / **Board**, **Graph**, and **Show in graph** use list and mind-map symbols (Calendar’s **Month**, **Week**, and **List** keep their words). Full names stay for screen readers and tooltips.
- **Close (`×`) on messages and banners**: dismiss any toast message (without losing **Undo** by `Ctrl+Z` or saved words) or status banner (it comes back when its text changes or the same problem comes again; conflicts stay reachable in Settings and the phone menu).
- **Phone bottom bar and messages**: the bottom bar stays visible when **More** is open, with the sheet rising above it holding only the extra screens, search, sync, and settings (press **More** again, Back, or the shaded page to close without losing scroll or typed words). Toast messages on a phone are smaller and appear at the top under the top bar so they never cover the bottom bar, the sheet, or **Sync**.

### Fixed

- Sync waits for a note being replaced on another computer, tells you which files have yet to arrive and leaves the phone’s files alone when it cannot reach one.
- After **Disconnect**, Settings shows at once that no storage is connected, so the phone’s files can be chosen again.
- **Edit meanings** next to a paper’s highlight colours now stays inside the frame on narrow phone screens, including at 1.3× text size.
- Sync no longer stops with “ENOENT: no such file or directory” on Linux. Ubuntu’s OneDrive folder can go on listing an old version that was moved to the storage’s trash; such names are now left out. When another device has just replaced a note and it has not arrived whole yet, sync waits and looks again by itself.
- **Changes from an Android phone arrive again.** OneDrive on Android can leave the end of an older, longer file behind a new, shorter one. Computers took the phone’s file for damaged and waited without saying so. They now read the new part. One updated computer is enough; nothing on the phone was lost.

## 1.0.0 — 2026-12-25

### Added

- **Full access for AI agents** in **Settings → AI agents** (not offered on first run): lets agents also remove notes and tasks, edit every note, update tasks, meetings and papers, and add drafts with their folders (inside your home folder, never hidden) and keep draft versions. Everything removed is kept in **Older versions** and can be undone in **AI log**. Stays on until you switch back; settings, storage, sync approvals, conflicts, restoring older versions and undo stay user-only.
- **Drafts on your other devices:** the newest PDF of each draft now comes with the desk. **PDFs of drafts start to sync** to your storage and your phone's files; the LaTeX files stay on their computer. A PDF over 50 MB is not sent.
- A device without the LaTeX folder says **PDF only on this device**, and the list of drafts tags it. There you can read the PDF and add edits from selected words, also by touch on the phone, or about a whole page with **Add edit on this page**.
- An edit whose words have moved to another page opens there. If they are gone, Notebook says so.

### Changed

- Today, Papers and Settings open faster on Android, especially with many highlights and pictures.

### Fixed

- Sync with OneDrive through the Linux file manager no longer stops with “EXDEV: cross-device link not permitted” when an early version left an unfinished folder in the storage’s trash.

## 0.5.1 — 2026-12-25

### Added

- **Summaries** in the left bar lists what AI agents summed up, for all papers, with the paper one click away. Search opens a summary there too. `Ctrl+9` goes to it.
- **Open paper text** and **Show in folder** on a paper open the Markdown file, and the folder with its pictures, that Docling made of the PDF.
- **Undo** and **Redo** for what you do with a click: tags, status, dates, ticks, links, references, and deleted tasks and notes. Press `Ctrl+Z`, and `Ctrl+Shift+Z` or `Ctrl+Y`, or use the commands in `Ctrl+K`. After you remove something, the message at the bottom has an **Undo** button. Words you typed since then stay.
- On a paper’s page: Zotero tags beside your own, **Related in Zotero** under Similar papers (open or **Add to similar**), and **BibTeX** with **Copy**. **Update notes** keeps them on your desk and phone. The filter of the paper lists finds Zotero tags too.

### Changed

- Summaries on a paper are folded away until you click them, and **Open summary** opens each one on its own.

## 0.5.0 — 2026-12-25

### Added

- **Open in Zotero on Android** copies the paper title and opens Zotero so you can paste it into search.
- **Android with a OneDrive client ID**: the app can go online, for the storage you sign in to and nothing else. It reaches only Microsoft's addresses for signing in and for files. You sign in in the phone's browser, and the sign-in is kept encrypted with a key that never leaves the phone.
- **OneDrive sync on Android** (when built with `VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID`): PKCE sign-in without MSAL (survives Android stopping the app while the browser is open), working with both university/work (OneDrive for Business) and personal accounts using `Files.ReadWrite` only.
- **Direct OneDrive sign-in → Open your synced desk**: automatically finds OneDrive folders holding a `desk.json` and offers them first, previews note count and total size before downloading, and downloads with progress, cancel, and resume from where it stopped.
- **Phone Settings → Sync**: sync state, **Sync now**, **Automatic** or **Only when I press Sync**, **Sign out**, and **Check every file**. Automatic mode syncs when you open or return to the app, shortly after changes, and when you leave it (never on a background timer; quiet when offline and retries when back online). A phone with an existing desk from a copy connects cleanly when the desk ID matches and never mixes two different desks.
- **Sync an Android phone without a sign-in**: for universities that allow no app of ours in OneDrive. **Settings → Sync → Set up a phone** on a computer keeps three files beside your desk's storage, the phone reads and writes them through the cloud's own app. Changes, renames and removals go both ways, with any number of computers and one phone. Works with a synced folder, OneDrive and Google Drive. You choose the files once in Android’s own file window. The standard Android app asks for no permission at all, not even the network; only builds with a OneDrive client ID have it.
- **Thumb-friendly conflicts and removal approvals** on narrow screens, in light, dark, and all three looks.

### Fixed

- The menu of a file or note linked to a task opened in the corner of the window. It now opens beside what you clicked.
- On a phone, a note changed on both sides, or a copy brought in with other words, stopped with an error. It now gives a conflict to review, as on a computer.
- If Notebook was stopped in the middle of a sync and you wrote on in a note that had just been sent, the next sync no longer makes a conflict of your own words.

### Changed

- **Licence**: Notebook is now free for personal and other noncommercial use. Before, all rights were reserved.

## 0.4.1 — 2026-12-24

### Added

- **Find** with `Ctrl+F` (`Cmd+F` on a Mac) or the magnifier button: in a draft’s files, in PDFs (also full screen and in their own window) and in notes. It shows all matches and which one you are at. `Enter` or `F3` goes on, `Shift` goes back, **Aa** makes capitals count. In PDFs a phrase can cross lines and pages, including words split by a hyphen.
- **Replace** and **Replace all** while changing a LaTeX file or writing a note, undone in one step.
- **All files** in the find bar lists every line with the words in the text files of a draft.
- On screens without a text to find in, `Ctrl+F` opens the app’s search, like `Ctrl+K`. In the find bar, a second `Ctrl+F` takes the words there.
- The app’s search also lists single tasks, draft files and files linked from tasks by name, with the closest matches first.

## 0.4.0 — 2026-12-24

### Added

- **ARM builds** for Windows and Linux. The download guide helps you choose the right file for Intel, AMD, Snapdragon or Raspberry Pi.
- **Extras**, a last step of the first run (with **Back** and **Skip**) and a part of Settings: Notebook installs **LaTeX** (TinyTeX) and **Docling** for you if you want them, shows how large and how long each is, and leaves alone what is already there. It goes on while you work, needs no administrator rights, and does not change the LaTeX or the `PATH` you have. **Remove** takes away only what Notebook installed, and waits while a PDF is being made.
- A draft on a computer without LaTeX has an **Install LaTeX** button, and a paper ticked for full reading without Docling links straight to **Settings → Extras**. If a PDF fails because a LaTeX package is missing, **Install** beside the problem adds it to the LaTeX that Notebook installed.
- **Install Docling** no longer needs `uv` to be installed first.
- **What belongs to a work item**: put tasks, papers, drafts, meetings, thoughts, other work items and files into it, with **Add…** on its page or **Add to work…** in their menus. They show the work’s title as a label, and its task counts include them. AI agents can do the same with `link_to_work`.
- **Papers** on computers has **All of Zotero** across libraries. Sort by **Recently opened in Zotero** or filter by **Open in Zotero** in any list, including **My papers**. Agents with read access can use `get_zotero_reading`.
- **From the PDF to its LaTeX**: `Ctrl`+click (`Cmd` on a Mac) a word in a draft’s PDF, and **Files** opens at the line that made it, with the word marked. Also **Show LaTeX** on selected text and on a right click, and from the PDF’s own window and full screen. Make an older PDF once more first.
- **Change LaTeX files in the app**: **Edit** in **Files**, or double-click a line, then **Save** (`Ctrl+S`). A change made meanwhile in another program is never overwritten, and words you have not saved are kept.
- **Open in my editor** hands a LaTeX file to your usual program.
- **The graph of a work item**: **Graph** on its page, or in **⋯** on the board. Its tasks, papers, files, drafts and notes stand around it, and behind them the other work items they lead to. Choose anything to read its links in words, open it (with **Back to graph** straight back to the same dot), or put it in the middle and go on from there.
- **Work → Board | Graph**: all work items and what connects them. What hangs on one work item only is quieter. Filter by tasks, papers, files, drafts or notes; done tasks and finished work show when you ask for them. **As a list** has the same links for the keyboard and screen readers.
- AI agents can see what belongs to a work item and where it is linked (`get_work_links`).
- **Draft PDFs** fit pages of different widths.

### Fixed

- The text cursor and selected words are easy to see in dark mode, in notes and LaTeX files. The cursor is a little thicker in light mode too.
- Taking the last entry out of a list written by hand at the margin of a note no longer makes that note unreadable.
- Windows: **Make PDF** works when your user name has letters that Windows programs often cannot read, as long as the paper is on the same drive.
- Windows: **Make PDF** finds TinyTeX wherever its installer put it, and says so plainly when another program has the PDF open.
- Words can be selected where they are on PDF pages that lie on their side.
- Dark mode: the grey words on the search result under the mouse are easier to read.
- macOS: `Shift+F10` opens the menu of the focused row, as on Windows and Linux.
- **+** at Papers says in time that there are no Zotero collections yet, also in a window in the background.
- Pressing `Ctrl+S` (`Cmd+S`) again in a draft’s LaTeX file while the first save is still running now saves the newest words right after it, once. It no longer stops because an older read of the file arrived between the two saves, and it never overwrites after a failed or refused save.

## 0.3.0 — 2026-12-24

### Added

- **Settings → Look**: **Clear**, **Calm** or **Plain**, next to the theme. Each computer has its own.
- **A menu on every row**: **⋯** or a right click on thoughts, meetings, drafts, work items, papers and tasks, with rename, status, older versions, a new one and **Delete**.
- **+** next to each screen in the left bar, and **New …** on a right click there or on the empty part of a list. The new one opens with the cursor in its title.
- **Delete a task**, with **Undo**.
- Paste, drop or choose pictures, clips and files in desktop notes. Pictures and clips show in the editor, and attachments travel with sync and desk copies.
- Paste a web address to make a link, or select words first to use them as the link text.
- Vault import copies simple local picture embeds. Settings can move unused attachments to the system bin.
- **Link a file to a task or edit**: **⋯ → Link a file…** on a task, a file dropped on it, or **Link a file…** in Quick add. A link can have a line number, and can point at a paper, draft, work item or note instead. In the note it is written `link:~/code/plot.py:40`.
- A linked file has **Open**, **Show in folder**, **Copy path** and **Remove link**. Code and text are shown in the app, read only, at the line. Scripts, programs and unknown types are never handed to the system.
- A file that is elsewhere on another computer says **Not on this computer**; **Find it…** is remembered on that computer only.
- AI agents see a task’s linked paths and can set them (`set_task_links`). Notebook does not read the files for them.
- **Settings → Your desk**: where the desk folder is, **Open folder**, **Move desk…** and **Open another desk…** (new, on this computer, or synced). Your other settings stay.
- Moving or making a desk inside a git repository or a cloud-synced folder is said first.
- Turn selected text in a draft PDF or source file into an edit or a note with a link back to the words. Bring in highlights and comments from a marked-up PDF, or cite a paper and its highlights from your desk.
- Android release signing: builds a signed `.apk` when the four `ANDROID_KEYSTORE_*` secrets are set, attaches it in GitHub releases (skipping quietly without them), and lists it in release notes. See [Android release signing](docs/android-signing.md).

### Changed

- **A look that can be read at a glance.** Every screen, section and group has a headline of its own size, and sections stand apart as sheets. Tasks, papers, work, drafts, meetings, thoughts and the AI log each have an icon and a quiet hue, the same everywhere.
- Tabs, filters and buttons look different from each other. Statuses have shapes: circles for papers, squares for work, a filling page for drafts. An overdue date has a **!**.
- **Papers**: the chosen one of **Planned**, **Reading** and **Read** has a clear colour, and the three stand in one column. **Update notes** and **Open in Zotero** come when you point at the row or reach it with the keyboard.
- Menus show the icon of what a new one will be.
- **Remove** is now called **Delete**.
- Deleting the open note opens the one next to it.
- A desk folder that was moved by hand, or is on a disk that is not connected, is said at start, with **Find it…** and **Try again**.
- “Storage holds a different desk” now says what it means, shows which notes and files the other desk lacks, and offers **Open that desk here**.
- The folder suggested for a new desk is always a free one (**Notebook**, **Notebook 2**, …).
- **A note renamed on one computer and changed on another** no longer disappears from the lists. Both files are shown, marked **In two files**, and **Sync conflicts** lets you keep one or both. Versions before 0.3 still hide both until you have chosen.
- The conflict screen shows a note as its words and its properties by name, not as the text of the file.
- With **Only when I press Sync**, the side bar names conflicts before the changes that wait.

### Fixed

- A paper whose file was renamed keeps its highlights and summaries when another computer removes the paper, in sync and in copies by hand.
- Renaming many notes at once no longer asks you to approve removals.
- A note you type in while a sync runs is sent with its newest words. If a sync has to leave something for the next run, removals wait for that run too, so a renamed note or the highlights of a paper cannot go missing in between.
- **Keep both** gives the second note a title of its own, also when its title is not its file name.
- The time of the last sync stays when you change **When to sync**.
- Android dark mode: **Same as system**, **Light**, and **Dark** in Settings work reliably with matching status and navigation bar colours (including Light mode when the phone is in dark mode).

## 0.2.1 — 2026-12-24

### Changed

- **Sync reads only what changed.** A press on Sync compares sizes and dates, and reads and sends only the files that differ. **Settings → Check every file** reads them all; automatic sync does so once a week.
- Sync says how many files it sends or receives, and **Looking at the storage…** before it knows.
- Closing the app while it syncs asks first.
- **Find Zotero** reads where Zotero’s own settings say its data folder is. Setup says which folder to pick by hand.

### Fixed

- A slow synced folder no longer leaves the pages of the app blank; they say **Loading…** while they read.
- A sync that was stopped part way could leave a note missing in the storage, and the next computer to sync took that for a removal. The storage now keeps a record until the new note is there, and other computers put the note back. **Install this version on every computer**: 0.2.0 does not know that record.
- Files left in the storage by a stopped sync are cleaned up after a day.

## 0.2.0 — 2026-12-24

### Added

- **Paper graph**: **Papers → Graph** shows your papers and tags as dots, with lines for “has this tag” and “similar paper”. Search, filter by status or tag, show Zotero tags or not, and **Show in graph** from a paper. **As a list** gives the same links without a mouse.
- **Edit meanings** next to a paper’s colour chips, as well as in Settings.
- **Check Zotero** on a paper page, with the time of the last check.
- **For AI** on a paper page: tick **Summarise my notes** or **Read and summarise the full paper**, and the next AI agent that connects does it. Full papers are read through Docling, on this computer.
- Setup text for **Antigravity** (Gemini) and for other AI apps, next to Claude and Codex.
- **When to sync**: automatic, or only when you press Sync. Set on each computer.
- **Google Drive**, in builds that have a Google client ID.
- **Save a copy** and **Bring in a copy**: the whole desk as one ZIP file.
- **Drafts**: track the papers and reports you write in LaTeX. Link a folder, keep edits (with file and line) and notes, read the files, make the PDF and see it inside the app, keep versions and compare them.
- **Drafts for AI agents**: six new tools to read a draft, change its files, make its PDF and tick its edits, with undo.
- **Resizable panes and foldable sidebar**: drag any desktop sidebar or split border (double-click to reset, or use arrow keys / `Home` / `End`), remembered on this computer, and fold the left bar to icons only with `Ctrl+B` (`⌘B`), the sidebar button, or by dragging it narrow.
- **Draft PDF full screen and separate windows**: open a draft PDF (or a kept version’s PDF) **Full screen** (`F`, `Esc` to leave) or in a **New window** that updates automatically after **Make PDF** at the same page. Added **Fit page**, `PageUp`/`PageDown`, and `Ctrl+wheel` / `Ctrl +/-/0` zoom.
- **Android app** (first version, a test build): the same screens on a phone, with a desk of its own that works without a network. Read and change tasks, thoughts, meetings, work and papers; highlights and pictures are shown. A bar at the bottom for the main screens, one thing at a time, Android's Back button, light and dark. Words are kept as you type them, also when Android stops the app. It cannot sync yet, and Zotero, agents and the vault import stay on the computer.
- **Your desk on the phone**: bring in a copy (ZIP) of the computer's desk with Android's file picker, or share the ZIP to Notebook from another app, and save a copy to take changes back. The graph works by touch, and kept versions of drafts open as PDF.
- **Remove** on a kept version of a draft.

### Changed

- The first upload to a synced folder takes about half as many steps.
- **Import notes** and **Update notes** read Zotero first, so one press brings in what you just highlighted. **Update all** reads it once.
- What the highlight colours mean is now kept in the desk (`Highlights/legend.json`), so it syncs; the later change wins. Your old setting is taken over. A meaning can be left empty: the colour’s name is shown.
- The draft page gives the PDF most of the window by default, with draft metadata tucked under **Details** and a resizable split between edits and notes.

### Fixed

- AI summaries are written with the desk’s own colour meanings.
- A summary is no longer marked “changed since” when **Update notes** found nothing new.
- Without Docling, an AI agent is told to ask you to install it, and the paper says so too.
- **Install Docling** works again after a failed, cancelled or interrupted install, and finds `uv` outside `PATH` (macOS).
- Scanned PDFs are read with OCR. A scan that cannot be read is not counted as read, and the request stays.
- Zotero trouble while saving a summary is reported as such, and a full paper summary clears its tick.
- AI agents can see the figures of a paper without opening files, and wait for a paper that is still being converted.
- Settings shows whether Docling is installed and its version, and can remove it. A Docling of your own is now chosen with the system’s file dialog.
- **Bring in a copy**: an old copy no longer puts old words under a note's name, nor brings back notes you removed. Where both sides changed a note, yours keeps its name.
- **Save a copy** can replace an existing file, and large desks (up to about 4 GB) fit.
- **Graph**: tag names no longer lie over each other when zoomed out; the most used tags are named first.
- West of Greenwich, **New highlights** could stay after an update: Zotero’s times are now read as UTC.

- Paper highlights and summaries follow the paper when its file is renamed. Restoring paper words keeps current AI requests.
- LaTeX on Linux with bubblewrap can read shared inputs inside the linked folder, and cannot see the app environment.
- Manual sync reports invalid desk files. A readable highlight legend wins over a damaged one.
- Google Drive automatic sync skips unchanged files using revision hints.

### Known limits

- LaTeX is walled off only on Linux with `bubblewrap`. Elsewhere the draft page warns, and AI agents cannot make PDFs.

## 0.1.0 — Unreleased

First version of Notebook. Runs on Linux and macOS; on a Mac the shortcuts use `⌘`. The Windows build is untested.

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
- **Packaging**: Linux `AppImage` and `deb` installers built and verified; Windows (`nsis`) installer built and tested on Windows 11 in a virtual machine; macOS (`dmg`) build target configured.

### Known limits

- Windows and macOS installers are unsigned; the macOS one has not been tested.
- No automatic updates or code signing in this version.
- OneDrive sync runs in the desktop app; the CLI/MCP `sync_now` tool supports synced folders only.
