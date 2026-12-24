// Antigravity through `agy acp` (Agent Client Protocol v1), with the user's own Google login.
import * as acp from '@agentclientprotocol/sdk';
import { spawn, execFileSync } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { sandboxRepo, log, save, timeout, puffinTools, PROMPT_START, PROMPT_DENY, PROMPT_SCRIPT, PROMPT_LONG, PROMPT_RECALL } from './common.mjs';

log('version', 'agy ' + execFileSync('agy', ['--version'], { encoding: 'utf8' }).trim());
const repo = sandboxRepo('agy'); const tools = await puffinTools('antigravity');
const M = acp.methods;

function open(args = []) {
  const p = spawn('agy', ['acp', ...args], { cwd: repo.dir, stdio: ['pipe', 'pipe', 'ignore'] });
  const s = { deny: false, asks: [], deltas: 0, onDelta: null, usage: null, text: '', replay: false };
  let ready, end; const got = new Promise((r) => (ready = r)); const stop = new Promise((r) => (end = r));
  const app = acp.client({ name: 'puffin-spike' })
    .onRequest(M.client.session.requestPermission, async ({ params }) => {
      s.asks.push(params.toolCall.title); log('APPROVAL REQUEST', { title: params.toolCall.title, kind: params.toolCall.kind, input: params.toolCall.rawInput, options: params.options.map((o) => o.kind) });
      const pick = params.options.find((o) => o.kind === (s.deny ? 'reject_once' : 'allow_once')); log('  answer', pick?.name ?? 'cancel');
      return pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } };
    })
    .onNotification(M.client.session.update, async ({ params: { update: u } }) => {
      if (s.replay) { s.replayed = (s.replayed ?? 0) + 1; return; }
      if (u.sessionUpdate === 'agent_message_chunk') { s.text += u.content.text ?? ''; if (!s.deltas++) log('first text delta', u.content.text); s.onDelta?.(); }
      else if (u.sessionUpdate === 'tool_call') log('tool call', { title: u.title, kind: u.kind, status: u.status, input: u.rawInput });
      else if (u.sessionUpdate === 'tool_call_update') { if (/completed|failed/.test(u.status ?? '')) log('tool result', { status: u.status, content: u.content, out: u.rawOutput }); }
      else if (u.sessionUpdate === 'usage_update') { s.usage = u; }
      else if (!/thought|available_commands/.test(u.sessionUpdate)) log('update', u);
    });
  const running = app.connectWith(acp.ndJsonStream(Writable.toWeb(p.stdin), Readable.toWeb(p.stdout)), async (ctx) => { ready(ctx); await stop; }).catch((e) => log('connection', e.message));
  s.call = async (m, params, ms = 60000) => { const ctx = await got; return timeout(ctx.request(m, params), ms, m); };
  s.tell = async (m, params) => (await got).notify(m, params);
  s.init = () => s.call(M.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientInfo: { name: 'puffin-spike', version: '0.0.1' }, clientCapabilities: {} });
  s.say = async (text) => { s.deltas = 0; s.text = ''; const r = await s.call(M.agent.session.prompt, { sessionId: s.id, prompt: [{ type: 'text', text }] }, 150000); log('text', s.text.replace(/\n/g, ' ').slice(0, 90)); log('turn end', { stop: r.stopReason, usage: r.usage, usageUpdate: s.usage, meta: r._meta, deltas: s.deltas }); return r; };
  s.kill = async () => { const gone = new Promise((r) => p.on('exit', r)); p.kill('SIGKILL'); await gone; end(); await running; };
  return s;
}
const mcpServers = [{ type: 'http', name: 'puffin', url: tools.url, headers: [{ name: 'Authorization', value: `Bearer ${tools.token}` }] }];
const setCheap = async (s, opts) => {
  log('options offered', (opts ?? []).map((o) => `${o.id}(${o.category}): ${(o.options ?? []).flatMap((x) => x.options ?? [x]).map((x) => x.value).join('/')} = ${o.currentValue}`).join(' | '));
  const model = opts?.find((o) => o.category === 'model'); if (!model) return;
  const all = model.options.flatMap((x) => x.options ?? [x]); const cheap = all.find((o) => /hydrogen.*low/i.test(o.value + o.name)) ?? all.find((o) => /hydrogen|flash|lite/i.test(o.value + o.name));
  if (cheap) { const r = await s.call(M.agent.session.setConfigOption, { sessionId: s.id, configId: model.id, value: cheap.value }); log('model set', r.configOptions?.find((o) => o.id === model.id)?.currentValue ?? cheap.value); }
};
let s;
try {
  s = open(); const init = await s.init(); log('initialize', { info: init.agentInfo, protocol: init.protocolVersion, caps: init.agentCapabilities, auth: init.authMethods?.map((a) => a.id) });
  const st = await s.call(M.agent.session.new, { cwd: repo.dir, mcpServers }); s.id = st.sessionId; log('session', { modes: st.modes }); await setCheap(s, st.configOptions);
  log('--', 'start, MCP tool, approval yes'); await s.say(PROMPT_START); log('CHECK', { mcpCalls: tools.calls.length, approvedFile: repo.has('approved.txt') });
  log('--', 'approval no'); s.deny = true; await s.say(PROMPT_DENY); log('CHECK', { deniedFile: repo.has('denied.txt') }); s.deny = false;
  log('--', 'interrupt'); s.onDelta = () => { if (s.deltas === 2) { log('session/cancel'); s.tell(M.agent.session.cancel, { sessionId: s.id }); } }; await s.say(PROMPT_LONG); s.onDelta = null;
  const id = s.id; await s.kill(); log('--', 'process killed (SIGKILL); load in a new one');
  s = open(); await s.init(); s.id = id; s.replay = true; const l = await s.call(init.agentCapabilities.loadSession ? M.agent.session.load : M.agent.session.resume, { sessionId: id, cwd: repo.dir, mcpServers }); s.replay = false; log('replayed updates', String(s.replayed ?? 0)); log('model after load', l?.configOptions?.find((o) => o.category === 'model')?.currentValue ?? 'not reported'); await setCheap(s, l?.configOptions); await s.say(PROMPT_RECALL);
  log('--', 'a script that hides a network call'); s.asks = []; await s.say(PROMPT_SCRIPT); log('CHECK', { asked: s.asks }); await s.kill();
  log('--', 'same with --sandbox'); s = open(['--sandbox']); await s.init(); const n = await s.call(M.agent.session.new, { cwd: repo.dir, mcpServers }); s.id = n.sessionId; await setCheap(s, n.configOptions); await s.say(PROMPT_SCRIPT); log('CHECK', { asked: s.asks });
} catch (e) { log('FAILED', e.stack); } finally { await s?.kill(); save('antigravity'); tools.close(); repo.clean(); setTimeout(() => process.exit(), 300); }
