# Notebook — Design Specification

Reference implementation: `docs/design/tokens.css`, `docs/design/mockup.html`, `docs/design/mockup.css`.
Target feel: a calm archival paper-and-ink desktop tool that can be read with half-closed eyes: which screen, where each section begins, what is of one kind, what matters now. Colour is quiet and always means something.

---

## 1. Layout Rules

- **Window shell**: fixed left navigation rail (`210px`, shrinks to `196px` below `1180px`, foldable to `52px` icons-only) + flexible main pane (`minmax(0, 1fr)`). Full viewport height (`100vh`); each pane scrolls independently. Every desktop page fills the workspace up to `--content-max` (`2400px`) and centres evenly from about `2600px` on (e.g. `3440px`).
- **Secondary sidebars**:
  - **Papers**: Zotero collection tree (`244px` wide; `214px` below `1180px`, resizable) next to the main paper list (2 columns from `2000px`).
  - **Meetings / Thoughts / Summaries**: note list (`276px`; `232px` below `1180px`, resizable) beside the open note or summary pane.
- **Responsive targets (`1000px` through `3440px`)**:
  - **Today**: 2-column layout of sheets (resizable) below `1700px` (left: Do now, Working on, Coming up; right: On your calendar, Papers, AI did this, Latest meetings & thoughts); 3 columns from `1700px` (Do now; On your calendar, Working on, Coming up; Papers, AI did this, Latest meetings & thoughts).
  - **Open work item, meeting, thought, summary**: from `1180px` (when the editor pane is at least `800px` wide), the note fills the left column with prose wrapped to `--reading-max` (`110ch`), beside a right column (`clamp(320px, 34%, 480px)`) holding properties, series dates, tasks in this note, and what belongs to the work item (or summary details). Stacks vertically below `1180px`.
  - **Tasks, Drafts, Calendar list**: groups flow side by side in multi-column grids when there is room (`minmax(500px, 1fr)` for Tasks and Calendar list; `minmax(460px, 1fr)` for Drafts).
  - **AI log & Settings**: AI log flows in 2 columns from `1260px` and 3 from `1850px`. Settings sections flow in 2 columns from `1180px` and 3 from `2200px`.
  - **Paper page**: 2-column split (resizable) from `1200px` (Imported notes on left, with 2 highlight columns when the pane reaches `1050px`; My notes, To do, Similar papers, References to explore, BibTeX on right). Switches to tabs below `1200px`.
  - **Conflicts & Merge**: fill up to `--content-max`; Merge places differing properties beside the merged text from `1180px` with prose capped at `110ch`.
  - **Work board**: 4 equal columns, each a tray (`Now`, `Next`, `Later`, `Done`) at all desktop widths, capped at `--content-max` and centred on ultrawide displays; zero horizontal scroll at `1000px`.
- **Three surfaces**: the bar (`--bg-rail`), the desk (`--bg-canvas`: side lists, and what lies behind sections), the page you read (`--bg-surface`). Each is one clear step lighter, in both themes.
- **A section is a sheet** (`.sheet`) on the desk, with its headline first. One level only: inside a sheet there are rows and groups, never another sheet. Board columns are trays that hold slips. Shadows only on `<dialog>` and popovers.
- **Three headlines**, set once in the tokens and used everywhere:
  1. `--head-screen` (24 px bold): icon, title, one line of facts, and a line in the hue under it. `Screen` does this.
  2. `--head-section` (18 px bold): icon, title, count beside it; links and buttons at the far end. `SectionHead`.
  3. `--head-group` (14 px semibold, in the hue): a small mark, title, count and a thin line to the end. `GroupHead`, and the headings in the Papers tree.
  Rows below are 14 px regular. No small grey capitals.
- **Typography**: system UI sans (`--font-sans`), serif (`--font-serif`) reserved for published paper titles and highlight excerpts to visually separate scholarship from desk chrome, monospace (`--font-mono`) for citekeys, DOIs, paths, and keycaps. Minimum text size is `12px` (`--text-xs`). Apply `font-variant-numeric: tabular-nums` to dates, years, counts, and page numbers.
- **Read-only boundary**: Imported Zotero highlights sit under an explicit read-only strip naming `Highlights/<key>.json` and stating that updating never touches My notes.

### Kinds and their hues

Put `data-kind` on an element (`tasks papers work drafts meetings calendar thoughts ailog`; `late` for overdue, `none` for quiet) and everything in it takes that hue: `--kind`, `--kind-tile`, `--kind-wash`, `--kind-edge`. `KindIcon` sets it by itself. `<main>` has the open screen's kind; a menu gets its kind from `useMenu`, since it stands outside its row. Today and Settings are neutral.

- **One lightness, one low chroma** (OKLCH 0.47 / 0.085 light, 0.78 / 0.08 dark); only the hue differs. AA as text on all three surfaces.
- **Not to be taken for a highlight colour.** These are stronger (chroma 0.12 to 0.18, grey apart) and have another form: a wash with a bar on its left, around quoted words. A kind's hue is only ever in an icon tile, a headline, or the top edge or head of a sheet.
- **Not to be taken for overdue or a status.** No kind is red. Overdue has a `!`; statuses have their own shapes and a word.
- **Never colour alone.** The icon and the word are always there. For colour-blind eyes seven muted hues cannot all differ, so the order was chosen so that neighbours in the left bar do, for every kind of colour blindness. `tests/unit/look.test.ts` checks all of this.

### Three looks

**Settings → Look**, one for each computer (`src/ui/parts/look.ts`, in localStorage, so that it is there before the first paint). `data-look` on `<html>`. The markup and layout are the same in all; only tokens and a few rules in `style.css` differ. A new part must work in each.
- `clear`, the default: the hue is in icons, and a faint tint of it lies behind headlines, the top bar and the open row.
- `calm`: no tint; a 3 px edge in the hue on top of each sheet.
- `plain`: no hues for kinds, flat sections with a line under the headline. Overdue, statuses and highlights keep their colours.

---

## 2. Components & States

All interactive elements use a `2px solid var(--focus-ring)` (`outline-offset: 2px`) `:focus-visible` ring and maintain WCAG AA contrast (`>= 4.5:1` text, `>= 3.0:1` UI borders/bars/glyphs) in both themes.

| Component | Variants / Native Element | States |
|---|---|---|
| **Rail nav item** | `<button>` with the kind's icon in a tinted tile + label + optional count or unread dot | Default (`--text-secondary`), Hover (`--bg-hover`), Active (`aria-current="page"`: page surface, solid tile, mark at the left edge, semibold), Focus-visible |
| **Buttons** | Primary (`--btn-primary-bg` deep ink), Secondary (bordered `--bg-surface`), Ghost (borderless), Danger (`--danger-text` / `--danger-border`). Icon-only buttons (`+` to add in top bars, `←` back before the title, `⋯` for More on notes and rows, mind-map symbol for Graph / Show in graph) keep full accessible names and tooltips (`title`) on every device | Default, Hover (subtle surface shift), Active, Disabled (`opacity: 0.5`), Focus-visible |
| **Segmented control** | Sets something: agent mode, sync method, Write/Read, a paper's status. A box with the choice raised in it | Unselected (`--text-secondary`), Selected (`aria-pressed="true"`, `--bg-surface`, semibold) |
| **Tabs** | `<Segmented as="tabs">`: change what the page shows. List/Graph and Board/Graph use list and mind-map symbols alone (with accessible names and tooltips); Calendar's Month/Week/List and draft/paper tabs keep their words | Selected: underlined in the hue, semibold |
| **Filters** | `<Segmented as="filters">`: make a list shorter. Loose round chips with an icon or shape | Selected: double ring and tint in the hue, semibold |
| **Extras** | `#tag` in a round outline, `@citekey` in mono, venue in italics, date in tabular figures, count in a round tint | Static |
| **Inputs & dates** | Native `<input>`, `<select>`, `<textarea>`, `<input type="date">` | Default (`--border-default`), Hover (`--border-strong`), Focus (`--focus-ring`), Invalid (`--danger-border`) |
| **Task row** | Native checkbox + text + source link chip + due date / `<input type="date">` | Open, Overdue (`!` and `--danger-text` semibold), Due today (`--accent` semibold), Done (strikethrough + `--text-muted`) |
| **Paper status** | Circle + word: **Planned** (dashed ring), **Reading** (half-filled), **Read** (solid with tick), in amber, teal and green | The same control in the list and on the paper: all three always there, one click switches, a click on the chosen one clears it. The chosen one is filled in its hue; the others are grey. In the list they stand in one column of one width. What is new stands below; Update notes and Open in Zotero come beside it on hover or focus, in room that is kept, so nothing moves |
| **Work and draft stages** | `StageGlyph` + word. Work, squares: **Later** (dashed), **Next** (outline), **Now** (filled), **Done** (ticked). Drafts, a page that fills: **Writing**, **In review**, **Submitted**, then **Done** (ticked) | Static |
| **Highlight block** | 8 tokens (`yellow` regular, `orange` definition, `gray` heading, `red` contradicting, `green` positive, `blue` interesting, `purple` negative/confusing, `magenta` positive/confusing): `3px` `--hl-*-bar` + `--hl-*-bg` wash + `--hl-*-text` category | Default, Filtered via legend chip, With optional Zotero comment or figure, Quick actions (`Make task`, `Add to explore`), Page link (`p. N ↗`) |
| **Work slip** | Flat bordered row inside a board column (`--bg-surface`, no resting shadow) | Default, Hover/Focus (`--border-strong`), Dragging (`--shadow-popover`), Keyboard/button column move (`←` / `→`, disabled at outer columns) |
| **Graph dots** | One shape for each kind (`src/ui/papers/shapes.ts`): work a filled square, the largest and always named; task a diamond, paper a circle, file a triangle, draft a page, meeting a cross, thought a speech bubble. Hue as the kind's. In the papers' graph, circles show the reading status and squares are tags | Chosen (ring), Beside what is pointed at, Faint (hangs on one work item only, or done) |
| **Dialogs & popovers** | Native `<dialog>` (`Ctrl+K`, Quick add) and native `popover` (compact menus) | Closed, Open (`::backdrop` solid translucent scrim, **no blur/glass**), Active result item (`--bg-selected`) |
| **Status banners** | Full-width top strip (`--info-bg` offline, `--warning-bg` sync conflict, `--danger-bg` sync error) | Hidden when healthy; visible with one clear recovery button (`Retry sync`, `Review conflict`, `Open sync settings`) and an `×` Close button (dismissed until its text changes or the app restarts) |
| **Toast messages** | Compact status notice (`.toast`) with optional action (`Undo` / `Redo`) and an `×` Close button on all devices | Bottom-right on desktop; top under the top bar on a phone (above the sheet when More is open). Closing dismisses only the notice, never Undo history or saved words |
| **Broken-file & empty states** | Inline callout on affected screen; plain text + 1–3 direct action buttons (no illustrations) | Broken file shows exact file, line, reason, and "file was not changed" guarantee; empty state offers direct starters |

---

## 3. Keyboard Map

Every screen and action is reachable without a pointer.

| Shortcut | Scope | Action |
|---|---|---|
| `Ctrl+K` (`Cmd+K`) | Global | Open Search & Commands palette (`<dialog>`) |
| `Ctrl+F` (`Cmd+F`) | File, PDF, note | Open the find bar; again, or where there is no text to find in: Search & Commands |
| `Enter`, `F3` · `Shift+Enter`, `Shift+F3` · `Esc` | Find bar | Next match · previous match · close, the cursor stays at the match |
| `Ctrl+N` (`Cmd+N`) | Global | Open Quick add (`<dialog>`) |
| `Ctrl+1` … `Ctrl+9`, `Ctrl+0` | Global | Switch screen: Today, Tasks, Papers, Work, Drafts, Meetings, Thoughts, AI log, Summaries, Calendar |
| `Ctrl+,` | Global | Open Settings |
| `Esc` | Global | Close open `<dialog>`, `popover`, or clear inline search |
| `↑` / `↓` · `Enter` | Lists, trees, `Ctrl+K` | Move selection; open item |
| `←` / `→` | Zotero collection tree | Collapse / expand collection |
| `←` / `→` | Work board (focused slip) | Move work item to previous / next column |
| `Space` | Tasks (focused row) | Toggle task done / open |
| `Ctrl+Shift+T` | Meeting / Thought editor | Turn selected line into a task under `## To do` |

---

## 4. Wording Rules

Users are tired and busy. Use short, plain words in **sentence case** everywhere.

- **Direct verb labels**: `Update notes`, `Import notes`, `Check Zotero`, `Sync now`, `Make task`, `Open in Zotero`, `Keep both files`, `Undo`.
- **Plain errors & safety**: name the file, what happened, and reassure what stayed safe.
  - Prefer: `Could not read file properties in Meetings/2026-03-11 Lab check-in.md (line 3). The file was not changed.`
  - Avoid: `YAML frontmatter parsing exception!`
  - Prefer: `Nothing was deleted. Both copies were saved.`
  - Avoid: `Conflict detected — resolve immediately to prevent data loss.`
- **Quiet honesty**: avoid exclamation marks, jargon (`bi-directional semantic knowledge graph`, `telemetry-free`), emoji in chrome, or fake cheerfulness (`You're all caught up!`). Use `No overdue tasks` or `Your desk is ready`.
- **Consistent nouns**: always say `desk` (workspace), `My notes` (user Markdown), `Imported notes` (Zotero JSON), `local history` (backups), `AI log` (agent activity).

---

## 5. Motion

- **Tokens**: `--duration-fast: 100ms` (hover fills, borders, button states), `--duration-normal: 160ms` (toast fade, dialog entry), `--ease-out: cubic-bezier(0.2, 0, 0, 1)`.
- **What animates**: background/border colour transitions on interactive controls, subtle opacity on hover-revealed tree actions (`Open in Zotero`), and toast fade.
- **What never animates**: no spring/bounce physics, no staggered list entrances, no spinning chrome, no layout-shifting transforms on content rows.
- **Reduced motion**: `@media (prefers-reduced-motion: reduce)` sets `--duration-fast` and `--duration-normal` to `0ms` globally.

---

## 6. On a phone

One set of screens for both. `src/ui/phone.css` holds only what differs, each rule under `html.phone`, so it can never reach the desktop. Work on it without a phone: `npm run dev:web`, then open the page with `?phone` in the address at 360 × 730 px.

**When you make or change a screen**

- **It must work at 360 px wide** (including at 1.3× text size), without sideways scrolling of the page. Side by side becomes one below the other. A row of choices that does not fit scrolls inside itself (`.segmented`, `.legend-chips`); on a paper page, **Edit meanings** sits on its own line below `.legend-chips` inside the frame.
- **Two widths.** Below 900 px: one thing at a time and the bar at the bottom. From 900 px (tablets): the desktop layout, with touch sizes.
- **One thing at a time.** A list and what is opened from it are two views. Put what is open in the route (`go({ screen, id })`), not in local state: Back then works by itself. Do not open the first item unasked (`onPhone`).
- **Back** closes the open `<dialog>`, then the open `popover`, then clicks the `[data-back]` button, then goes one route back. Use those and there is nothing to write. A way back on any page uses `Button` with `icon="back"` before the title (via `Screen`'s `back` prop, or before the heading where there is no `Screen` top bar); it shows only the arrow on every device, keeping its accessible name and tooltip.
- **Touch targets are 48 px** (`--touch`). `.btn`, `.btn-icon`, `.input`, `.select`, `.seg-btn`, `.nav-item` and `button.link` already are. Something drawn smaller gets the room around it, as `.task-check` and toast buttons do.
- **Nothing may depend on hover, on dragging or on keys.** Show it, or give it a button. Leave shortcuts out of the text. In the graph a tap shows what hovering shows, and a second tap opens.
- **Top bar**: 56 px, back arrow before the title where needed, title on the left, round-cornered 48 px `+` primary add button and icon-only List/Graph tabs where present.
- **The rail**: the bottom bar stays visible at all times with the first four screens and **More** (three bars, `aria-expanded`). Pressing **More** opens a sheet directly above the bar holding only what is not in the bar (Search, the remaining screens, Sync, and Settings) with the shaded page visible behind it. Pressing **More** again, Back, the shade, or one of the four bar screens closes the sheet without disturbing the page's scroll position or typed words.
- **Messages (`.toast`)**: on a phone, appear at the top under the top bar (or at the top of the shade when the More sheet is open), compact and only as wide as needed, with an `×` close button and 48 px touch targets that do not inflate visual height. Never cover the bottom bar, the More sheet, Sync, or top bar buttons.
- **Bars, cut-outs and the keyboard** are kept free by the app's window (`MainActivity.java`). No `env(safe-area-inset-*)`, and nothing `fixed` to the bottom but the bar and sheet.
- **Writing fields** have 16 px text. While typing, the bar makes room.
- **Hide what needs a computer** (`!onPhone`): Zotero, importing, agents, choosing folders, starting programs. Show what they brought in. Say `THIS_DEVICE`, not "this computer".
- **Look at it** at 360 px, in light and dark, with the keyboard open.
