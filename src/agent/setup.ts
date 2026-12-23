/** Commands for the installed app. APPIMAGE is its original path, not the temporary mount. */
export function mcpSetup(command = process.env.APPIMAGE || process.execPath) {
  const args = ['mcp'];
  const config = JSON.stringify({ mcpServers: { 'thesis-desk': { command, args } } }, null, 2);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  return {
    command, args,
    claudeCode: 'claude mcp add --transport stdio thesis-desk -- ' + quote(command) + ' mcp',
    claudeDesktop: config,
    codex: '[mcp_servers.thesis-desk]\ncommand = ' + JSON.stringify(command) + '\nargs = ["mcp"]',
  };
}
