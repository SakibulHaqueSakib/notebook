import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { summaryInstructions, tools } from './tools';

export async function startMcp(): Promise<void> {
  const server = new McpServer({ name: 'notebook', version: '1.0.0' }, { instructions: summaryInstructions });
  for (const [name, tool] of Object.entries(tools)) {
    server.registerTool(name, { description: tool.description, inputSchema: tool.schema }, async (args: unknown) => {
      const result = await tool.call(args);
      // A picture goes as image content, not as a long string in the text.
      const { image, ...value } = (result.ok ? result.value ?? {} : {}) as { image?: { data: string; mimeType: string } };
      const told = image ? { ok: true as const, value } : result;
      return { content: [{ type: 'text' as const, text: JSON.stringify(told) }, ...(image ? [{ type: 'image' as const, ...image }] : [])], structuredContent: told, isError: !result.ok };
    });
  }
  await server.connect(new StdioServerTransport());
  process.stdin.once('end', () => { void server.close().finally(() => process.exit(0)); });
}
