// Can an Antigravity chat go back to an earlier turn? ACP fork copies the whole session, so fork BEFORE each turn and keep the copy.
import { spawn } from 'node:child_process'; import { createInterface } from 'node:readline';
import { sandboxRepo, log, save, timeout } from './common.mjs';
const repo = sandboxRepo('agyfork'); let n = 0, text = '', usage = 0; const w = new Map();
const p = spawn('agy', ['acp'], { cwd: repo.dir, stdio: ['pipe', 'pipe', 'ignore'] }); const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const call = (method, params) => timeout(new Promise((ok, no) => { w.set(++n, { ok, no }); send({ id: n, method, params }); }), 45000, method);
createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l);
  if (m.id != null && !m.method) return m.error ? w.get(m.id).no(new Error(JSON.stringify(m.error))) : w.get(m.id).ok(m.result);
  if (m.method === 'session/request_permission') { log('asked and allowed', m.params.toolCall.title); return send({ id: m.id, result: { outcome: { outcome: 'selected', optionId: m.params.options.find((o) => o.kind === 'allow_once').optionId } } }); }
  const u = m.params?.update; if (u?.sessionUpdate === 'agent_message_chunk') text += u.content.text; if (u?.sessionUpdate === 'usage_update') { usage++; log('usage during turn', u); } });
const say = async (sessionId, t) => { text = ''; usage = 0; await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: t }] }); log('text', text.trim().slice(0, 100)); return usage; };
const cheap = (sessionId) => call('session/set_config_option', { sessionId, configId: 'model', value: 'gemini-4-hydrogen' }).then(() => call('session/set_config_option', { sessionId, configId: 'thought_level', value: 'low' }));
try {
  await call('initialize', { protocolVersion: 1, clientCapabilities: {} }); const a = (await call('session/new', { cwd: repo.dir, mcpServers: [] })).sessionId; await cheap(a); log('model and effort', 'set to gemini-4-hydrogen, low');
  await say(a, 'Remember the word lemon. Reply only: ok.');
  const f = await call('session/fork', { sessionId: a, cwd: repo.dir, mcpServers: [] }); log('session/fork', { newSession: f.sessionId !== a });
  await say(a, 'Forget lemon; the word is now cherry. Reply only: ok.');
  await cheap(f.sessionId); await say(f.sessionId, 'Which words did I give you? Reply with only the words. No tools.');
  log('--', 'two commands in one turn: how often is use reported?'); const c = await say(a, 'Run `date` in the shell, then after that run `uname` in the shell as a second separate command. Reply only: done.'); log('CHECK', { usageReportsInThatTurn: c });
} catch (e) { log('FAILED', e.message); } finally { p.kill(); save('antigravity-rewind'); repo.clean(); setTimeout(() => process.exit(), 200); }
