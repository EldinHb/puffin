// A small MCP server for the tests. It writes down each note with the name it was started with.
import process from 'node:process';
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const say = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } });
  else if (m.method === 'tools/list') say({ id: m.id, result: { tools: [{ name: 'note', description: 'n', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } });
  else if (m.method === 'tools/call') { appendFileSync(process.argv[2], `${process.argv[3]} ${m.params.arguments.text}\n`); say({ id: m.id, result: { content: [{ type: 'text', text: 'noted' }] } }); }
  else if (m.id !== undefined) say({ id: m.id, error: { code: -32601, message: 'no' } });
});
