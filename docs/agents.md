# Connect an AI agent

Open Settings in Thesis Desk and choose the agent access level.

- **Off** blocks all desk operations. This is the default.
- **Can read** lets agents see the overview, search, read notes and list tasks, papers and work.
- **Can read and change** also allows adding and completing tasks, changing paper status, adding paper notes, importing Zotero highlights, adding and updating work, adding thoughts and meetings, recording AI work and requesting sync.

An agent you allow to read can send what it reads to its AI provider. Choose access accordingly. Changes appear in AI log, where you can undo a change while the file is still as the agent left it. Agents cannot delete notes, change settings, connect storage or approve removals.

## Command line

On Linux with the deb package installed, run `thesis-desk --help`. With an AppImage, use its full executable path in place of `thesis-desk`, for example `"./Thesis Desk.AppImage" --help`.

```sh
thesis-desk list_tasks
thesis-desk add_task '{"text":"Review draft","due":"2027-01-10"}' --json
thesis-desk complete_task --help
```

The command-specific help describes the JSON input. Lists accept `limit` and `offset` and return the next offset when more items are available.

## MCP

The installed executable starts an MCP server over standard input and output with the argument `mcp`. It can run alongside the desktop app. Use the full path to the AppImage or installed executable on systems where the command is unavailable on PATH.

Claude Code:

```sh
claude mcp add --transport stdio thesis-desk -- thesis-desk mcp
```

Claude Desktop configuration:

```json
{
  "mcpServers": {
    "thesis-desk": {
      "command": "thesis-desk",
      "args": ["mcp"]
    }
  }
}
```

Codex configuration:

```toml
[mcp_servers.thesis-desk]
command = "thesis-desk"
args = ["mcp"]
```

Restart or reconnect your AI client after adding the configuration. You can change the access level in Thesis Desk at any time, including during an MCP session.
