# Connect an AI agent

Open Settings in Notebook and choose the agent access level.

- **Off** blocks all desk operations. This is the default.
- **Can read** lets agents see the overview, search, read notes and list tasks, papers and work.
- **Can read and change** also allows adding and completing tasks, changing paper status, adding paper notes, importing Zotero highlights, adding and updating work, adding thoughts and meetings, recording AI work and requesting sync.

An agent you allow to read can send what it reads to its AI provider. Choose access accordingly. Changes appear in AI log, where you can undo a change while the file is still as the agent left it. Agents cannot delete notes, change settings, connect storage or approve removals.

## Command line

On Linux with the deb package installed, run `notebook --help`. With an AppImage, use its full executable path in place of `notebook`, for example `"./Notebook.AppImage" --help`.

```sh
notebook list_tasks
notebook add_task '{"text":"Review draft","due":"2027-01-10"}' --json
notebook complete_task --help
```

The command-specific help describes the JSON input. Lists accept `limit` and `offset` and return the next offset when more items are available.

On Windows the command line is its own program inside the installed app, `%LOCALAPPDATA%\Programs\notebook\resources\bin\notebook.exe`. Use its full path; `Notebook.exe` itself is the window, and a prompt does not wait for it. Windows PowerShell drops the double quotes of JSON, so put `--%` before the command and write each quote inside the JSON as `\"`:

```powershell
$notebook = "$env:LOCALAPPDATA\Programs\notebook\resources\bin\notebook.exe"
& $notebook --% add_task "{\"text\":\"Review draft\"}" --json
```

## MCP

The installed executable starts an MCP server over standard input and output with the argument `mcp`. It can run alongside the desktop app. Use the full path to the AppImage or installed executable on systems where the command is unavailable on PATH.

Claude Code:

```sh
claude mcp add --transport stdio notebook -- notebook mcp
```

Claude Desktop configuration:

```json
{
  "mcpServers": {
    "notebook": {
      "command": "notebook",
      "args": ["mcp"]
    }
  }
}
```

Codex configuration:

```toml
[mcp_servers.notebook]
command = "notebook"
args = ["mcp"]
```

Restart or reconnect your AI client after adding the configuration. You can change the access level in Notebook at any time, including during an MCP session.
