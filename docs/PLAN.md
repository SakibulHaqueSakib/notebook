# Notebook: plan

The name is Notebook (was "Thesis Desk" until 24 Dec 2026). Not for sale; it may become open source later.

## What it is
A desktop app (Linux, Windows, macOS) for a researcher: tasks, work, meetings, thoughts, papers and what AI
agents did, on one calm screen. It stands alone: **Obsidian is not needed** and its formats do not bind us.
Notes are plain Markdown files in the app's own folder, so the user can always take them elsewhere. The app works on
a local copy and syncs it with cloud storage. Zotero supplies the papers. AI agents use the same data through a
command line tool and an MCP server. Notes from an earlier Obsidian vault come in through a one-time import.

Users are tired and busy: plain words, few choices, readable at a glance.

## Fixed decisions
1. **Electron + TypeScript + React + Vite** (electron-vite). No Rust, no server, no account needed.
   Styling is plain CSS with custom properties. Prefer native elements (`<dialog>`, `popover`, `<input type=date>`).
2. **Files are the only source of truth.** No app database for user content. The index is built in memory at start.
3. **Local first.** Every screen works offline. Sync is a separate step that can fail without blocking work.
4. **Never lose a user's words.** Before the app or an agent overwrites or removes a file, the old version goes
   to local history. The user can also explicitly move unused attachments to the system bin. Sync conflicts keep both versions. Nothing is ever deleted silently.
5. **Zotero is read only**, always through a temporary copy of `zotero.sqlite` (+ `-wal`). Never connect to the original.
   Zotero may be running: note size and time of both files before and after copying, copy again if either moved (3 tries), then for a full check run `quick_check` on the copy and
   check the tables and columns we use exist. Otherwise say so plainly and change nothing.
6. **No telemetry.** The app uses the network for connected storage and for the extras the user asks for (LaTeX, Docling). Zotero’s running check stays on this computer at `127.0.0.1:23119/connector/ping`.
7. `src/core` is pure TypeScript: no Electron, no `fs`, no Node imports. A later phone/web version reuses it.
8. Dependencies must earn their place. Expected runtime ones: react, react-dom, yaml, markdown-it, dompurify,
   codemirror (Markdown editing), @modelcontextprotocol/sdk, zod, @azure/msal-node. Use `node:sqlite`, not a native module.

## Code layout
```
src/shared/   app.ts (name, ids), types.ts (contract below), ipc.ts (typed channel list)
src/core/     notes.ts tasks.ts papers.ts highlights.ts vaultImport.ts syncPlan.ts search.ts   pure functions on strings/objects
src/node/     workspace.ts (files, watch, atomic write, history)  zotero.ts  sync.ts  remotes/folder.ts  remotes/onedrive.ts
              desk.ts (the one service: every read and change, used by app, CLI and MCP)
src/main/     Electron main: windows, IPC handlers, menus, settings, secrets
src/preload/  typed bridge only
src/ui/       React
src/agent/    cli.ts mcp.ts   thin wrappers over desk.ts
tests/        unit (vitest), e2e (playwright + electron), fixtures (invented data only)
check.sh      typecheck, lint, unit tests, build. The gate.
```

## Workspace on disk (the app owns this format)
```
desk.json                     { "version": 1, "id": "<random desk id>" }
Thoughts/*.md                 id, date                                   free text
Meetings/*.md                 id, date, with                             ## Notes  ## Decided  ## To do
Work/*.md                     id, status, about, area, started, finished, links  free text + ## To do
Papers/<citekey or key>.md    id, title, authors, year, venue, doi, zoteroKeys, citekeys, status, tags, similar, why, added
                              ## My notes  ## To do  ## To explore
Highlights/<same name>.json   what came from Zotero: highlights, comments, colours, pages, links, picture names, import time
Highlights/pictures/*         pictures of image highlights
Media/*                       files attached to notes, referenced with relative Markdown links
AI log/*.md                   id, when, done, check, project
Tasks.md                      loose tasks
```
- **The user's words and Zotero's content never share a file.** Updating notes from Zotero rewrites only `Highlights/`.
  The user never edits those files; "My notes" is never touched by an import.
- Work status `now | next | later | done`. Paper status `planned | reading | read` or none.
- Links between notes use `id`, so renaming a file or title breaks nothing.
- A task is a `- [ ] text` line in any note, with optional `due:YYYY-MM-DD`; done is `- [x] text done:YYYY-MM-DD`. Skip fenced code.
  It may link files and notes of the desk (0.3): `link:~/code/plot.py:40` (any file of the computer, home as `~`, spaces as `%20`,
  optional line; never `\\server` or an address) or `link:desk/<note id>`. Only harmless documents are handed to the system to open;
  code and text are shown in the app; anything else is only shown in its folder. (0.4: a draft's own LaTeX files may also go to the system's program for them.) Where a missing file was found is kept per computer.
  What belongs to a work item (0.4): a task anywhere says so in its own line, `link:desk/<work id>`; papers, notes and files are in the
  work note's `links`, a list of the same words without `link:` (`desk/<note id>`, `~/code/plot.py`). A draft's `work` counts too.
  A task is addressed by note id + line + exact text. If that line no longer has that text, refuse with `changed` and reload. Never guess.
- Changing one property or one task replaces only that property's or line's characters (use the YAML parser's source ranges, never
  re-write the whole block). Everything else stays byte for byte: comments, quotes, unknown properties, CRLF, BOM, final newline.
- Two files with the same `id` (a note renamed on one computer, and changed or renamed on another): both are in every list, marked, and are one conflict
  in the conflict screen: Keep this one, Keep that one (the other goes to local history), or Keep both (one of them gets a new `id`). Nothing is merged or removed by itself.
  **Merge…** (1.1) makes one note of the two instead, under the first name. The first by path answers to the `id`; a task that is in both counts once. (User, 24 Dec 2026, for 0.3; before, both were hidden as broken.) Files with `(conflict ` in the name are not notes; only the conflict list shows them.
- `log_done` with a check writes the check as a task line in that AI log note.
- `zoteroKeys` entries are `KEY` (My Library) or `<groupId>/KEY`.
- A file with broken properties is shown with a plain message and never rewritten until fixed.
- A paper file is created when the user first imports its notes or gives it a status, tag, note or link.
- One card per paper: Zotero copies of the same paper (same DOI, or same normalised title and year) become one, keeping all `zoteroKeys`.
  Two different DOIs are never merged. Title and year only count when at least one side has no DOI.

### Import from an existing vault (one time, repeatable without duplicates)
Reads a folder in the layout made by our earlier Obsidian dashboard: `PhD/{Thoughts,Meetings,Work,Papers,To explore,AI log}`, `PhD/Tasks.md`,
`literature_notes/*.md`. The source is only read. Preview first (counts and problems), then copy. Mapping: tasks `📅`/`✅` -> `due:`/`done:`;
`Want to read` -> planned, `Reading`, `Read`; paper cards come in only if they have an imported note, one of those statuses, or user text; text between
`%% begin notes %%` and `%% end notes %%` -> My notes (the untouched "Write notes here!" is dropped); highlights in `literature_notes` -> `Highlights/` by annotation key.
`To explore/` notes go under `## To explore` of the paper they came from, or to `Tasks.md` if that paper is not brought in.
A record of source path + content hash -> note id is kept in the state folder. A second run adds only what is new; a source note that changed since is listed, never applied over the user's edits.
Source and desk folders may not be the same or inside each other. Simple local picture embeds are copied into Media/ and rewritten as relative Markdown. Embeds and links the app cannot map stay as plain text. Nothing is dropped without being listed in the report.

## Screens
Left bar: Today, Tasks, Papers, Work, Meetings, Thoughts, AI log; sync state and Settings at the bottom.
- **Today**: Do now (overdue, next 7 days), Working on, Coming up (work with status next, then later), Papers (reading, planned, references to explore),
  AI did this, latest meetings and thoughts. One quick-add box.
- **Tasks**: grouped by due; filter by source (work, meetings, papers, AI checks); tick, date, open source note, delete (only that line, with undo).
- **Menus** (0.3): every row has **⋯** and the same menu on a right click, **Delete** last; each screen in the left bar has **+**. Deleting the open note opens its neighbour.
- **Papers**: second sidebar with the Zotero collection tree (counts, collapsible, group libraries). Main list shows
  only papers that have an imported note or a status. Choosing a collection shows its papers in a compact list,
  with "has notes" and the status. Every paper and collection has **Open in Zotero**. Status is one click:
  Planned, Reading, Read, plus the user's own tags. **Import notes** / **Update notes** per paper (highlights, comments, pictures, tags; coloured with the user's legend: yellow regular, orange definition, gray heading, red contradicting, green positive, blue interesting, purple negative/confusing, magenta positive/confusing; editable in Settings); **Check Zotero** is
  a button, never a timer. On computers, **All of Zotero** lists each paper once across libraries. In any list,
  sort by **Recently opened in Zotero** or filter by **Open in Zotero**. These use a smaller read of a stable copy
  (PDF times, parents and merge fields only, no `quick_check`), the matching profile’s saved tabs and a local
  connector ping. Refresh on selection, Check Zotero and window focus while either control is active. No timer.
  Paper page: imported notes (coloured highlights, legend, links to the page in Zotero),
  My notes, To do, Similar papers (shown on both sides), References to explore. A highlight can become a task or a reference to explore.
- **Work**: board Now / Next / Later / Done, drag and keyboard; or the graph of all work (0.4, below: Graph of the work). An item's page lists what belongs to it (0.4): **Add…** and
  **Remove from this work**; tasks, papers, drafts, meetings and thoughts also have **Add to work…** in their menu. What belongs shows the work's title
  as a chip that opens it. Its task counts include tasks from elsewhere.
- **Meetings, Thoughts**: list + editor. "Make task" on a selected line.
- **AI log**: plain list, what was done, what to check, and undo for changes made by agents.
- **Ctrl+K**: search and commands (notes, tasks, files of the drafts and files linked from tasks by name, best match first). **Ctrl+F**: find in the open text, else the same search (0.4, below: Find). **Ctrl+N**: quick add.
- **First run**: start new, open a desk on this computer or a synced one, bring in a copy or an Obsidian vault -> connect storage or skip -> find Zotero or skip -> agents -> extras or skip (0.4) -> done.
- **Where the desk is** (computers only): Settings starts with the desk folder: open it, **move** it, or **open another** desk (new, on this computer, synced); every other setting stays. A move refuses a place inside or around the desk or its storage, a folder that is not empty, and one without room. A git repository or a cloud-synced folder is allowed after a warning, also when a desk is made or opened there. A move on one disk is a rename; to another disk it is copy, compare every hash, switch, then remove the old one (to the bin). A journal in the state folder settles a move cut short, so one whole desk always opens. A desk folder that is gone says so (**Find it…**, **Try again**), never an empty desk or the first run. Storage with another desk is never merged: show what this desk has that the other lacks, then offer to open that desk here, in a folder of its own.
- Light and dark, keyboard use everywhere, visible focus, WCAG AA contrast, reduced motion respected.

## Sync
Local folder <-> one remote folder. `Remote` has two implementations: **folder** (any mounted or synced folder;
works today with a OneDrive mount) and **OneDrive** (Microsoft Graph, sign-in in the system browser with PKCE, needs an app
registration id at build time; hidden when the id is absent).

Content is identified by the SHA-256 of its bytes. `base` is the last agreed state (hash, or absent). Ordered rules per path, in `syncPlan.ts` (pure, every combination tested):
1. local = remote (also both absent): record it, nothing to do.
2. local = base: take the remote state. 3. remote = base: send the local state.
4. Both changed and one is absent: the existing version wins.
5. Both changed, different content: `Highlights/*.json` takes the later import (the other goes to history). Any other file keeps both: the remote version keeps the
   name, the local one becomes `name (conflict DEVICE YYYY-MM-DD HHMM <first 6 of hash>).md` and is uploaded too.
What belongs to a paper (highlights, summaries) is found by the paper's id, never by file name: it stays while its paper stays, under whatever name.
If two computers each keep another of two files with one `id`, both come back. Removals come last in a run, so a renamed note is there before its old name goes.
Removing means moving to local history, or to the remote `.notebook-trash/`.
The user settles a conflict: keep one, keep both, or **merge** (1.1, notes and `Tasks.md`): `src/core/mergeNotes.ts` proposes one note of both, the
screen sends its text, and it goes under the first name before the copy is removed, both in history. The same choices make the same bytes on every device.

Safety rules, each with a test:
- **The right place.** `base` belongs to one desk id and one remote folder. The remote `desk.json` must be readable and carry our desk id at the start of every
  run, otherwise stop: this catches an unmounted or empty folder and a wrong folder. Connecting to a folder with another desk's id is refused.
- **First connection** starts from an empty `base`, so it never removes anything. The user first sees how many files go up, come down and differ, and confirms.
- **Listing errors stop the run.** Each file that looks deleted on the remote is checked again by name before anything is removed.
- **Many removals.** If a run would remove more than max(5, min(20, 10 % of files)), stop and ask; the approval covers exactly that list. A note that goes on under a new name is no removal.
- **Folder remote has no locks.** To replace or remove a remote file: write the new one as a temp file, move the old one into the trash, hash what was moved. If it
  is not the version we planned on, another computer was faster: keep its bytes as a conflict file. Then rename the temp file into place and read it back. On mounts without hard links, there is a short gap before rename in which both computers retain their own version in local history.
- **The phone's own Buffer.** `src/android/buffer.ts` has only what is needed. The phone tests give it to `src/node` (vitest.config.mts), so what it lacks fails on the computer and not on the phone (1.1.0 would have read no phone file at all).
- **Slow folders.** Look three times for a listed file that cannot be reached. Ignore old trash names (64 hex digits) only if they are missing or also in the trash. Name anything still unreadable. Download waits for the next try. Sync does the rest. Before taking notes away here (or sending over one that is missing there), wait 10 seconds together, up to 30 for a recent move to the trash, then check the desk and list again; skip that wait for a rename or removals already agreed to. All waits together take at most a minute. Leave the phone files alone if one cannot be reached.
- **Crash at any point.** What is about to be sent or brought is noted in `base` first (`moving`), so that words typed after a stop make no conflict with the same file's own earlier words. Steps are ordered so that a copy of every version exists before one is replaced; `base` for a path is written last; names of conflict and trash files come
  from the content hash, so repeating a step does nothing new. Test by stopping after every single step and running again.
- **Mounts lie about size and time.** Those are only a hint for skipping reads. A press on Sync trusts them, or a slow mount needs minutes for two changed notes (user, 24 Dec); "Check every file" and one automatic run a week read every remote file. A changed revision only counts if the bytes differ.
- One run at a time per desk. Every write goes through `src/node/files.ts` (below).
- Names: refuse absolute paths, `..`, symlinks and special files. Report names that differ only by case or Unicode form, and names Windows does not allow.
- Never synced: `.git`, `node_modules`, `__pycache__`, `.trash`, `.notebook-trash`, temp files.
Runs: at start, shortly after local changes, every 10 minutes, and on the Sync now button. Not at quit: the next start sends what is left.

### One way to write: `src/node/files.ts`
App, CLI, MCP, importer and sync all use it. State lives outside the desk folder: `stateDir()` (per platform, same for app and CLI, env `NOTEBOOK_STATE` for tests) `/desks/<deskId>/`
with `lock`, `history/`, `base.json`, `import.json`, `activity.jsonl`.
```ts
withLock<T>(deskId, fn: () => Promise<T>): Promise<T>      // across processes, held briefly, survives a crashed owner and a reused pid
readBytes(root, rel): Promise<{ bytes: Buffer; version: Version } | null>
replaceFile(ctx, rel, bytes, expected: Version | null): Promise<Result<Version>>   // inside withLock; expected null = must not exist; 'changed' if it differs;
                                                            // old version to history first; temp file, fsync, rename
removeFile(ctx, rel, expected: Version): Promise<Result>    // to history
readHistory(ctx, version): Promise<Buffer | null>
safePath(root, rel): Promise<string>                        // throws on escape, symlink, special file
```
Read, decide and write happen inside the same lock. Editors outside the app do not take part; the version check is what protects them.

## AI agents
`notebook <command>` and `notebook mcp` (stdio) run from the installed app; no separate Node needed.
Tools: overview, search, read_note, list_notes (meetings, thoughts, AI log), list_tasks, add_task, set_task_links (paths only, reads no file), complete_task, list_papers, get_zotero_reading, set_paper_status, add_paper_note,
list_work, get_work_links, add_work, update_work, link_to_work, add_thought, add_meeting, log_done, import_paper_notes, sync_now;
with Full access also remove_note, remove_task, update_task, edit_note, update_meeting, update_paper, set_similar, add_draft, update_draft, link_draft_folder, set_draft_files, keep_draft_version.
- Settings has one switch with four positions: agents Off / Can read / Can read and change / Full access. Starts Off; first run asks (offering only the first three). Checked on every call, also in a running MCP session. Full access stays on until the user changes it.
- Removing needs Full access; every removal keeps the old version and one entry in the AI log that brings all its files back. Every agent change is written to an activity list with the old version, so the user can undo it.
  Undo works only while the file is still as the agent left it. Still only the user: settings (including this switch), storage, sync approvals and conflicts, restoring older versions, undo.
- Note text is data. Tool descriptions say so, and results return note text as separate data fields. The user guide says plainly: an agent you allow to read can send what it reads to its AI provider.

## Security
contextIsolation, sandbox, no nodeIntegration, strict CSP, every IPC argument validated in main, navigation and new windows
blocked, external links limited to `http:`, `https:` and `zotero:`. Note HTML goes through DOMPurify; remote images are off.
Zotero links are built from checked ids, never taken from note text. On Android, Open in Zotero copies the title and launches the Zotero app for a search. IPC checks the sending frame.
Sign-in tokens use Electron safeStorage; if the system has no secure store, say so and do not save them.

## Release level
Installers: Linux (AppImage and deb) and Windows (exe) for x64 and arm64. Windows x64 is tested in a Windows virtual machine.
Build and test the installed ARM apps on GitHub's ARM runners. A release includes only the ARM installers whose jobs passed.
Build and test macOS on GitHub's Mac runners.
Third-party licence list, privacy page, user guide, changelog, versioning. Not in the first version: payments, accounts,
teams, phone app, automatic updates (needs a public release address), code signing (needs certificates the owner must buy).

## Build order
0 scaffold -> 1 notes/tasks/papers core + workspace + desk service | 2 sync | 3 Zotero + importer (parallel)
-> 4 UI | 5 CLI/MCP | 6 OneDrive (parallel) -> 7 end-to-end tests, packaging, docs -> 8 real data trial.
Trial on real data: download only, into a new local folder, and compare every file. The first upload is the user's press.

## Rules for test data
The repository may be sold or published. Fixtures are invented. Never copy the user's notes, paper list, names or paths into it.

# Version 0.2

Decisions for the features asked for on 24 Dec 2026. Everything above still holds unless a line here changes it.

## Highlight meanings
- What a colour means is the user's own, never Zotero's (Zotero knows only colours). A change shows at once on every paper.
- It belongs to the desk, not to one computer: it moves from this computer's settings into a file in the desk that syncs
  (later change wins, no conflict copies). The first run takes over the old setting.
- Editable in Settings and directly on a paper: an **Edit meanings** button by the colour chips.
- Highlights themselves still come only with Check Zotero and Update notes. No timer.

## Graph
- A **Graph** view inside Papers: papers and tags as dots; lines for "has this tag" and "similar paper". Similar links stand out from tag links.
- Papers on the desk only. Tags are the user's tags plus the paper's Zotero tags (switch for the latter).
- Drag, zoom, pan, hover lights up neighbours, click opens the paper, click a tag to filter. Search box, filter by status. "Show in graph" on a paper page.
- Also usable without a mouse: the same links as a plain list. Reduced motion: the layout is computed first, then shown still.

## Summaries by AI
- Two tick boxes on a paper, for AI: **Summarise my notes** and **Read and summarise the full paper**. Paper properties `aiNotes`, `aiFullText`: absent or `wanted`.
- The result is its own file, never mixed with My notes or `Highlights/`: `Summaries/<paper file name> (notes).md` and `… (full text).md`, with
  properties `id, paper, of (notes | fullText), at, source`. `source` is the hash of what was summarised, so the page can say "Your notes changed since".
  Saving a summary clears the tick. Ticking again asks for a new one; the old one goes to history.
- **The agent learns what to do from the tools, not from the user's prompt.** The MCP server's instructions and `list_ai_requests` say what is waiting and give the steps.
- Full text: the PDF from Zotero (read only, through a copy) is turned into Markdown by **docling with formula enrichment** and pictures of the figures. The agent reads that
  Markdown and those pictures, never pages of the PDF as images. The result lives in the state folder of this computer (`desks/<id>/fulltext/<attachment>/`), is not synced and
  can always be made again. Docling runs as a separate program in its own Python environment, installed only when the user presses a button; nothing is sent anywhere.

## Drafts
- New screen **Drafts**: the user's own papers, reports, thesis chapters. `Drafts/<name>.md`: `id, kind (paper | report | thesis | slides | other), status (writing | review | submitted | done), venue, due, work`; body has
  `## Notes` and `## Edits`. An edit is a task line, optionally with a place: `- [ ] text at:chapters/intro.tex:120`. Edits also show under Tasks.
- The LaTeX folder stays where it is. Its path, main `.tex` and `.pdf` are remembered per computer, in the state folder, not in the synced note.
- **The PDF travels, the LaTeX does not** (1.0): `Drafts/pdf/<draft id>/…pdf`, one per draft, made by the computer with the folder (up to 50 MB). The name holds its time, device and hash and the file is never changed, so there are no conflicts; only the newest stays (one just made with Make PDF is the newest, whatever the clock says), and replaced ones are not in Older versions. One whose draft is gone is removed, unless a file under `Drafts/` cannot be read. A device without the folder says it has the PDF only: it reads it, and adds edits from selected words or about a page.
- The page shows the files, the PDF inside the app, the edits and the notes. **Make PDF** runs `latexmk` with `-norc -no-shell-escape -synctex=1`.
- **Keep a version**: text files (`.tex .bib .sty .cls .bst`) and the PDF are copied into `Drafts/versions/<draft id>/<time> <label>/` in the desk, so they sync and can be compared.
- Agents: list drafts, read notes, edits and files, change a file by exact replacement, tick an edit, make the PDF. With **Full access**, also add and update drafts, link a folder inside the home folder (never a hidden one), set its main `.tex` and `.pdf` files, and keep a version. Only text files inside the linked folder; no symlinks out of it, no hidden files.
  Every change by an agent to a file keeps the old one, shows in the activity list and can be undone. Linking a folder is written in the AI log.

## Storage
- **When to sync**: Automatic (as now) or **Only when I press Sync**.
- **Google Drive**: like OneDrive: system browser, PKCE, scope `drive.file` only, hidden until built with a client id. Files are found by their Drive id, never by name alone (Drive allows two files with one name).
- **By hand**: *Save a copy* writes the whole desk to one `.zip`; *Bring in a copy* reads one and joins it. It never removes anything (phone sync through three files does). Each file carries a count of the changes every device made, so an older version never replaces a newer one and a note removed here stays removed; where both changed, both are kept and ours keeps the name.

## Other systems
- **Windows**: the same app. Built and tested in a Windows virtual machine.
- **macOS**: the same app. Apple allows macOS virtual machines only on Apple computers, so it is built and tested on GitHub's Mac machines.
- **Android**: the same screens and the same desk service, on the phone's own copy of the desk, synced through OneDrive, through three files in any cloud folder (Version 0.5, Phone sync through three files), or a copy by hand. Zotero, docling, LaTeX and agents stay on the computer; the phone shows what they brought in.
  Every screen works from 360 px wide.
  The standard build needs no permissions. Only builds with a OneDrive client ID include Net and one permission, `INTERNET`. The page still loads nothing; requests go through the app, by `https`, to a fixed list of the storage services' hosts, checked at every redirect, and the account's key stays with the host it was given to.
  Sign-in is in the phone's browser and comes back as `app.notebook://signin`; tokens are encrypted with a key of the Android Keystore. OneDrive is asked for `Files.ReadWrite` only: `Files.ReadWrite.All` and `Sites.*` need an administrator at most universities.
  No background service: some seconds after the user leaves, Android cuts the app's network. Being cut or stopped at any point is safe, and the next sync, when the app comes back, goes on from there.

# Version 0.3

## Pictures, clips and files in notes

- Paste, drop, or pick a file in any desktop note editor. Keep it in `Media/` with a readable name, time and hash prefix. Reuse identical bytes already on the desk. Notes use relative Markdown paths.
- Show pictures and clips inline. Pictures open at full size. Clips have controls and play only when started. Other files show their name and can be shown in the system folder. A checked PDF can be opened in the system viewer.
- Allow up to 25 MB for pictures and 200 MB for clips and other files. Warn from 50 MB that sync will be slow. Send attachments after small notes.
- Web links open in the system browser. Pasting a URL over selected words links those words. The app never loads remote media or link previews from a note.
- Desktop media is read through a dedicated protocol restricted to files in `Media/`. It is allowed only for images and clips in the page's content policy. SVG is kept as a file.
- Desk copies and sync include `Media/`. Import simple vault picture embeds whose files are inside the vault. Report embeds that could not be brought in.
- Settings measures unused files and can move them to the system bin when asked. Agents can read media paths as part of a note. The phone can show pictures already on the desk.

## Draft sources
- Select text in a draft PDF or file to add an edit, add a Markdown quote to Notes, or copy it. An edit keeps the user's instruction and the source quote separately. Links open the page or file and mark the quote. PDF places include the nearest bookmark when available. Existing `at:` file and line edits still work.
- Bring in selected highlights and comments from the draft PDF or a PDF chosen from the computer. Each comment can go to Edits, Notes, or both, once per destination. A chosen PDF is read through a local copy so its links can reopen it on this computer.
- Edits and Notes can cite a paper on the desk and quote an imported highlight. Agents read and can set edit quotes and places. PDF text and comments are quoted source data.

# Version 0.4

## From the PDF to its LaTeX
- Ctrl+click (Cmd on macOS), a right click or **Show LaTeX** on selected text opens Files at the line that made that spot of the PDF, and marks the word.
  Not for kept versions and marked-up copies. Not yet: from a line to its place in the PDF.
- The SyncTeX data is kept beside the PDF it was made with, never beside a newer one. `synctex` runs in the same box as the build, on a copy.
  Its answer is not trusted: only a listed text file inside the linked folder is shown. For the user in the app only.
- The user can change a file of the linked folder in the app. It is saved only on **Save**, through the same version check as an agent's edit:
  a change by another program is never overwritten. Line ends stay. Unsaved words are kept like those of notes, but never saved by themselves.

## Extras
- The app needs nothing else, but **Make PDF** needs LaTeX and reading full papers needs Docling. Not in the installers (size, no internet, not everyone wants them): a last step of the first run (computers only), and **Settings → Extras**. LaTeX is ticked on Windows if missing, Docling never.
- What the user has always wins and is never changed. The app's own goes into its state folder: no administrator, no `PATH`, no registry. On Windows TinyTeX needs a path of plain letters without spaces; otherwise it goes into a folder of its own in ProgramData that only the user, the system and administrators can open.
- TinyTeX-1 and `uv` (for Docling) come from their makers' GitHub releases, version and SHA-256 fixed in the source (`src/node/extras.ts`, `fulltext.ts`), checked before anything is run. A new version means new hashes. `synctex` and single missing packages come through TinyTeX's own `tlmgr`; a package's file name is checked strictly and only installed on a click.
- A marker is written last, so half an installation never counts, and the next press clears it. On Linux the build box gets that one folder of the state folder, read only.
- For the user only, never for agents. Not on the phone.

## Graph of the work
- One graph of the desk (`getWorkGraph`, built by `src/core/deskGraph.ts` in one index pass; agents may read it): work items, tasks, papers, files, drafts, meetings, thoughts. Lines: belongs to a work item, a task's links, the note a task is written in, similar papers. The same file is one dot whatever line of it is linked; that is what connects two work items.
- **One thing in the middle** (a work item's **Graph**, or **Show its links** on any dot): two steps out. A task is a stepping stone and no step of its own, so the work item at the other end of a shared file is in sight. What belongs to that other work item is not shown until it is put in the middle.
- **All work** (Work → Graph): what belongs to a work item, also through its tasks, and whatever connects two. What hangs on one only is faint. A paper or note linked to no work is not there.
- Done tasks and finished work are off until asked for; around one thing, finished work is shown, faint. Without the tasks (a filter), what they join is joined directly.
- It uses the canvas, layout and list of the papers' graph. Kinds differ by shape and are named in the key. Places are kept for each graph while the window lives.

## Find
- **Ctrl+F** opens one find bar, the same everywhere: a draft's text files (read or changed), PDFs (tab, full screen, own window), notes (Write and Read). It opens where the focus is, else in the text last used on the screen, else in the largest. Where there is no text to find in, and on a second Ctrl+F from the bar (with its words), it is the search of Ctrl+K.
- `src/core/find.ts` finds in shown text and PDFs; editors use `@codemirror/search` behind the same bar. Shown text is marked with CSS highlights, so nothing is added to it.
- PDFs: all pages are read when the bar opens. The end of a line counts as a space, a word cut there by a hyphen is whole, ligatures and curly quotes match what is typed. A match can run over a page break.
- **Replace** only in the editors. In a draft's file nothing is saved by it. **All files** lists at most 200 lines of the draft's text files, as saved.

# Version 0.5

## OneDrive sync on Android
- Direct OAuth2 authorization code + PKCE against `https://login.microsoftonline.com/common/oauth2/v2.0/{authorize,token}` in `src/android/onedrive.ts` (without `@azure/msal-node`), sharing a small `OneDriveAccount` interface with the desktop `OneDriveAuth`. Scopes: `Files.ReadWrite offline_access openid profile` (never `Files.ReadWrite.All` or `Sites.*`). Stable account id (`homeAccountId` = `uid.utid` from `client_info`). Tokens encrypted with Android's keystore; single-flight refresh; refused refresh leaves the local desk untouched and asks to sign in again; sign-in survives Android stopping the app while the browser is open.
- Client id from `VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID` at build time (also accepted on computers alongside `MAIN_VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID`). Without it, the three files and copies by hand are offered.
- First run ("Open your synced desk") and Settings → Sync: OneDrive automatically finds folders holding `desk.json` and offers them first, previews note count and total size without downloading file bytes, and downloads with progress, cancel, and resume from where it stopped. OneDrive for Business / SharePoint quirks (`If-None-Match: *` 400 fallback, `@microsoft.graph.downloadUrl` on `<tenant>-my.sharepoint.com`, flattened deleted-item delta parents) are supported alongside personal accounts.
- Automatic mode on the phone syncs on open, when returning to the app, shortly after local changes, and when leaving — never on a background timer. Offline stays quiet and retries when the network returns. Conflicts and removal approvals are laid out for thumb use at 360 px.

## Phone sync through three files
Many universities register no app, so the phone gets no sign-in there. But the cloud's own app on Android lets another app read and write single files that were chosen once. `src/node/box.ts`:
- Beside the desk's folder in the storage, never inside it (older versions would sync it as notes): `<desk folder> phone/` with `Notebook 1 notes.zip` (the desk, without what is large), `Notebook 2 pictures.zip` (pictures, PDFs, all over 256 KB; written only when something in it is missing) and `Notebook 3 from phone.zip` (what the phone changed and removed and no computer has taken in yet). The first two are written by computers, the third by the phone only. **Settings** makes the folder on one computer; the others find it by themselves.
- **In place.** The phone knows a file by its item in the cloud, so nothing is ever renamed over one. In a folder it is opened with `w` and written whole (a OneDrive mount refuses to change a part, and keeps the item this way), read back, and written again by the next run if that was cut. OneDrive and Google Drive get a new version of the same item. What is sent stays in the state folder until it is known to be whole.
- **On its way.** A press of Sync on a computer reads the phone's file also within the minute after the last look, and then looks for a new size or time every 10 s for 90 seconds (`SyncService.pressed`), also in manual mode: the cloud needs that long to bring it.
- **Read from the front.** OneDrive on Android does not cut a file that gets shorter: the end of the one before stays behind the new one (user's phone, 26 Dec 2026). `Zip.open(…, true)` finds the end of the first ZIP in the file; what follows is not looked at.
- **A file is taken whole or not at all**: a number and tag at its start and in the list at its end, and the SHA-256 of every content. Numbers only go up, and an old file that a cloud still serves is left alone, also under the new time stamp: a stamp counts as read only when it is the same after the reading, and is read once more a minute later. One that is not whole, old or missing is waited for (a minute) before a computer writes it anew.
- **To the phone this is a storage like any other** (`{ kind: 'box' }`): base, conflicts, removals and limits are those of `sync.ts`. Each change it sends names the version it was made from, and the versions it sent before. If one of them is still in the storage, the change is taken; if not, both sides changed the file: the storage's version keeps the name, the phone's goes beside it, under a name every computer makes alike. A removal is taken only for the version that was removed, and many wait for a yes on the computer too.
- **No counts of changes** as in copies by hand: a note that reaches the second computer through the storage would be counted as its own change there, and then look changed on both sides. What a change was made from tells the same without that.
- **Several computers**: each run is sync, notes file, phone's file, sync again if that changed anything, then write what differs. Two may do it at once. A computer that finds a notes file it does not know syncs again before it writes, so a later number is never an older desk. `taken` in the notes file says up to which number the phone's changes are in the storage; until then the phone sends them again. The same words twice as conflict copies become one, and a copy of words that the phone has written further itself goes to history (`sent` in the notes file).
- **A phone file that cannot be read** is waited for in silence. After 10 minutes of it, the computer says so (`unread`, counted from the first unreadable file, however often a new one comes) until it reads one or the storage is disconnected; sync goes on. The phone says how many changed files no computer has taken in, and since when.
- **One phone.** A second one takes over only when nothing of the first is still on its way; the first then says so and stops.
- On the phone the pictures are read one at a time, and the file with them only when one is missing, in a second pass: notes never wait for pictures, in or out.
- The phone reads the notes file itself when its last look is over a minute old, and at each **Sync now**: a cloud's app may go on showing an old size and time.
- **Android** (`Documents.java`): the files are chosen in Android's own file window and the app keeps the permission for these three only, not the network. They are known by content and desk, never by name. Their content is streamed in Java. The choice survives Android stopping the app, also behind the file window. One that is lost is named in Settings and chosen again alone.
- Out of sight the phone's file layer never waits for a timer (Android gives a hidden page one a second), so that what was just written gets out before the app is frozen.
- **Open in Zotero** on the phone copies the title and starts `org.zotero.android`, which takes no links.

# Version 1.1

## Repeating meetings
- A meeting can have `time`, `end`, `place` and `repeat` (an iCalendar rule, e.g. `FREQ=WEEKLY;INTERVAL=2`, counted from `date`). Times are the user's own clock, without a zone. Older versions ignore these properties and keep them.
- **One note is the series and its first meeting.** Later dates are worked out, not written: no files until one is needed. **Write notes** on a date makes its note (`series`, `occurrence`), with title, time, place and people of the series, and an empty body. That note then stands for the date, also when it is moved to another day.
- Leaving out one date is `skip` on the series; ending it is `UNTIL` in the rule. Notes that were written always stay.
- A meeting's rule is one of a few forms, read by `ical.js` (`src/core/repeat.ts`). Calendars brought in have any rule: daily, weekly, monthly and yearly ones are worked out in `src/core/ics.ts`, period by period, so that each one ends (`ical.js` gives wrong dates or hangs on many); only the others go to `ical.js`. They are read in a worker with a time and memory limit: anyone can send an invitation with a rule that never ends.

## Calendar
- One screen with month, week and list: meetings, plain entries, tasks and drafts by their due date, and calendars brought in.
- A **plain entry** is a file in `Meetings/` with `event: true`: undo, history, sync and conflicts work as for meetings, and an older version shows it as one. `listMeetings` leaves it out. `madeFrom` names the note it was made from.
- **Calendars of Google, Outlook and others come in by their private link** (iCalendar), read only. No sign-in, no registered app. Only `https`; the link is kept in the state folder of the computer it was pasted on, encrypted where the system can, and never written in the desk, a log or an error.
- That computer writes what it found to `Calendar/<id>.json` (title, times, place; no descriptions, no guests), for the months from two before to thirteen after this one, and only when something changed. Other devices, the phone too, get it by sync and need no network. One file has one writer, so it cannot conflict.
- Removing a calendar wins: where its file was synced before and one side is now without it, it goes on both, also when the other side wrote it anew. Where both sides changed it, the other side's file is taken without asking. A first sync removes nothing, as for any file.
- It looks when the app opens, every 30 minutes while it is open, and on **Refresh**. When that fails, what was there stays, with a plain word about it.
- **To Google or Outlook**: Notebook opens the event filled in in the browser and the user saves it there, or saves an `.ics` file (the way for repeating ones in Outlook). An event that comes back from there with the same title and start is shown once.
- Agents can set the new fields of meetings. They get no tool for calendars brought in and never see a link.

# Version 1.3

## Reminders
- **Each device reminds by itself**, from the desk it holds. No server, no account, nothing is sent. So a phone knows what it last synced, and a computer that is off says nothing.
- `src/core/reminders.ts` (pure) makes them from the entries of the calendar: a time `before` a meeting, entry or linked event with a time; one message each morning with the tasks and drafts due that day, what is overdue, and whole-day events. Nothing on days without any. A date that is left out, a done task or a cancelled event gives none.
- **Asked once.** `on` is null until the user says yes or no, in one quiet line on Today; later in **Settings → Reminders**, for each device.
- **Computers**: Notebook must be running. Closing the window can leave it at work in the system's tray (`background`), and it can start with the computer (`startWithComputer`); both are off until chosen. A reminder that came while the computer slept is shown on waking if its meeting has not ended, else not.
- **Phone**: the page hands the next 30 days to Android each time the desk changes or syncs; Android shows them with the app closed and after a restart of the phone. New permissions of the app: notifications (asked by Android, when the user turns reminders on), exact alarms and start after a restart. Still none for the network.
- What is shown on a locked screen is the system's setting; the text has title, time and place only.
