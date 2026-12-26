import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { logFault } from '../log.ts';
import { answer, type PuffinTool } from './puffin-tools.ts';

// What an agent of one turn can reach of the engine: Puffin's tools as an MCP server, and the hook that
// it runs before and after each of its own tools. Only on this computer, and only with the secret of
// this turn. An answer can take days, because it can wait for the user.

export interface TurnServer {
  /** The MCP server, with the header that it wants. */
  url: string;
  authorization: string;
  /** Where the hook posts what it gets. The secret is in it. */
  hookUrl: string;
  close(): void;
}

/** An answer can wait for the user this long, in seconds: a week. */
export const LONG_WAIT = 604_800;

/**
 * What an agent runs as a hook: gives the engine what the agent says about a tool, and the agent what the engine answers.
 * An agent can go on as if there was no hook when it gets nothing, or something else than JSON. So without a whole
 * answer this says no itself, with `refuse`, also just before the agent stops waiting. Only `kill -9` ends it without that.
 */
export const hookCommand = (url: string, refuse: string) =>
  `/bin/sh -c 'trap "" HUP INT TERM; answer=$(/usr/bin/curl -sS --fail --noproxy "*" --max-time $((${LONG_WAIT} - 5)) --data-binary @- "${url}") && case $answer in "{"*"}") printf "%s\\n" "$answer"; exit 0;; esac; ${refuse}'`;
export const NOT_CHECKED = 'Puffin could not check this, so it does not run.';

const MOST = 32 * 1024 * 1024;

export async function startTurnServer(tools: PuffinTool[], onHook: (input: Record<string, unknown>) => Promise<object>): Promise<TurnServer> {
  const secret = randomBytes(32).toString('hex');
  const authorization = `Bearer ${secret}`;
  const server = createServer((request, response) => {
    const isHook = request.url === `/hook/${secret}`;
    if (!isHook && (request.url !== '/mcp' || request.headers.authorization !== authorization)) return void response.writeHead(403).end();
    if (request.method !== 'POST') return void response.writeHead(405).end();
    handle(request, response, isHook ? onHook : (message) => onMessage(tools, message)).catch((error: unknown) => {
      logFault('answering an agent', error);
      // For the hook an error means that the tool does not run.
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${address}/mcp`,
    authorization,
    hookUrl: `${address}/hook/${secret}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function handle(request: IncomingMessage, response: ServerResponse, work: (input: Record<string, unknown>) => Promise<object | null>) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST) return void response.writeHead(413).end();
    parts.push(part);
  }
  const result = await work(JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>);
  if (result === null) return void response.writeHead(202).end();
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
}

/** The part of MCP that a server with only tools needs. Null for what wants no answer. */
async function onMessage(tools: PuffinTool[], { id, method, params }: Record<string, unknown>): Promise<object | null> {
  if (id === undefined) return null;
  const reply = (result: object) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
  const given = (params ?? {}) as { protocolVersion?: string; name?: string; arguments?: unknown };
  switch (method) {
    case 'initialize':
      return reply({ protocolVersion: given.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'puffin', version: '1' } });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: tools.map(({ name, description, input }) => ({ name, description, inputSchema: z.toJSONSchema(z.object(input), { io: 'input' }) })) });
    case 'tools/call': {
      const tool = tools.find(({ name }) => name === given.name);
      if (!tool) return fail(-32602, `There is no tool ${given.name}.`);
      const read = z.object(tool.input).safeParse(given.arguments ?? {});
      if (!read.success) return reply({ isError: true, content: [{ type: 'text', text: z.prettifyError(read.error) }] });
      return reply(await answer(tool.name, () => tool.call(read.data as never)));
    }
    default:
      return fail(-32601, 'Not supported.');
  }
}
