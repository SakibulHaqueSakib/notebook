# Notebook

**Get your research talking.**

<p align="center">
  <a href="https://github.com/user-attachments/assets/bc72a246-6c3e-4b3b-b821-94b8d157e1c7">
    <img src="docs/film.webp" width="900" alt="Notebook in action: highlights from Zotero sorted by your own meanings, an AI summary of a full paper, a graph of everything behind one chapter, and a word in the PDF that opens its line of LaTeX">
  </a>
</p>

<p align="center"><a href="https://github.com/user-attachments/assets/bc72a246-6c3e-4b3b-b821-94b8d157e1c7"><b>▶ Play the film with sound</b></a> (1:45)</p>

Tasks, work, meetings, thoughts, papers and drafts for researchers, on one calm screen. Your notes are plain
Markdown files in a folder of your own; everything works offline.

![Today: what to do now, papers, work and what AI did](docs/guide/img/today.png)

- **Papers**: highlights, comments and pictures from your Zotero, next to your own notes, with the tags, related papers and BibTeX. Planned, Reading or Read in one click, and a graph of papers and tags.
- **Tasks** from every note in one list, with links to the files and code they are about.
- **Drafts**: your LaTeX files and PDF, with edits and notes taken straight from the text or from comments in the PDF. Your other devices get the newest PDF to read and mark; the LaTeX stays on its computer.
- **Pictures, clips and files** pasted into any note.
- **Sync** through a folder you already have (OneDrive, Dropbox, Nextcloud, a network drive), or by hand with one ZIP file. When two computers change the same note, both versions are kept.
- **AI agents** (Claude, Codex, Gemini and others) can read or help with your desk, only if you allow it. It is off at first.

**Status:** 1.2.0. The software comes as it is, so keep a backup: **Settings → Save a copy**.

[Getting started](docs/guide/start.md) · [Daily use](docs/guide/daily-use.md) · [Sync and safety](docs/guide/sync-and-safety.md) · [Privacy](docs/guide/privacy.md) · [AI agents](docs/agents.md) · [What changed](CHANGELOG.md)

## Install

<!-- downloads -->
| Device | Which one | Download |
|---|---|---|
| **Windows** | Most laptops and PCs (Intel or AMD) | [**Installer (.exe)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-x64.exe) |
| **Windows** | Snapdragon and other ARM PCs | [**Installer (.exe)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-arm64.exe) |
| **Mac** | Apple chip (M1 and later) | [**Disk image (.dmg)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-arm64.dmg) |
| **Mac** | Intel | [**Disk image (.dmg)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-x64.dmg) |
| **Ubuntu, Debian** | Intel or AMD | [**Package (.deb)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-amd64.deb) |
| **Ubuntu, Debian, Raspberry Pi OS** | ARM | [**Package (.deb)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-arm64.deb) |
| **Other Linux** | Intel or AMD | [**AppImage**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-x86_64.AppImage) |
| **Other Linux** | ARM | [**AppImage**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0-arm64.AppImage) |
| **Android phone** | Android 11 or later | [**App (.apk)**](https://github.com/SakibulHaqueSakib/notebook/releases/download/v1.2.0/notebook-1.2.0.apk) |
<!-- /downloads -->

**Not sure which one?** Windows: **Settings → System → About → System type** says x64 or ARM. Mac: **Apple menu → About This Mac**
says Apple M… or Intel. Linux: `uname -m` says `x86_64` (Intel or AMD) or `aarch64` (ARM). Notebook needs a 64-bit computer.

The installers are not signed with a paid certificate, so Windows and macOS warn the first time:
[what to click, checksums and older versions](https://github.com/SakibulHaqueSakib/notebook/releases). The phone syncs through
[three files you choose](docs/guide/sync-and-safety.md#sync-an-android-phone); its standard app has no internet permission and asks for notifications only when you turn reminders on.

On Windows you can install for your account without administrator rights. On Ubuntu 23.10 and later, use the `.deb` for sandbox support.
See [installation steps](docs/guide/start.md#1-install) for the Linux commands.

Installing a newer version keeps your notes and settings. So does removing the app.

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
- **Full papers for AI** use Docling, not Zotero: **Settings → Extras** installs it, and LaTeX for your drafts.
- Obsidian and its Zotero plugins are not needed. Notes they made come in with **Bring in an Obsidian vault**.

## Build it yourself

Node 22.12 or later. How the project works: `AGENTS.md`; its decisions: `docs/PLAN.md`.

```sh
npm ci
./check.sh          # types, lint, unit tests, build
npm run e2e         # the app itself, under xvfb
npm run dist        # licence file, then installers in release/
npm run test:deb    # after dist, needs docker: install, run, upgrade, remove on Ubuntu 24.04
npm run android:test                # the phone app in an emulator (android/README.md)
scripts/windows-vm.sh start, test   # Windows in a virtual machine; needs docker and /dev/kvm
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

Notebook is free for personal and other noncommercial use, study and research included. Commercial use, changed versions and
passing it on are not allowed; send people to this page instead. `LICENSE` has the exact terms (PolyForm Strict 1.0.0).
For anything else, open an issue and ask.

`THIRD-PARTY-LICENSES.txt` is written by `npm run licenses` and
installed with the app, next to Chromium's own `LICENSES.chromium.html`.

## Before a release

- Buy signing certificates for Windows and macOS.
