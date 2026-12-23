import { inspect } from 'node:util';
import { z } from 'zod';
import { CLI_NAME } from '../shared/app';
import { isTool, summaryInstructions, tools } from './tools';
import { startMcp } from './mcp';

export async function runAgent(args: string[]): Promise<number | undefined> {
  const [name, ...rest] = args;
  if (name === 'mcp' && !rest.length) { await startMcp(); return undefined; }
  if (!name || name === '--help' || name === '-h') {
    console.log(`Usage: ${CLI_NAME} COMMAND '[JSON object]' [--json]\n       ${CLI_NAME} mcp\n\n${summaryInstructions}\n\nCommands:\n` +
      Object.entries(tools).map(([key, tool]) => `  ${key}: ${tool.description}`).join('\n') +
      '\n\nUse COMMAND --help for its input schema.');
    return 0;
  }
  if (!isTool(name)) { console.error('Unknown command. Use --help.'); return 2; }
  const tool = tools[name];
  if (rest.includes('--help')) {
    console.log(tool.description + '\n' + JSON.stringify(z.toJSONSchema(tool.schema), null, 2));
    return 0;
  }
  const json = rest.includes('--json');
  const inputs = rest.filter(arg => arg !== '--json');
  let input: unknown;
  try {
    if (inputs.length > 1) throw new Error();
    input = JSON.parse(inputs[0] ?? '{}');
  } catch {
    console.error('Give one JSON object. Use COMMAND --help.');
    return 2;
  }
  if (name === 'get_paper_text' || name === 'get_paper_figure') process.env['NOTEBOOK_DOC_CLI'] = '1';
  const result = await tool.call(input);
  // A command line agent opens the file at `path`.
  if (result.ok && name === 'get_paper_figure') delete (result.value as { image?: unknown }).image;
  if (json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(inspect(result.value, { depth: null, colors: false, compact: false }));
  else console.error(result.problem.message);
  return result.ok ? 0 : result.problem.code === 'invalid' ? 2 : 1;
}
