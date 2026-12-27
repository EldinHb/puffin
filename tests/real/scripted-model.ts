import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Call = { name: string; input: Record<string, unknown> };

/** What a script gives: the next tool calls, a text to end with, a failure of the service, or null for no answer at all. */
export type Next = Call[] | string | { status: number; headers?: Record<string, string>; error?: { type: string; message: string } } | null;

/** What the model is asked, as far as a script needs it. */
export interface Asked {
  /** How many tool results there are already. */
  results: number;
  /** All of the conversation as text. */
  text: string;
  tools: string[];
}

/**
 * Takes the place of the model for the real `claude`: it does what a script says, costs nothing and
 * is always the same.
 */
export async function scriptedModel(script: (asked: Asked) => Next) {
  const keys: unknown[] = [];
  const requests: string[] = [];
  let count = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (data: Buffer) => (body += data.toString()));
    request.on('end', () => {
      if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) return response.writeHead(404).end('{}');
      keys.push(request.headers['x-api-key'] ?? request.headers.authorization);
      requests.push(body);
      const { tools = [], messages, model } = JSON.parse(body) as { tools?: { name: string }[]; messages: unknown[]; model: string };
      const text = JSON.stringify(messages);
      // Requests without tools are for small things, such as a title.
      const next = tools.length ? script({ results: text.split('"type":"tool_result"').length - 1, text, tools: tools.map(({ name }) => name) }) : 'Title';
      if (next === null) return;
      if (typeof next === 'object' && 'status' in next) return response.writeHead(next.status, { 'content-type': 'application/json', ...next.headers }).end(JSON.stringify({ type: 'error', error: next.error ?? { type: 'invalid_request_error', message: 'the service said no' } }));
      const usage = { input_tokens: 1, output_tokens: 1 };
      const blocks =
        typeof next === 'string'
          ? [{ block: { type: 'text', text: '' }, delta: { type: 'text_delta', text: next } }]
          : next.map(({ name, input }) => ({
              block: { type: 'tool_use', id: `toolu_${++count}`, name, input: {} },
              delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
            }));
      const events = [
        { type: 'message_start', message: { id: `msg_${++count}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } },
        ...blocks.flatMap(({ block, delta }, index) => [
          { type: 'content_block_start', index, content_block: block },
          { type: 'content_block_delta', index, delta },
          { type: 'content_block_stop', index },
        ]),
        { type: 'message_delta', delta: { stop_reason: typeof next === 'string' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage },
        { type: 'message_stop' },
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      return response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { keys, requests, address, close: () => {
    server.closeAllConnections();
    server.close();
  } };
}

export const bash = (command: string): Call => ({ name: 'Bash', input: { command } });
