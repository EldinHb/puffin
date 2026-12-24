// Claude Code through the Agent SDK, driving the user's installed `claude` with its own login.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import { sandboxRepo, log, save, timeout, puffinTools, PROMPT_START, PROMPT_DENY, PROMPT_SCRIPT, PROMPT_LONG, PROMPT_RECALL } from './common.mjs';

const bin = execFileSync('which', ['claude'], { encoding: 'utf8' }).trim();
log('version', execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim() + ' via claude-agent-sdk 0.3.358');
const repo = sandboxRepo('claude'); const tools = await puffinTools('claude');

function open(extra = {}) {
  const queue = []; let wake; let closed = false;
  async function* input() { while (!closed) { if (queue.length) yield queue.shift(); else await new Promise((r) => (wake = r)); } }
  const s = { id: null, deny: false, asks: [], hooks: [], deltas: 0, onDelta: null, turnEnd: null };
  const q = query({ prompt: input(), options: {
    cwd: repo.dir, pathToClaudeCodeExecutable: bin, model: 'haiku', effort: 'low', includePartialMessages: true,
    settingSources: [], strictMcpConfig: true, permissionMode: 'default', maxBudgetUsd: 0.5,
    mcpServers: { puffin: { type: 'http', url: tools.url, headers: { Authorization: `Bearer ${tools.token}` } } },
    hooks: { PreToolUse: [{ hooks: [async (i) => { s.hooks.push(i.tool_name); log('hook PreToolUse', `${i.tool_name} ${JSON.stringify(i.tool_input)}`); return {}; }] }] },
    canUseTool: async (tool, i, o) => { s.asks.push(tool); log('APPROVAL REQUEST', { tool, input: i, title: o.title, reason: o.decisionReason }); log('  answer', s.deny ? 'deny' : 'allow'); return s.deny ? { behavior: 'deny', message: 'The user said no.' } : { behavior: 'allow', updatedInput: i }; },
    ...extra } });
  (async () => { try { for await (const m of q) {
    if (m.type === 'system' && m.subtype === 'init') { s.id = m.session_id; log('init', { model: m.model, permissionMode: m.permissionMode, mcp: m.mcp_servers }); }
    if (m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') { if (!s.deltas++) log('first text delta', m.event.delta.text); s.onDelta?.(); }
    if (m.type === 'assistant') for (const b of m.message.content) { if (b.type === 'tool_use') log('tool call', `${b.name} ${JSON.stringify(b.input)}`); if (b.type === 'text') log('text', b.text.replace(/\n/g, ' ').slice(0, 90)); }
    if (m.type === 'user' && Array.isArray(m.message.content)) for (const b of m.message.content) if (b.type === 'tool_result') log('tool result', b.content);
    if (m.type === 'result') { log('turn end', { subtype: m.subtype, terminal: m.terminal_reason, usd: m.total_cost_usd, in: m.usage?.input_tokens, cacheRead: m.usage?.cache_read_input_tokens, out: m.usage?.output_tokens, deltas: s.deltas }); s.turnEnd?.(m); }
  } } catch (e) { log('stream error', e.message); s.turnEnd?.(null); } })();
  s.q = q;
  s.say = (text) => { s.deltas = 0; const p = new Promise((r) => (s.turnEnd = r)); queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }); wake?.(); return timeout(p, 120000, text); };
  s.close = () => { closed = true; wake?.(); q.close(); };
  return s;
}
try {
  let s = open();
  const init = await timeout(s.q.initializationResult(), 60000, 'init');
  log('models offered', init.models.map((m) => `${m.value}[${(m.supportedEffortLevels ?? []).join('/')}]`).join(', '));
  log('--', 'start, MCP tool, approval yes'); await s.say(PROMPT_START); log('CHECK', { mcpCalls: tools.calls.length, approvedFile: repo.has('approved.txt') });
  log('--', 'approval no'); s.deny = true; await s.say(PROMPT_DENY); log('CHECK', { deniedFile: repo.has('denied.txt') }); s.deny = false;
  log('--', 'interrupt'); s.onDelta = () => { if (s.deltas === 3) { log('interrupt()'); s.q.interrupt(); } }; await s.say(PROMPT_LONG); s.onDelta = null;
  log('--', 'change model in the running session'); await s.q.setModel('sonnet'); await s.q.applyFlagSettings({ effortLevel: 'medium' }); log('setModel + effort', 'accepted'); await s.q.setModel('haiku');
  const id = s.id; s.close(); log('--', 'process closed; resume in a new one');
  s = open({ resume: id }); await s.say(PROMPT_RECALL); log('CHECK', { sameSession: s.id === id }); s.close();
  log('--', 'an allow rule from settings: is canUseTool still asked?');
  s = open({ allowedTools: ['Bash(touch *)'] }); await s.say(PROMPT_DENY); log('CHECK', { canUseToolAsked: s.asks.length, hookSaw: s.hooks, fileMade: repo.has('denied.txt') }); s.close();
  log('--', 'sandbox on: a script that hides a network call');
  s = open({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, failIfUnavailable: true } }); s.deny = true; await s.say(PROMPT_SCRIPT); log('CHECK', { asked: s.asks }); s.close();
} catch (e) { log('FAILED', e.stack); } finally { save('claude'); tools.close(); repo.clean(); setTimeout(() => process.exit(), 500); }
