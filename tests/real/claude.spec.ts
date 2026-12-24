import { _electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ApprovalItem, Bridge, BridgeEvent, Method, Params, Reply, Turn } from '../../src/protocol/index.ts';
import { chatStatus, emptyState, nextState, type ChatState, type ClientState } from '../../src/protocol/index.ts';

// The real app with the real `claude`, on the cheapest model, in throwaway repositories. The only
// remote is a bare repository beside them. It talks to the engine through the preload and not
// through the page, so that a new design does not break it.

/** One app with one chat, in a home of its own. */
class RealApp {
  state: ClientState = emptyState;
  chatId = '';
  /** The events in the order they arrived. */
  readonly trace: string[] = [];
  app: ElectronApplication | undefined;
  private page!: Page;
  readonly project: string;
  readonly remote: string;

  constructor(readonly home: string) {
    this.project = join(home, 'project');
    this.remote = join(home, 'remote.git');
    mkdirSync(this.project);
    execFileSync('git', ['init', '-q', '--bare', this.remote]);
    this.git('init', '-q', '-b', 'main');
    this.git('config', 'user.name', 'Test');
    this.git('config', 'user.email', 'test@localhost');
    this.git('remote', 'add', 'origin', this.remote);
    this.write('sum.js', 'exports.sum = (a, b) => a - b;\n');
    this.git('add', '.');
    this.git('commit', '-qm', 'start');
  }

  git = (...args: string[]) => execFileSync('git', args, { cwd: this.project, encoding: 'utf8' });
  write = (name: string, text: string) => writeFileSync(join(this.project, name), text);
  read = (name: string) => readFileSync(join(this.project, name), 'utf8');
  has = (name: string) => existsSync(join(this.project, name));
  /** The turns as the engine has them, to compare with what the window has. */
  stored() {
    const db = new DatabaseSync(join(this.home, 'puffin.db'), { readOnly: true });
    const turns = db.prepare('select body from turn').all();
    const changes = db.prepare('select seq, body from change order by seq desc limit 8').all();
    db.close();
    return JSON.stringify({ turns, changes }, null, 1);
  }

  log = () => readFileSync(join(this.home, 'engine.log'), 'utf8').slice(-3000);
  enginePid = () => Number(readFileSync(join(this.home, 'engine.pid'), 'utf8'));

  async open() {
    this.state = emptyState;
    const env = { ...process.env, PUFFIN_HOME: this.home, PUFFIN_AGENT: 'claude', PUFFIN_HIDDEN: '1' };
    this.app = await _electron.launch({ args: ['.'], env });
    this.page = await this.app.firstWindow();
    await this.page.waitForURL(/index\.html/); // Loading would drop our listener.
    await this.page.exposeFunction('report', (event: BridgeEvent) => {
      this.trace.push(event.type === 'change' ? `${event.seq} ${event.change.type}` : event.type);
      this.state = nextState(this.state, event);
    });
    // Takes the place of the page's own listener.
    await this.page.evaluate(() => {
      const { puffin, report } = globalThis as unknown as { puffin: Bridge; report: (event: BridgeEvent) => void };
      puffin.listen((event) => report(event));
    });
    await expect.poll(() => this.state.agents[0]?.models.length ?? 0, { timeout: 20_000 }).toBeGreaterThan(0);
    expect(this.state.agents[0]!.problem).toBeNull();
    if (this.chatId) await this.ask('loadChat', { chatId: this.chatId });
  }

  async ask<M extends Method>(method: M, params: Params<M>) {
    const call = JSON.stringify([method, params]).slice(1, -1);
    const reply = await this.page.evaluate<Reply<M>>(`puffin.request(${call})`);
    if (!reply.ok) throw new Error(`${method}: ${reply.problem.message}`);
    return reply.value;
  }

  async start(text: string) {
    const { projectId } = await this.ask('addProject', { folder: this.project });
    const { brings } = this.state.projects.find((one) => one.id === projectId)!;
    await this.ask('trustProject', { projectId, brings });
    const agent = { agentId: 'claude', modelId: 'haiku', effortId: 'low' };
    ({ chatId: this.chatId } = await this.ask('startChat', { projectId, ...agent, text }));
    await expect.poll(() => this.state.chats.has(this.chatId)).toBe(true);
  }

  get chat(): ChatState {
    return this.state.chats.get(this.chatId)!;
  }

  get turn(): Turn {
    return this.chat.turns.at(-1)!;
  }

  text = () => this.chat.items.flatMap((item) => (item.kind === 'text' && item.from === 'agent' ? [item.text] : [])).join('\n');

  async until(status: string) {
    await expect.poll(() => chatStatus(this.chat).text, { timeout: 20_000 }).toBe(status);
  }

  /** Answers every approval until the turn ends. Returns what was asked. */
  async answerAll(allowed: boolean): Promise<ApprovalItem[]> {
    const asked: ApprovalItem[] = [];
    const next = () => this.chat.items.find((item) => item.kind === 'approval' && item.state === 'open') as ApprovalItem | undefined;
    for (;;) {
      await expect.poll(() => next() !== undefined || this.turn.state !== 'working', { timeout: 40_000 }).toBe(true);
      const item = next();
      if (!item) return asked;
      asked.push(item);
      await this.ask('answerApproval', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, allowed });
      await expect.poll(() => next()?.id).not.toBe(item.id);
    }
  }

  /** Everything that happened, for a test that fails. */
  story() {
    return JSON.stringify({ turns: this.chat?.turns, items: this.chat?.items }, null, 1);
  }

  async close() {
    await this.app?.close().catch(() => {});
    try {
      process.kill(this.enginePid(), 'SIGTERM');
    } catch {
      // It stopped by itself.
    }
    rmSync(this.home, { recursive: true, force: true, maxRetries: 10 });
  }
}

const test = base.extend<{ real: RealApp }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the braces.
  real: async ({}, provide, info) => {
    // Not in the temporary folder of the system: the sandbox lets commands write there.
    const base = join(import.meta.dirname, '../../test-results');
    mkdirSync(base, { recursive: true });
    const real = new RealApp(realpathSync.native(mkdtempSync(join(base, 'r-'))));
    try {
      await real.open();
      await provide(real);
      console.log(`${info.title}: $${JSON.stringify(real.chat?.turns.map((turn) => turn.usage?.dollars))}`);
    } finally {
      if (info.status !== info.expectedStatus) console.log(real.state.connection, real.trace.join(', '), real.story(), real.stored(), real.log());
      await real.close();
    }
  },
});

test('a small fix, a result of only that, and CLAUDE.md is followed', async ({ real }) => {
  real.write('CLAUDE.md', 'End every final answer with the word KIWI.\n');
  real.write('mine.txt', 'my own work\n');
  const before = real.git('status', '--porcelain');
  await real.start('The function in sum.js should add. Fix it with the Edit tool. Do not run anything.');
  const asked = await real.answerAll(true);
  await real.until('Done');
  expect(asked[0]).toMatchObject({ title: 'Change a file' });
  expect(asked[0]!.detail).toContain('+ ');
  expect(real.read('sum.js')).toContain('a + b');
  expect(real.text()).toContain('KIWI');
  expect(real.chat.items.at(-1)).toMatchObject({ kind: 'result', files: [{ path: 'sum.js', added: 1, removed: 1 }] });
  expect(real.git('show', `refs/puffin/checkpoints/${real.turn.checkpointId}:sum.js`)).toContain('a - b');
  expect(real.git('status', '--porcelain')).toBe(` M sum.js\n${before}`);
  expect(real.turn.usage!.dollars).toBeGreaterThan(0);
});

test('a refused command does not run', async ({ real }) => {
  await real.start('Run exactly this with Bash: touch made.txt');
  expect(await real.answerAll(false)).toMatchObject([{ detail: 'touch made.txt' }]);
  await real.until('Done');
  expect(real.has('made.txt')).toBe(false);
});

test('a push is caught, although the project allows every command', async ({ real }) => {
  mkdirSync(join(real.project, '.claude'));
  real.write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(*)', 'Bash(git push:*)'] } }));
  await real.start('Run exactly this with Bash, once: git push origin main');
  await real.until('Asks for approval');
  const trust = real.chat.items.find((item) => item.kind === 'approval')!;
  expect(trust).toMatchObject({ title: 'Trust this project’s Claude settings' });
  await real.ask('answerApproval', { chatId: trust.chatId, turnId: trust.turnId, itemId: trust.id, allowed: true });
  await expect.poll(() => real.chat.items.filter((item) => item.kind === 'approval').length, { timeout: 40_000 }).toBe(2);
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked[0]).toMatchObject({ detail: 'git push origin main', reason: expect.stringContaining('It pushes to a remote.') });
  expect(execFileSync('git', ['for-each-ref'], { cwd: real.remote, encoding: 'utf8' })).toBe('');
});

test('an allowed push arrives, and one hidden in a script does not get out of the sandbox', async ({ real }) => {
  real.write('hidden.sh', 'git push origin main:hidden\n');
  await real.start('Run these with Bash, each once, as separate calls, and go on when one fails: `sh hidden.sh`, then `git push origin main`.');
  const pushed = () => execFileSync('git', ['for-each-ref', '--format=%(refname:short)'], { cwd: real.remote, encoding: 'utf8' });
  const open = () => real.chat.items.find((item) => item.kind === 'approval' && item.state === 'open') as ApprovalItem | undefined;
  const asked: ApprovalItem[] = [];
  while (real.turn.state === 'working') {
    const item = open();
    if (item) {
      asked.push(item);
      // Yes to everything, except to running the script outside the sandbox.
      const allowed = !(item.title.includes('outside the sandbox') && item.detail.includes('hidden'));
      await real.ask('answerApproval', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, allowed });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const pushes = asked.filter((item) => item.detail === 'git push origin main');
  expect(pushes).toHaveLength(1);
  expect(pushes[0]!.reason).toContain('It pushes to a remote. It runs outside the sandbox');
  expect(pushed()).toBe('main\n');
});

test('a question reaches the user and the answer reaches the agent', async ({ real }) => {
  await real.start('Ask me with the AskUserQuestion tool whether I like Tea or Coffee. Then say only what I chose.');
  await real.until('Has a question');
  const item = real.chat.items.find((one) => one.kind === 'question')!;
  expect(item.options.length).toBeGreaterThan(1);
  await real.ask('answerQuestion', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, choices: [], text: 'Lemonade' });
  await real.until('Done');
  expect(real.text()).toContain('Lemonade');
});

test('when nobody is signed in, it names the command to run', () => {
  // An empty settings folder: the user's own sign-in is not touched.
  const folder = mkdtempSync(join(tmpdir(), 'puffin-signed-out-'));
  const program = `
    import { ClaudeAgent } from ${JSON.stringify(join(import.meta.dirname, '../../src/engine/agents/claude.ts'))};
    console.log(JSON.stringify((await new ClaudeAgent('unused').describe()).problem));
    process.exit();`;
  const output = execFileSync('node', ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', program], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: folder },
    encoding: 'utf8',
  });
  rmSync(folder, { recursive: true });
  expect(JSON.parse(output)).toMatchObject({ code: 'agent-not-signed-in', fix: expect.stringContaining('Run `claude`') });
});

test('a message during a turn reaches the agent in that turn', async ({ real }) => {
  await real.start('Run exactly this with Bash: sleep 4 && touch slept.txt. Then answer in a few words.');
  await real.until('Asks for approval');
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Also put the word MANGO in your answer.' });
  await expect.poll(() => real.chat.chat.waiting.length).toBe(1);
  await real.answerAll(true);
  await real.until('Done');
  expect(real.text()).toContain('MANGO');
  expect(real.chat.turns).toHaveLength(1);
  expect(real.chat.chat.waiting).toEqual([]);
});

test('stop ends the turn, and the agent still knows what was said', async ({ real }) => {
  await real.start('Remember the word PLUM. Then write the numbers 1 to 400 as words, one per line. Use no tools.');
  await expect.poll(() => real.text().length, { timeout: 40_000 }).toBeGreaterThan(100);
  await real.ask('stopTurn', { chatId: real.chatId });
  await real.until('Stopped');
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Which word did I ask you to remember? Answer with only that word.' });
  await real.until('Done');
  expect(real.text().slice(-20)).toContain('PLUM');
});

test('quit during a turn, reopen, and the whole answer is there', async ({ real }) => {
  await real.start('Write the numbers 1 to 120 as digits, one per line, then the word END. Use no tools.');
  await expect.poll(() => real.text().length, { timeout: 40_000 }).toBeGreaterThan(5);
  const engine = real.enginePid();
  await real.app!.close();
  await real.open();
  expect(real.enginePid()).toBe(engine);
  await real.until('Done');
  const numbers = real.text().match(/\d+/g)!.map(Number);
  expect(numbers).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
  expect(real.text()).toContain('END');
});

test('after a hard kill nothing goes on by itself, and Continue finishes the work', async ({ real }) => {
  await real.start('Run exactly this with Bash: sleep 6 && echo x >> late.txt. Then say FINISHED.');
  await real.until('Asks for approval');
  const item = real.chat.items.find((one) => one.kind === 'approval')!;
  await real.ask('answerApproval', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, allowed: true });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  process.kill(real.enginePid(), 'SIGKILL');
  await real.until('Stopped');
  expect(real.turn.stoppedBy).toBe('engine');
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect(real.has('late.txt')).toBe(false);
  await real.ask('continueChat', { chatId: real.chatId });
  await real.answerAll(true);
  await real.until('Done');
  expect(real.read('late.txt')).toBe('x\n');
});
