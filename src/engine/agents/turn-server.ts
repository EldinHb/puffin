import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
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

/** Only in memory, so that nobody else can answer a hook: not a program that takes our port after a crash, and not the agent. */
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
/** For the environment of an agent: how its hook knows that an answer is ours. */
export const HOOK_KEY = { PUFFIN_HOOK_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
/** An answer with a line that proves that it is ours, and to exactly this question. */
export function signed(asked: Buffer | string, answer: object): string {
  const text = JSON.stringify(answer);
  return `${text}\n${sign('sha256', Buffer.concat([Buffer.from(asked), Buffer.from(`\n${text}`)]), privateKey).toString('base64')}`;
}

/**
 * What an agent runs as a hook: gives the engine what the agent says about a tool, and the agent what the engine answers.
 * An agent can go on as if there was no hook when it gets nothing, or something else than JSON. So without a whole
 * answer that `signed` made this says no itself, with `refuse`, also just before the agent stops waiting. Only `kill -9`
 * ends it without that. All of it stays in memory: what is in a file, a command of the agent could change.
 *
 * With `asksOwnTurn` it asks the turn that its process is of, whose folder is in PUFFIN_TURN. A conversation of
 * Antigravity remembers the hooks of its earlier turns, and those would else ask a turn that is over.
 */
export const hookCommand = (url: string, refuse: string, asksOwnTurn = false) => `/bin/bash -c '${[
  'trap "" HUP INT TERM',
  'export LC_ALL=C',
  'ask=$(/bin/cat)',
  `key=\${PUFFIN_HOOK_KEY${asksOwnTurn ? `:-${HOOK_KEY.PUFFIN_HOOK_KEY}` : ''}}`,
  `set -- "${url}"`,
  ...(asksOwnTurn ? [`[ -z "$PUFFIN_TURN" ] || set -- -K "$PUFFIN_TURN/${HOOK_TARGET}"`] : []),
  `said=$(printf "%s" "$ask" | /usr/bin/curl -q -sS --fail --noproxy "*" --max-time $((${LONG_WAIT} - 5)) --data-binary @- "$@")`,
  'proof=${said##*[^A-Za-z0-9+/=]}',
  'answer=${said%?"$proof"}',
  'if printf "%s\\n%s" "$ask" "$answer" | /usr/bin/openssl dgst -sha256 -verify <(printf -- "-----BEGIN PUBLIC KEY-----\\n%s\\n-----END PUBLIC KEY-----\\n" "$key" | /usr/bin/fold -w 64) -signature <(printf "%s" "$proof" | /usr/bin/openssl base64 -d -A) >/dev/null 2>&1; then printf "%s\\n" "$answer"; exit 0; fi',
  refuse,
].join('; ')}'`;
/** In the folder of a turn: for curl, where its hook asks. Not in the environment, because it has the key in it. */
export const HOOK_TARGET = 'ask';
export const NOT_CHECKED = 'Puffin could not check this, so it does not run.';

const MOST = 32 * 1024 * 1024;

export async function startTurnServer(tools: PuffinTool[], onHook: (input: Record<string, unknown>) => Promise<object>): Promise<TurnServer> {
  const secret = randomBytes(32).toString('hex');
  const authorization = `Bearer ${secret}`;
  const server = createServer((request, response) => {
    const isHook = request.url === `/hook/${secret}`;
    if (!isHook && (request.url !== '/mcp' || request.headers.authorization !== authorization)) return void response.writeHead(403).end();
    if (request.method !== 'POST') return void response.writeHead(405).end();
    handle(request, response, isHook, isHook ? onHook : (message) => onMessage(tools, message)).catch((error: unknown) => {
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

async function handle(request: IncomingMessage, response: ServerResponse, isHook: boolean, work: (input: Record<string, unknown>) => Promise<object | null>) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST) return void response.writeHead(413).end();
    parts.push(part);
  }
  const asked = Buffer.concat(parts);
  const result = await work(JSON.parse(asked.toString('utf8')) as Record<string, unknown>);
  if (result === null) return void response.writeHead(202).end();
  response.writeHead(200, { 'content-type': 'application/json' }).end(isHook ? signed(asked, result) : JSON.stringify(result));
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
