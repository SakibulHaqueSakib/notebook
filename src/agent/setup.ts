/** Commands for the installed app. APPIMAGE is its original path, not the temporary mount. */
export function mcpSetup(command = process.env.APPIMAGE || process.execPath) {
  const args = ['mcp'];
  const config = JSON.stringify({ mcpServers: { 'notebook': { command, args } } }, null, 2);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  return {
    command, args,
    claudeCode: 'claude mcp add --transport stdio notebook -- ' + quote(command) + ' mcp',
    antigravity: 'agy mcp add notebook -- ' + quote(command) + ' mcp',
    claudeDesktop: config,
    codex: '[mcp_servers.notebook]\ncommand = ' + JSON.stringify(command) + '\nargs = ["mcp"]',
  };
}
