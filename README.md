# Thesis Desk

Tasks, work, meetings, thoughts, papers and AI activity for researchers, on one calm screen.
"Thesis Desk" is a working name.

How to use it: `docs/guide/`. AI agents: `docs/agents.md`. Decisions: `docs/PLAN.md`.

## Install (Linux)

**Ubuntu and Debian: use the `.deb`.**

```sh
sudo apt install ./thesis-desk-<version>-amd64.deb
```

Installing a newer version over an older one keeps your notes and settings. So does removing the app.

The **AppImage** is for systems that let ordinary programs build a sandbox. Ubuntu 23.10 and later
do not: there the AppImage says so and stops. It never switches the sandbox off to get by.
`thesis-desk-….AppImage mcp` and `--help` still work.

Windows and macOS installers are built by CI. They are unsigned and have not been run yet.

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

The folders that hold settings and history keep their old names on purpose (`src/node/files.ts`), so
nothing is lost. Choose the name **before the first release** all the same: after a rename, unsaved
drafts and view choices stay behind, people sign in to OneDrive again, and on Linux the new package
installs next to the old one instead of replacing it.

## Icon

The source is `build/icon.svg`. After changing it, `npm run icons` redraws every size
(needs a display; on a server use `xvfb-run -a npm run icons`).

## Licences

`LICENSE`: all rights reserved. `THIRD-PARTY-LICENSES.txt` is written by `npm run licenses` and
installed with the app, next to Chromium's own `LICENSES.chromium.html`.

## Before a release

- Put the owner's name in `LICENSE`.
- Set `homepage` in `package.json` and the maintainer address in `scripts/names.cjs`.
- Buy signing certificates for Windows and macOS.
