import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Asked, Call } from './scripted-model.ts';

interface Entry {
  type: string;
  role?: string;
}

/** What the reviewing model of Codex says in Auto, when it is asked. */
export type Review = (request: string) => 'allow' | 'deny';

/** The model began, and thinks on for as long as `codex` waits. */
export const THINKS = { thinks: true } as const;

/**
 * Takes the place of the model for the real `codex`, as scripted-model.ts does for `claude`. An error
 * is what the server answers instead, such as a limit that is reached.
 */
export async function scriptedCodex(script: (asked: Asked) => Call[] | string | null | typeof THINKS | { status: number; error: object; headers?: Record<string, string> }, review: Review = () => 'deny') {
  const requests: string[] = [];
  let count = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (data: Buffer) => (body += data.toString()));
    request.on('end', () => {
      if (!request.url?.endsWith('/responses')) return response.writeHead(404).end('{}');
      requests.push(body);
      const { input, text: format, model } = JSON.parse(body) as { input: Entry[]; text?: { format?: unknown }; model: string };
      const from = input.findLastIndex(({ type, role }) => type === 'message' && role === 'user');
      const asked = { results: input.slice(from).filter(({ type }) => type.endsWith('_output')).length, text: JSON.stringify(input), tools: [] };
      const outcome = format?.format ? review(asked.text) : null;
      const next = outcome ? JSON.stringify({ risk_level: outcome === 'deny' ? 'high' : 'low', user_authorization: 'low', outcome, rationale: 'As the test says.' }) : script(asked);
      if (next === null) return;
      if (typeof next === 'object' && 'thinks' in next) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        return response.write(`data: ${JSON.stringify({ type: 'response.created', response: { id: `resp_${++count}`, model } })}\n\n`);
      }
      if (typeof next === 'object' && 'status' in next) return response.writeHead(next.status, { 'content-type': 'application/json', ...next.headers }).end(JSON.stringify({ error: next.error }));

      const id = `resp_${++count}`;
      const items =
        typeof next === 'string'
          ? [{ type: 'message', role: 'assistant', id: `msg_${++count}`, content: [{ type: 'output_text', text: next }] }]
          : next.map(({ name, input: given }) => {
              if (name === 'web_search') return { type: 'web_search_call', id: `ws_${++count}`, status: 'completed', action: { type: 'search', ...given } };
              const [tool, namespace] = name.split('/').reverse();
              const call = { call_id: `call_${++count}`, name: tool, ...(namespace && { namespace }) };
              return typeof given.patch === 'string' ? { type: 'custom_tool_call', ...call, input: given.patch } : { type: 'function_call', ...call, arguments: JSON.stringify(given) };
            });
      const events: object[] = [
        { type: 'response.created', response: { id, model } },
        ...items.flatMap((item): object[] =>
          'content' in item
            ? [{ type: 'response.output_item.added', item: { ...item, content: [] } }, ...(next as string).split(/(?<= )/).map((delta) => ({ type: 'response.output_text.delta', item_id: item.id, delta })), { type: 'response.output_item.done', item }]
            : [{ type: 'response.output_item.done', item }],
        ),
        { type: 'response.completed', response: { id, usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 100, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1100 } } },
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
      return response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return {
    requests,
    address,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export const run = (cmd: string, more: object = {}): Call => ({ name: 'exec_command', input: { cmd, ...more } });
/** Asks to run it outside the sandbox. */
export const runOutside = (cmd: string): Call => run(cmd, { sandbox_permissions: 'require_escalated', justification: 'It needs more.' });
/** With the lines of the patch, without its frame. */
export const patch = (...lines: string[]): Call => ({ name: 'apply_patch', input: { patch: ['*** Begin Patch', ...lines, '*** End Patch', ''].join('\n') } });
/** The server of the model does this itself, so nothing goes back to it. */
export const search = (query: string): Call => ({ name: 'web_search', input: { query } });
export const tool = (server: string, name: string, input: object = {}): Call => ({ name: `mcp__${server}/${name}`, input: { ...input } });
