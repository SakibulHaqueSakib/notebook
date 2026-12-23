# Working on Thesis Desk

Read `docs/PLAN.md` first; its decisions are fixed. If one looks wrong, say so in your result, don't work around it.

If you were started with a task id: the brief is `.agents/tasks/<id>.md`. Touch only the files it names.
Write `.agents/results/<id>.md`: what changed, what you checked and the real output, what is open. Read-only agents print it.
Don't commit, push, or add dependencies unless the brief says so.

- Node is `~/.local/opt/node-v22.24.0-linux-x64/bin` (put it first in PATH). No sudo, no system installs.
- `./check.sh` is the gate. Two attempts, then stop and report the exact error.
- Never read or write the user's real Obsidian vault, `~/Zotero`, or the OneDrive mount unless the brief says so.
  Never open `obsidian://` or `zotero://` links in a test: they reach the user's running programs.
- Run Electron tests with their own HOME, XDG_* folders and `xvfb-run`.
- Fixtures are invented data. No names, paper lists, or paths from this computer.
- Simplest code that does the job. No speculative abstractions. Text shown to users: short, plain words.
- Stop only the processes you started.
