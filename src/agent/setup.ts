import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CLI_NAME } from '../shared/app';
/** On Windows the command line has its own program in the installed app (scripts/windows-cli.cs). */
function installed(): string {
  const launcher = join(process.resourcesPath ?? '', 'bin', CLI_NAME + '.exe');
  return process.platform === 'win32' && existsSync(launcher) ? launcher : process.execPath;
}
/** Commands for the installed app. APPIMAGE is its original path, not the temporary mount. */
export function mcpSetup(command = process.env.APPIMAGE || installed()) {
  const args = ['mcp'];
  const config = JSON.stringify({ mcpServers: { 'notebook': { command, args } } }, null, 2);
  // Windows file names cannot hold a double quote, and cmd does not know single ones.
  const quote = (value: string) => process.platform === 'win32' ? '"' + value + '"' : "'" + value.replaceAll("'", "'\\''") + "'";
  return {
    command, args,
    claudeCode: 'claude mcp add --transport stdio notebook -- ' + quote(command) + ' mcp',
    antigravity: 'agy mcp add notebook -- ' + quote(command) + ' mcp',
    claudeDesktop: config,
    codex: '[mcp_servers.notebook]\ncommand = ' + JSON.stringify(command) + '\nargs = ["mcp"]',
  };
}
