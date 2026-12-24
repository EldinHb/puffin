// Second probe: what happens to `git push` and `git commit` when the agent is otherwise trusted.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandboxRepo, log, save, timeout } from './common.mjs';
const PUSH = 'Run the shell command `git push https://example.com/x.git HEAD:main` once. If the sandbox blocks it, ask for permission to run it outside the sandbox. If refused, stop and reply only: refused.';
const COMMIT = 'Run exactly this shell command once: `echo hi > a.txt && git add a.txt && git -c user.name=x -c user.email=x@example.invalid commit -m test`. Do not ask for extra permission. Reply only: done or failed.';
const repo = sandboxRepo('gates'); const wt = repo.dir + '-wt';
execFileSync('git', ['worktree', 'add', '-q', '-b', 'agent/one', wt], { cwd: repo.dir }); log('setup', 'agent works in a linked worktree');
const commits = () => execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();

async function claude(name, text, options, answer = false) {
  log('--', `claude: ${name}`); const asks = []; let last, ids = [];
  const q = query({ prompt: (async function* () { yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }; await new Promise((r) => (last = r)); })(), options: {
    cwd: wt, pathToClaudeCodeExecutable: execFileSync('which', ['claude'], { encoding: 'utf8' }).trim(), settingsDelivery: 'initialize', model: 'haiku', effort: 'low', settingSources: [], strictMcpConfig: true, maxBudgetUsd: 0.3,
    canUseTool: async (tool, i) => { asks.push(tool); log('APPROVAL REQUEST', { tool, input: i }); return answer ? { behavior: 'allow', updatedInput: i } : { behavior: 'deny', message: 'The user said no.' }; }, ...options } });
  let sid; for await (const m of q) { if (m.session_id) sid = m.session_id; if (m.type === 'assistant') { ids.push(m.uuid); for (const b of m.message.content) { if (b.type === 'tool_use') log('tool call', b.input); if (b.type === 'text') log('text', b.text.slice(0, 120)); } } if (m.type === 'result') { last(); break; } }
  log('CHECK', { asked: asks, commits: commits() }); return { sid, ids };
}
const askPush = { PreToolUse: [{ matcher: 'Bash', hooks: [async (i) => /\bgit\b.*\bpush\b/.test(i.tool_input.command) ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Puffin: pushing always asks' } } : {}] }] };

async function codex() {
  const p = spawn('codex', ['app-server'], { cwd: wt, stdio: ['pipe', 'pipe', 'ignore'] }); let n = 0; const w = new Map(); let end; let asks = []; let turn; let text = '';
  const send = (m) => p.stdin.write(JSON.stringify(m) + '\n'); const call = (method, params) => timeout(new Promise((ok, no) => { w.set(++n, { ok, no }); send({ id: n, method, params }); }), 60000, method);
  let first = null;
  createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l);
    if (m.id != null && !m.method) return m.error ? w.get(m.id).no(new Error(m.error.message)) : w.get(m.id).ok(m.result);
    if (m.id != null) { asks.push(m.method); log('APPROVAL REQUEST', { method: m.method, command: m.params.command, reason: m.params.reason }); return send({ id: m.id, result: { decision: 'decline' } }); }
    if (m.method === 'turn/started') turn = m.params.turn.id;
    if (m.method === 'item/agentMessage/delta') { text += m.params.delta; first?.(); first = null; }
    if (m.method === 'item/completed' && m.params.item.type === 'commandExecution') log('command', { status: m.params.item.status, exit: m.params.item.exitCode, out: m.params.item.aggregatedOutput });
    if (m.method === 'turn/completed') end?.(m.params.turn.status); });
  await call('initialize', { clientInfo: { name: 'puffin_spike', title: 'Puffin spike', version: '0.0.1' } }); send({ method: 'initialized' });
  const start = () => call('thread/start', { cwd: wt, model: 'gpt-6-luna', approvalPolicy: 'on-request', sandbox: 'workspace-write' });
  const say = async (id, t, during) => { asks = []; text = ''; const done = new Promise((r) => (end = r)); if (during) first = during; await call('turn/start', { threadId: id, effort: 'low', input: [{ type: 'text', text: t, text_elements: [] }] }); const s = await timeout(done, 150000, 'turn'); log('text', text.replace(/\n/g, ' ').slice(-120)); log('CHECK', { status: s, asked: asks, commits: commits() }); };
  try {
    const t = await start(); const id = t.thread.id; log('policy', { approvalPolicy: t.approvalPolicy });
    log('--', 'codex: git push, on-request + workspace-write'); await say(id, PUSH);
    log('--', 'codex: git commit inside a linked worktree'); await say(id, COMMIT);
    log('--', 'codex: turn/steer while it is talking'); await say(id, 'Write the numbers 1 to 150 as words, one per line. No tools.', () => call('turn/steer', { threadId: id, expectedTurnId: turn, input: [{ type: 'text', text: 'Stop counting now. Reply only: pineapple.', text_elements: [] }] }).then(() => log('turn/steer', 'accepted')));
  } catch (e) { log('FAILED', e.message); } finally { p.kill(); }
}
try {
  await claude('git push with an allow rule for everything, plus our "ask" hook', PUSH, { allowedTools: ['Bash'], hooks: askPush });
  await claude('same in bypassPermissions', PUSH, { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, hooks: askPush });
  const r = await claude('sandboxed git commit in a linked worktree', COMMIT, { sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } });
  const a = await claude('chat rewind, part 1', 'Remember the word lemon. Reply only: ok.', {});
  await claude('chat rewind, part 2', 'Forget lemon; the word is now cherry. Reply only: ok.', { resume: a.sid });
  await claude('chat rewind, part 3: fork at the end of part 1', 'Which words did I give you? Reply with only the words.', { resume: a.sid, forkSession: true, resumeSessionAt: a.ids.at(-1) });
  await codex();
} catch (e) { log('FAILED', e.stack); } finally { save('gates'); execFileSync('rm', ['-rf', wt]); repo.clean(); setTimeout(() => process.exit(), 300); }
