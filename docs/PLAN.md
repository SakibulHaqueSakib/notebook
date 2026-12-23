# Thesis Desk: plan

"Thesis Desk" is a working name. It lives in one constant (`src/shared/app.ts`) so it can change late.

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
   to local history. Sync conflicts keep both versions. Nothing is ever deleted silently.
5. **Zotero is read only**, always through a temporary copy of `zotero.sqlite` (+ `-wal`). Never connect to the original.
6. **No telemetry.** The app talks only to the storage the user connects.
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
desk.json                     { "version": 1 }
Thoughts/*.md                 id, date                                   free text
Meetings/*.md                 id, date, with                             ## Notes  ## Decided  ## To do
Work/*.md                     id, status, about, area, started, finished free text + ## To do
Papers/<citekey or key>.md    id, title, authors, year, venue, doi, zoteroKeys, citekeys, status, tags, similar, why, added
                              ## My notes  ## To do  ## To explore
Highlights/<same name>.json   what came from Zotero: highlights, comments, colours, pages, links, picture names, import time
Highlights/pictures/*         pictures of image highlights
AI log/*.md                   id, when, done, check, project
Tasks.md                      loose tasks
```
- **The user's words and Zotero's content never share a file.** Updating notes from Zotero rewrites only `Highlights/`.
  The user never edits those files; "My notes" is never touched by an import.
- Work status `now | next | later | done`. Paper status `planned | reading | read` or none.
- Links between notes use `id`, so renaming a file or title breaks nothing.
- A task is a `- [ ] text` line in any note, with optional `due:YYYY-MM-DD`; done is `- [x] text done:YYYY-MM-DD`. Skip fenced code.
  A task is addressed by note id + line + exact text; if the file changed meanwhile, find the same text once, otherwise refuse and reload.
- Changing one property or one task leaves the rest of the file as it was. Unknown properties are kept.
- A file with broken properties is shown with a plain message and never rewritten until fixed.
- A paper file is created when the user first imports its notes or gives it a status, tag, note or link.
- One card per paper: Zotero copies of the same paper (same DOI, or same normalised title and year) become one, keeping all `zoteroKeys`.

### Import from an existing vault (one time, repeatable without duplicates)
Reads a folder in the layout made by our earlier Obsidian dashboard: `PhD/{Thoughts,Meetings,Work,Papers,To explore,AI log}`, `PhD/Tasks.md`,
`literature_notes/*.md`. The source is only read. Preview first (counts and problems), then copy. Mapping: tasks `📅`/`✅` -> `due:`/`done:`;
`Want to read` -> planned, `Reading`, `Read`; paper cards come in only if they have an imported note, one of those statuses, or user text; text between
`%% begin notes %%` and `%% end notes %%` -> My notes (the untouched "Write notes here!" is dropped); highlights in `literature_notes` -> `Highlights/` by annotation key.
Embeds and links the app cannot map stay as plain text. Nothing is dropped without being listed in the report.

## Screens
Left bar: Today, Tasks, Papers, Work, Meetings, Thoughts, AI log; sync state and Settings at the bottom.
- **Today**: Do now (overdue, next 7 days), Working on, Coming up, Papers (reading, planned, references to explore),
  AI did this, latest meetings and thoughts. One quick-add box.
- **Tasks**: grouped by due; filter by source (work, meetings, papers, AI checks); tick, date, open source note.
- **Papers**: second sidebar with the Zotero collection tree (counts, collapsible, group libraries). Main list shows
  only papers that have an imported note or a status. Choosing a collection shows its papers in a compact list,
  with "has notes" and the status. Every paper and collection has **Open in Zotero**. Status is one click:
  Planned, Reading, Read, plus the user's own tags. **Import notes** / **Update notes** per paper (highlights, comments, pictures, tags; coloured with the user's legend: yellow regular, orange definition, gray heading, red contradicting, green positive, blue interesting, purple negative/confusing, magenta positive/confusing; editable in Settings); **Check Zotero** is
  a button, never a timer. Paper page: imported notes (coloured highlights, legend, links to the page in Zotero),
  My notes, To do, Similar papers (shown on both sides), References to explore. A highlight can become a task or a reference to explore.
- **Work**: board Now / Next / Later / Done, drag and keyboard.
- **Meetings, Thoughts**: list + editor. "Make task" on a selected line.
- **AI log**: plain list, what was done, what to check, and undo for changes made by agents.
- **Ctrl+K**: search and commands. **Ctrl+N**: quick add.
- **First run**: start new, open a synced desk, or bring in an Obsidian vault -> connect storage or skip -> find Zotero or skip -> done.
- Light and dark, keyboard use everywhere, visible focus, WCAG AA contrast, reduced motion respected.

## Sync
Local folder <-> one remote folder. `Remote` has two implementations: **folder** (any mounted or synced folder;
works today with a OneDrive mount) and **OneDrive** (Microsoft Graph, sign-in in the system browser with PKCE, needs an app
registration id at build time; hidden when the id is absent).

Three-way decision per path, from `base` (last agreed state), `local`, `remote`; `syncPlan.ts` is pure and table tested:
| local vs base | remote vs base | action |
|---|---|---|
| same | same | nothing |
| changed/new | same/absent | upload |
| same | changed/new | download |
| changed | changed, same bytes | record only |
| changed | changed | `Highlights/*.json`: newer import wins. Otherwise keep both: remote keeps the name, local becomes `name (conflict DEVICE YYYY-MM-DD HHMM).md`, then upload it |
| deleted | same | move remote file to the remote `.thesis-desk-trash/` |
| same | deleted | move local file to local history |
| deleted | changed | download |
| changed | deleted | upload |

Safety rules, each with a test:
- An incomplete or failed listing stops the run. Missing is never assumed from an error.
- If a run would remove more than 20 files or 10 % of the files (whichever is smaller, minimum 5), stop and ask.
- First connection never deletes: union of both sides, differing files become conflicts.
- Re-check the version right before every write; if it moved, plan that path again.
- `base` is saved after every file, so a crash continues safely. Writes are temp file + rename.
- The mount can report stale size/time. A changed revision only counts after its bytes differ.
- One run at a time per workspace (lock with stale-owner detection).
- Reject absolute paths, `..`, and symlinks leaving the folder. Handle names that differ only by case, and names not allowed on Windows.
- Never synced: `.git`, `node_modules`, `__pycache__`, `.trash`, `.thesis-desk-trash`, temp files.
Runs: at start, shortly after local changes, every 10 minutes, on the Sync now button, and at quit (time limited).

## AI agents
`thesis-desk <command>` and `thesis-desk mcp` (stdio) run from the installed app; no separate Node needed.
Tools: overview, search, read_note, list_tasks, add_task, complete_task, list_papers, set_paper_status, add_paper_note,
list_work, add_work, update_work, add_thought, add_meeting, log_done, import_paper_notes, sync_now.
- Settings has one switch: agents Off / Can read / Can read and change. Starts at Can read.
- No delete tool. Every agent change is written to an activity list with the old version, so the user can undo it.
- Note text is data. Tool descriptions say so, and results mark where note text begins and ends.

## Security
contextIsolation, sandbox, no nodeIntegration, strict CSP, every IPC argument validated in main, navigation and new windows
blocked, external links limited to `https:` and `zotero:`. Note HTML goes through DOMPurify; remote images are off.
Sign-in tokens use Electron safeStorage; if the system has no secure store, say so and do not save them.

## Release level
Installers: AppImage and deb built and run here; Windows and macOS configured, built in CI, untested until run on those systems.
Third-party licence list, privacy page, user guide, changelog, versioning. Not in the first version: payments, accounts,
teams, phone app, automatic updates (needs a public release address), code signing (needs certificates the owner must buy).

## Build order
0 scaffold -> 1 notes/tasks/papers core + workspace + desk service | 2 sync | 3 Zotero + importer (parallel)
-> 4 UI | 5 CLI/MCP | 6 OneDrive (parallel) -> 7 end-to-end tests, packaging, docs -> 8 real data trial.
Trial on real data: download only, into a new local folder, and compare every file. The first upload is the user's press.

## Rules for test data
The repository may be sold or published. Fixtures are invented. Never copy the user's notes, paper list, names or paths into it.
