# Notebook — Design Specification

Reference implementation: `docs/design/tokens.css`, `docs/design/mockup.html`, `docs/design/mockup.css`.
Target feel: a calm archival paper-and-ink desktop tool. The chrome stays warm-neutral so papers, the 8 Zotero highlight colours, and task urgency carry the colour.

---

## 1. Layout Rules

- **Window shell**: fixed left navigation rail (`210px`, shrinks to `196px` below `1180px`) + flexible main pane (`minmax(0, 1fr)`). Full viewport height (`100vh`); each pane scrolls independently.
- **Secondary sidebars**:
  - **Papers**: Zotero collection tree (`244px` wide; `214px` below `1180px`) next to the main paper list.
  - **Meetings / Thoughts**: note list (`276px`; `232px` below `1180px`) beside the Markdown editor (`max-width: 740px`).
- **Responsive targets (1000 px and 1600 px)**:
  - **Today**: 2-column hairline-split layout (`1.35fr 1fr`, `max-width: 1120px`) at both widths; left holds Do now, Working on, Coming up; right holds Papers, AI did this, Latest meetings & thoughts.
  - **Paper page**: 2-column split (`1.45fr 0.95fr`) above `1180px` (Imported notes on left; My notes, To do, Similar papers, References to explore on right). Stacks vertically with a top hairline rule below `1180px`.
  - **Work board**: 4 equal hairline-separated columns (`Now`, `Next`, `Later`, `Done`) at all desktop widths; zero horizontal scroll at `1000px`.
- **No card soup**: group content with `1px solid var(--border-subtle)` hairlines and uppercase `12px` section eyebrows (`--text-muted`, AA compliant) directly on `--bg-surface`. Shadows are restricted to `<dialog>` and `popover` overlays.
- **Typography**: system UI sans (`--font-sans`), serif (`--font-serif`) reserved for published paper titles and highlight excerpts to visually separate scholarship from desk chrome, monospace (`--font-mono`) for citekeys, DOIs, paths, and keycaps. Minimum text size is `12px` (`--text-xs`). Apply `font-variant-numeric: tabular-nums` to dates, years, counts, and page numbers.
- **Read-only boundary**: Imported Zotero highlights sit under an explicit read-only strip naming `Highlights/<key>.json` and stating that updating never touches My notes.

---

## 2. Components & States

All interactive elements use a `2px solid var(--focus-ring)` (`outline-offset: 2px`) `:focus-visible` ring and maintain WCAG AA contrast (`>= 4.5:1` text, `>= 3.0:1` UI borders/bars/glyphs) in both themes.

| Component | Variants / Native Element | States |
|---|---|---|
| **Rail nav item** | `<button>` with `16px` line SVG icon + label + optional count or unread dot | Default (`--text-secondary`), Hover (`--bg-hover`), Active (`aria-current="page"`, `--bg-selected`, semibold), Focus-visible |
| **Buttons** | Primary (`--btn-primary-bg` deep ink), Secondary (bordered `--bg-surface`), Ghost (borderless), Danger (`--danger-text` / `--danger-border`) | Default, Hover (subtle surface shift), Active, Disabled (`opacity: 0.5`), Focus-visible |
| **Segmented control** | Status pickers, source filters, agent mode (`Off` / `Can read` / `Can read and change`), sync method | Unselected (`--text-secondary`), Selected (`aria-pressed="true"`, `--bg-surface`, semibold) |
| **Inputs & dates** | Native `<input>`, `<select>`, `<textarea>`, `<input type="date">` | Default (`--border-default`), Hover (`--border-strong`), Focus (`--focus-ring`), Invalid (`--danger-border`) |
| **Task row** | Native checkbox + text + source link chip + due date / `<input type="date">` | Open, Overdue (`--danger-text` semibold), Due today (`--accent` semibold), Done (strikethrough + `--text-muted`) |
| **Paper status pill** | Always shape + text (distinguishable without colour): **Planned** (dashed ring), **Reading** (half-filled circle), **Read** (solid check circle) | Static badge in lists; one-click segmented selector on Paper page; "No status" plain muted text for un-triaged Zotero items |
| **Highlight block** | 8 tokens (`yellow` regular, `orange` definition, `gray` heading, `red` contradicting, `green` positive, `blue` interesting, `purple` negative/confusing, `magenta` positive/confusing): `3px` `--hl-*-bar` + `--hl-*-bg` wash + `--hl-*-text` category | Default, Filtered via legend chip, With optional Zotero comment or figure, Quick actions (`Make task`, `Add to explore`), Page link (`p. N ↗`) |
| **Work slip** | Flat bordered row inside a board column (`--bg-surface`, no resting shadow) | Default, Hover/Focus (`--border-strong`), Dragging (`--shadow-popover`), Keyboard/button column move (`←` / `→`, disabled at outer columns) |
| **Dialogs & popovers** | Native `<dialog>` (`Ctrl+K`, Quick add) and native `popover` (compact menus) | Closed, Open (`::backdrop` solid translucent scrim, **no blur/glass**), Active result item (`--bg-selected`) |
| **Status banners** | Full-width top strip (`--info-bg` offline, `--warning-bg` sync conflict, `--danger-bg` sync error) | Hidden when healthy; visible with one clear recovery button (`Retry sync`, `Review conflict`, `Open sync settings`) |
| **Broken-file & empty states** | Inline callout on affected screen; plain text + 1–3 direct action buttons (no illustrations) | Broken file shows exact file, line, reason, and "file was not changed" guarantee; empty state offers direct starters |

---

## 3. Keyboard Map

Every screen and action is reachable without a pointer.

| Shortcut | Scope | Action |
|---|---|---|
| `Ctrl+K` (`Cmd+K`) | Global | Open Search & Commands palette (`<dialog>`) |
| `Ctrl+N` (`Cmd+N`) | Global | Open Quick add (`<dialog>`) |
| `Ctrl+1` … `Ctrl+7` | Global | Switch screen: Today, Tasks, Papers, Work, Meetings, Thoughts, AI log |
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

- **It must work at 360 px wide**, without sideways scrolling of the page. Side by side becomes one below the other. A row of choices that does not fit scrolls inside itself; add its class to that rule.
- **Two widths.** Below 900 px: one thing at a time and the bar at the bottom. From 900 px (tablets): the desktop layout, with touch sizes.
- **One thing at a time.** A list and what is opened from it are two views. Put what is open in the route (`go({ screen, id })`), not in local state: Back then works by itself. Do not open the first item unasked (`onPhone`).
- **Back** closes the open `<dialog>`, then the open `popover`, then clicks the `[data-back]` button, then goes one route back. Use those and there is nothing to write. A way back in the top bar is a button with `icon="back"`; it becomes the arrow before the title.
- **Touch targets are 48 px** (`--touch`). `.btn`, `.input`, `.select`, `.seg-btn`, `.nav-item` and `button.link` already are. Something drawn smaller gets the room around it, as `.task-check` does.
- **Nothing may depend on hover, on dragging or on keys.** Show it, or give it a button. Leave shortcuts out of the text. In the graph a tap shows what hovering shows, and a second tap opens.
- **Top bar**: 56 px, title on the left, at most one filled button and one quiet one.
- **The rail**: the first four items are in the bar, the rest behind **More**. A new item needs nothing; order decides.
- **Bars, cut-outs and the keyboard** are kept free by the app's window (`MainActivity.java`). No `env(safe-area-inset-*)`, and nothing `fixed` to the bottom but the bar, sheets and toasts.
- **Writing fields** have 16 px text. While typing, the bar makes room.
- **Hide what needs a computer** (`!onPhone`): Zotero, importing, agents, choosing folders, starting programs. Show what they brought in. Say `THIS_DEVICE`, not "this computer".
- **Look at it** at 360 px, in light and dark, with the keyboard open.
