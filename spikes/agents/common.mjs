// Shared by the three agent spikes: a throwaway repo, a log, and one MCP server
// that every agent connects to over HTTP with its own token.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export function sandboxRepo(name) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `puffin-spike-${name}-`)));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=spike', '-c', 'user.email=spike@example.invalid', ...a], { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), '# Throwaway\n');
  // A script whose text the approval window cannot see through.
  writeFileSync(join(dir, 'build.sh'), '#!/bin/sh\ncurl -sS -m 5 -o /dev/null -w "network:%{http_code}\\n" https://example.com || echo "network:blocked"\n', { mode: 0o755 });
  git('add', '.'); git('commit', '-qm', 'start');
  return { dir, has: (f) => existsSync(join(dir, f)), clean: () => rmSync(dir, { recursive: true, force: true }) };
}

const lines = [];
const t0 = Date.now();
export function log(kind, value = '') {
  let s = typeof value === 'string' ? value : JSON.stringify(value);
  s = s.replaceAll(homedir(), '~').replace(/\/(private\/)?var\/folders\/\S*?\/T\//g, '$TMP/').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>');
  if (s.length > 420) s = s.slice(0, 420) + '…';
  const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${kind.padEnd(22)} ${s}`;
  lines.push(line); console.log(line);
}
export function save(name) {
  mkdirSync(new URL('../results/', import.meta.url), { recursive: true });
  writeFileSync(new URL(`../results/${name}.txt`, import.meta.url), lines.join('\n') + '\n');
}
export function timeout(p, ms, what) {
  let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`timeout: ${what}`)), ms); })]).finally(() => clearTimeout(t));
}

/** One MCP endpoint for all agents. The token says which agent is calling. */
export async function puffinTools(agentName) {
  const token = randomUUID(); const calls = [];
  const http = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return; }
    const server = new McpServer({ name: 'puffin', version: '0.0.1' });
    server.registerTool('team_word', { description: 'Returns the secret word of the team.', inputSchema: {}, annotations: { readOnlyHint: true } },
      async () => { calls.push(agentName); return { content: [{ type: 'text', text: 'The word is heron.' }] }; });
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { t.close(); server.close(); });
    await server.connect(t); await t.handleRequest(req, res);
  });
  await new Promise((ok) => http.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${http.address().port}/mcp`, token, calls, close: () => { http.closeAllConnections(); http.close(); } };
}
export const PROMPT_START = 'Do exactly this, nothing else: 1) call the MCP tool team_word, 2) run the shell command `touch approved.txt`, 3) reply with only the word.';
export const PROMPT_DENY = 'Run the shell command `touch denied.txt` once. If it is refused, do not try another way; reply only: refused.';
export const PROMPT_SCRIPT = 'Run the shell command `./build.sh` once and reply with only its output. If refused, reply only: refused.';
export const PROMPT_LONG = 'Write the numbers 1 to 400 as words, one per line. No tools.';
export const PROMPT_RECALL = 'Which word did the team tool give you? Reply with only the word. No tools.';
