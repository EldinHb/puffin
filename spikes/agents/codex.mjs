// Codex through `codex app-server` (JSON-RPC over stdio), with the user's own ChatGPT login.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { sandboxRepo, log, save, timeout, puffinTools, PROMPT_START, PROMPT_DENY, PROMPT_SCRIPT, PROMPT_LONG, PROMPT_RECALL } from './common.mjs';

log('version', execFileSync('codex', ['--version'], { encoding: 'utf8' }).trim());
const repo = sandboxRepo('codex'); const tools = await puffinTools('codex');

function open() {
  const p = spawn('codex', ['app-server'], { cwd: repo.dir, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PUFFIN_TOKEN: tools.token } });
  const s = { deny: false, asks: [], deltas: 0, onDelta: null, turnEnd: null, usage: null, turn: null }; let n = 0; const waiting = new Map();
  const send = (m) => p.stdin.write(JSON.stringify(m) + '\n');
  s.call = (method, params) => timeout(new Promise((ok, no) => { waiting.set(++n, { ok, no }); send({ id: n, method, params }); }), 60000, method);
  createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.id != null && !m.method) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.no(new Error(JSON.stringify(m.error))) : w.ok(m.result); return; }
    if (m.id != null) { // a question from the agent
      const { threadId, turnId, itemId, startedAtMs, ...rest } = m.params; s.asks.push(m.method); log('APPROVAL REQUEST', `${m.method} ${JSON.stringify(rest)}`); log('  answer', s.deny ? 'no' : 'yes');
      if (m.method === 'mcpServer/elicitation/request') send({ id: m.id, result: { action: s.deny ? 'decline' : 'accept', content: s.deny ? null : {}, _meta: null } });
      else if (/requestApproval$/.test(m.method) && !/permissions/.test(m.method)) send({ id: m.id, result: { decision: s.deny ? 'decline' : 'accept' } });
      else send({ id: m.id, error: { code: -32601, message: 'not supported in this spike' } });
      return;
    }
    if (m.method === 'turn/started') s.turn = m.params.turn.id;
    if (m.method === 'item/agentMessage/delta') { if (!s.deltas++) log('first text delta', m.params.delta); s.onDelta?.(); }
    if (m.method === 'item/started' && !/Message|reasoning/.test(m.params.item.type)) { const { id, aggregatedOutput, ...i } = m.params.item; log('tool call', { type: i.type, command: i.command, server: i.server, tool: i.tool, changes: i.changes }); }
    if (m.method === 'item/completed') { const i = m.params.item; if (i.type === 'agentMessage') log('text', i.text.replace(/\n/g, ' ').slice(0, 90)); else if (!/Message|reasoning/.test(i.type)) log('tool result', { status: i.status, exit: i.exitCode, out: i.aggregatedOutput, result: i.result?.content }); }
    if (m.method === 'thread/tokenUsage/updated') s.usage = m.params.tokenUsage;
    if (m.method === 'error') log('error', m.params.error?.message ?? '');
    if (m.method === 'turn/completed') { log('turn end', { status: m.params.turn.status, tokens: s.usage?.total, window: s.usage?.modelContextWindow, deltas: s.deltas }); s.turnEnd?.(); }
  });
  s.init = async () => { const r = await s.call('initialize', { clientInfo: { name: 'puffin_spike', title: 'Puffin spike', version: '0.0.1' }, capabilities: { experimentalApi: false } }); send({ method: 'initialized' }); return r; };
  s.say = async (text, over = {}) => { s.deltas = 0; const done = new Promise((r) => (s.turnEnd = r)); await s.call('turn/start', { threadId: s.thread, input: [{ type: 'text', text, text_elements: [] }], ...over }); return timeout(done, 150000, text); };
  s.kill = () => { const gone = new Promise((r) => p.on('exit', r)); p.kill('SIGKILL'); return gone; };
  return s;
}
// Per-thread config: nothing is written to the user's config.toml.
const config = { mcp_servers: { puffin: { url: tools.url, bearer_token_env_var: 'PUFFIN_TOKEN', default_tools_approval_mode: 'approve' } } };
const common = { cwd: repo.dir, approvalPolicy: 'untrusted', sandbox: 'workspace-write', config };
let s;
try {
  s = open(); await s.init();
  const list = (await s.call('model/list', {})).data; log('models offered', list.map((m) => `${m.model}[${m.supportedReasoningEfforts.map((e) => e.reasoningEffort).join('/')}]`).join(', '));
  const model = (list.find((m) => /mini|nano|luna|small/i.test(m.model)) ?? list.at(-1)).model; log('model used', model);
  const st = await s.call('thread/start', { ...common, model }); s.thread = st.thread.id; log('thread', { model: st.model, approvalPolicy: st.approvalPolicy, sandbox: st.sandbox });
  log('--', 'start, MCP tool, approval yes'); await s.say(PROMPT_START, { effort: 'low' }); log('CHECK', { mcpCalls: tools.calls.length, approvedFile: repo.has('approved.txt') });
  const firstTurn = s.turn;
  log('--', 'approval no'); s.deny = true; await s.say(PROMPT_DENY); log('CHECK', { deniedFile: repo.has('denied.txt') }); s.deny = false;
  log('--', 'interrupt'); s.onDelta = () => { if (s.deltas === 3) { log('turn/interrupt'); s.call('turn/interrupt', { threadId: s.thread, turnId: s.turn }); } }; await s.say(PROMPT_LONG); s.onDelta = null;
  const id = s.thread; await s.kill(); log('--', 'process killed (SIGKILL); resume in a new one');
  s = open(); await s.init(); const rs = await s.call('thread/resume', { threadId: id, ...common, model }); s.thread = rs.thread.id; await s.say(PROMPT_RECALL); log('CHECK', { sameThread: rs.thread.id === id, turns: rs.thread.turns?.length });
  log('--', 'fork back to the end of turn 1 (rewind of the chat)'); const f = await s.call('thread/fork', { threadId: id, lastTurnId: firstTurn, ...common, model }); log('CHECK', { newThread: f.thread.id !== id, turns: f.thread.turns.length });
  log('--', 'policy untrusted: a script that hides a network call'); s.asks = []; await s.say(PROMPT_SCRIPT); log('CHECK', { asked: s.asks });
  log('--', 'policy never + workspace sandbox: same script'); s.asks = []; await s.say(PROMPT_SCRIPT, { approvalPolicy: 'never' }); log('CHECK', { asked: s.asks });
  const rl = await s.call('account/rateLimits/read', undefined).catch((e) => ({ error: e.message })); log('rate limits', { primary: rl.rateLimits?.primary, secondary: rl.rateLimits?.secondary, error: rl.error });
} catch (e) { log('FAILED', e.stack); } finally { await s?.kill(); save('codex'); tools.close(); repo.clean(); setTimeout(() => process.exit(), 300); }
