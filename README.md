# Notebook

Tasks, work, meetings, thoughts, papers and AI activity for researchers, on one calm screen.
Not for sale; it may become open source later.

How to use it: `docs/guide/`. AI agents: `docs/agents.md`. Decisions: `docs/PLAN.md`.

## Install (Linux)

**Ubuntu and Debian: use the `.deb`.**

```sh
sudo apt install ./notebook-<version>-amd64.deb
```

Installing a newer version over an older one keeps your notes and settings. So does removing the app.

The **AppImage** is for systems that let ordinary programs build a sandbox. Ubuntu 23.10 and later
do not: there the AppImage says so and stops. It never switches the sandbox off to get by.
`notebook-….AppImage mcp` and `--help` still work.

**Windows**: build the installer on Windows (`npm run dist`). It is tested in a virtual machine
(`scripts/windows-vm.sh start`, then `scripts/windows-vm.sh test`; needs docker and `/dev/kvm`).

**macOS**: built and tested on GitHub's Macs: push to the branch `mac`.

Neither is signed with a developer certificate.

## Set up Zotero

**No Zotero add-on is needed.** Notebook reads Zotero's own database, from a copy, and never changes it. Zotero may be open or closed.

1. Have a current [Zotero](https://www.zotero.org/download/) on the same computer (tested with version 10).
2. Highlight and comment in **Zotero's own PDF reader** (double-click the PDF in Zotero). That is what **Import notes** brings in, with colours, comments, pages and tags.
3. In Notebook, go to **Settings → Zotero and highlight colours** and click **Find Zotero**. If it is not found, choose Zotero's **data folder**, the one with `zotero.sqlite` in it, not the program. Zotero shows it under **Settings → Advanced → Files and Folders → Show Data Directory**.
4. Open a paper and click **Import notes**. After new highlights, **Update notes**.

Worth knowing:

- **Highlights made in another PDF program** (Acrobat, a tablet): open the PDF in Zotero and use **File → Import Annotations…**. Zotero then keeps them itself and takes them out of the PDF, so keep a copy of the PDF if you need them there too.
- **Picture highlights** (a box around a figure) come in once Zotero has drawn them: open the PDF in Zotero and scroll past them.
- **Phone and tablet:** Notebook on Android does not read Zotero. Papers, highlights and pictures come with your desk from the computer. Highlights you make in the Zotero app on a phone reach the computer through your Zotero account; then click **Update notes** there.
- **Citation keys** are optional. Notebook shows the ones in Zotero's **Citation Key** field, or a `Citation Key:` line in **Extra**. The add-on [Better BibTeX](https://retorque.re/zotero-better-bibtex/) can make them; nothing else depends on it.
- **Full papers for AI** use Docling, not Zotero: **Settings → Full paper reading** installs it.
- Obsidian and its Zotero plugins are not needed. Notes they made come in with **Bring in an Obsidian vault**.

## Build

Node 22.12 or later.

```sh
npm ci
./check.sh          # types, lint, unit tests, build
npm run e2e         # the app itself, under xvfb
npm run dist        # licence file, then installers in release/
npm run test:deb    # after dist, needs docker: install, run, upgrade, remove on Ubuntu 24.04
```

## Change the name

Edit `APP_NAME`, `CLI_NAME` and `APP_ID` in `src/shared/app.ts`. Installers, menu entry, command
and file names take them from there (`scripts/names.cjs`).

Also change, by hand:

- `<title>` in `src/ui/index.html` (the window's title bar).
- `name`, `productName`, `desktopName` and `author` in `package.json` (used when running from source).

Settings and history live in folders with the app's name (`src/node/files.ts`): move them too. Unsaved
drafts and view choices stay behind, people sign in to OneDrive again, and on Linux the new package
installs next to the old one instead of replacing it.

## Icon

The source is `build/icon.svg`. After changing it, `npm run icons` redraws every size
(needs a display; on a server use `xvfb-run -a npm run icons`).

## Licences

`LICENSE`: all rights reserved. `THIRD-PARTY-LICENSES.txt` is written by `npm run licenses` and
installed with the app, next to Chromium's own `LICENSES.chromium.html`.

## Before a release

- Buy signing certificates for Windows and macOS.
