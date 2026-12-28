import { _electron, expect, test as base, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ApprovalItem, Attachment, Bridge, BridgeEvent, Method, Params, Reply, Turn } from '../../src/protocol/index.ts';
import { chatStatus, emptyState, nextState, repositoriesOf, type ChatState, type ClientState } from '../../src/protocol/index.ts';
import { callsIn, closedEnv, FAKE_TOKEN } from './closed.ts';
import { scriptedAntigravity } from './scripted-antigravity.ts';
import { scriptedCodex } from './scripted-codex.ts';
import { scriptedModel, type Asked, type Call, type Next } from './scripted-model.ts';

// The real app with the real agents, in throwaway repositories. The only remote is a bare
// repository beside them. It talks to the engine through the preload and not through the page, so
// that a new design does not break it.

/** One app with one chat, in a home of its own. */
export class RealApp {
  state: ClientState = emptyState;
  chatId = '';
  /** Whether `start` first commits everything, so that the copy has it. */
  commitsFirst = true;
  /** For the project that `start` opens. */
  sandbox = false;
  /** For the chat that `start` makes. The default of the agent when it is not set. */
  modeId: string | undefined;
  /** Other repositories for the project that `start` opens, by the name of their folder in the home. */
  beside: { name: string; access: 'change' | 'read'; sandbox?: boolean }[] = [];
  /** A script that the app loads first, to spoil something. */
  loads: string | undefined;
  /** Files for the first message, from `add`. */
  files: string[] = [];
  /** Which agent, with its cheapest model. */
  agent = { agentId: 'claude', modelId: 'haiku', effortId: 'low' };
  /** The events in the order they arrived. */
  readonly trace: string[] = [];
  app: ElectronApplication | undefined;
  /** With what `open` was called, to do that again. */
  last: Record<string, string> = {};
  private readonly closing: (() => void)[] = [];
  private page!: Page;
  /** Puffin's data. Beside the project, because the agent may not see it. */
  readonly data: string;
  readonly project: string;
  /** What `start` opened. */
  private folder: string;
  readonly remote: string;

  constructor(readonly home: string) {
    this.data = join(home, 'data');
    this.project = this.folder = join(home, 'project');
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

  /** Where the agent works: the copy of the chat, once it has one. */
  get place(): string {
    return this.chat?.chat.repositories[0]?.worktree?.folder ?? this.folder;
  }

  git = (...args: string[]) => execFileSync('git', args, { cwd: this.place, encoding: 'utf8' });
  write = (name: string, text: string) => {
    mkdirSync(dirname(join(this.place, name)), { recursive: true });
    writeFileSync(join(this.place, name), text);
  };
  read = (name: string) => readFileSync(join(this.place, name), 'utf8');
  has = (name: string) => existsSync(join(this.place, name));
  /** The turns as the engine has them, to compare with what the window has. */
  stored() {
    const db = new DatabaseSync(join(this.data, 'puffin.db'), { readOnly: true });
    const turns = db.prepare('select body from turn').all();
    const changes = db.prepare('select seq, body from change order by seq desc limit 8').all();
    db.close();
    return JSON.stringify({ turns, changes }, null, 1);
  }

  log = () => readFileSync(join(this.data, 'engine.log'), 'utf8').slice(-3000);
  enginePid = () => Number(readFileSync(join(this.data, 'engine.pid'), 'utf8'));

  async open(more: Record<string, string> = {}) {
    this.state = emptyState;
    this.last = more;
    const env = { ...closedEnv(this.home, more), PUFFIN_HOME: this.data, PUFFIN_AGENT: 'claude', PUFFIN_HIDDEN: '1' };
    this.app = await _electron.launch({ args: [...(this.loads ? ['-r', this.loads] : []), '.'], env });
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
    await expect.poll(() => this.described?.models.length ?? 0, { timeout: 20_000 }).toBeGreaterThan(0);
    // `claude` can say for some seconds that nobody is signed in, while somebody is. Puffin asks again by itself.
    await expect.poll(() => this.described!.problem, { timeout: 45_000 }).toBeNull();
    if (this.chatId) await this.ask('loadChat', { chatId: this.chatId });
  }

  /**
   * Starts again with a model that does what a script says, and with Claude settings of its own, so
   * that nothing of the user is touched. Each message starts the script again.
   */
  async openScripted(script: Call[][] | ((asked: Asked) => Next), settings: object = {}, env: Record<string, string> = {}) {
    const own = join(this.home, 'own-settings');
    const answer = Array.isArray(script) ? ({ results }: Asked) => (script.flat()[results] ? [script.flat()[results]!] : 'Ready.') : script;
    // A script names files in the project, and means those in the copy of the chat. With @project it means the user's.
    const model = await scriptedModel((asked) => JSON.parse(JSON.stringify(answer(asked)).replaceAll(this.folder, () => this.place).replaceAll('@project', () => this.project)) as Next);
    this.closing.push(model.close);
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'settings.json'), JSON.stringify({ apiKeyHelper: 'echo key-from-the-helper', env: { ANTHROPIC_BASE_URL: model.address }, ...settings }));
    await this.quit();
    await this.open({ ...env, CLAUDE_CONFIG_DIR: own });
    return model;
  }

  /** The same for Codex, with settings of its own. Nobody has to be signed in for this. */
  async openCodex(script: Call[][] | Parameters<typeof scriptedCodex>[0], { settings = '', env = {}, review }: { settings?: string; env?: Record<string, string>; review?: Parameters<typeof scriptedCodex>[1] } = {}) {
    const own = join(this.home, 'codex');
    const model = await scriptedCodex(Array.isArray(script) ? ({ results }) => script.flat()[results] ? [script.flat()[results]!] : 'Ready.' : script, review);
    this.closing.push(model.close);
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'config.toml'), `model_provider = "scripted"\n${settings}\n[model_providers.scripted]\nname = "scripted"\nbase_url = "${model.address}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
    if (this.app) await this.quit();
    await this.open({ ...env, CODEX_HOME: own });
    return model;
  }

  /** The same for Antigravity, in a home of its own with these settings. */
  async openAntigravity(script: Call[][] | Parameters<typeof scriptedAntigravity>[0], { settings = {}, appSettings = {}, env = {} }: { settings?: object; /** Of all apps of Antigravity. */ appSettings?: object; env?: Record<string, string> } = {}) {
    const own = join(this.home, 'own-home');
    const answer = Array.isArray(script) ? ({ results }: Asked) => (script.flat()[results] ? [script.flat()[results]!] : 'Ready.') : script;
    const model = await scriptedAntigravity((asked) => JSON.parse(JSON.stringify(answer(asked)).replaceAll('@copy', () => this.place)) as Call[] | string | null);
    this.closing.push(model.close);
    mkdirSync(join(own, '.gemini/antigravity-cli'), { recursive: true });
    writeFileSync(join(own, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ modelProvider: 'gemini', ...settings }));
    mkdirSync(join(own, '.gemini/config'), { recursive: true });
    writeFileSync(join(own, '.gemini/config/config.json'), JSON.stringify({ userSettings: appSettings }));
    if (this.app) await this.quit();
    await this.open({ ...env, HOME: own, GEMINI_API_KEY: FAKE_TOKEN, GOOGLE_GEMINI_BASE_URL: model.address });
    return model;
  }

  get described() {
    return this.state.agents.find(({ id }) => id === this.agent.agentId);
  }

  /** The app and the engine. */
  async quit() {
    const engine = this.enginePid();
    await this.app!.close();
    end(engine);
    await expect.poll(() => isAlive(engine)).toBe(false);
  }

  /** What came out of the step with this in its detail. */
  output(detail: string) {
    const step = this.chat.items.find((item) => item.kind === 'step' && item.detail?.includes(detail));
    return step?.kind === 'step' ? `${step.state}: ${step.output}` : undefined;
  }

  async ask<M extends Method>(method: M, params: Params<M>) {
    const call = JSON.stringify([method, params]).slice(1, -1);
    const reply = await this.page.evaluate<Reply<M>>(`puffin.request(${call})`);
    if (!reply.ok) throw new Error(`${method}: ${reply.problem.message}`);
    return reply.value;
  }

  /** Adds a file for a message, as the window does. */
  async add(path: string): Promise<Attachment> {
    const { file, video } = await this.ask('addFile', { file: { from: path } });
    if (video === null) return file;
    const stills = await this.page.evaluate((one) => (globalThis as unknown as { puffin: Bridge }).puffin.stillsOf(one), video);
    return (await this.ask('addStills', { fileId: file.id, stills })).file;
  }

  /** The agent gets a copy of what is committed, and the ignored files that the user listed. Here that is everything. */
  async start(text: string, folder = this.project, limit?: number) {
    this.folder = folder;
    const copies = this.commitsFirst && this.isGit(folder) ? this.commitAll() : [];
    const { projectId } = await this.ask('addProject', { folder });
    const { id: repositoryId, brings } = this.repository(projectId);
    await this.ask('trustRepository', { repositoryId, brings });
    await this.ask('updateRepository', { repositoryId, sandbox: this.sandbox, copies });
    const repositories = [{ repositoryId, access: 'change' as 'change' | 'read' }];
    for (const { name, access, sandbox = false } of this.beside) {
      const other = await this.ask('addProject', { folder: join(this.home, name) });
      const { id, brings: found } = this.repository(other.projectId);
      await this.ask('trustRepository', { repositoryId: id, brings: found });
      await this.ask('updateRepository', { repositoryId: id, sandbox });
      repositories.push({ repositoryId: id, access });
    }
    if (this.beside.length) await this.ask('updateProject', { projectId, repositories });
    const agent = { ...this.agent, modeId: this.modeId };
    ({ chatId: this.chatId } = await this.ask('startChat', { projectId, ...agent, text, limit, ...(this.files.length && { files: this.files }) }));
    await expect.poll(() => this.state.chats.has(this.chatId)).toBe(true);
  }

  private isGit(folder: string) {
    try {
      return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: folder, stdio: 'pipe' }).length > 0;
    } catch {
      return false;
    }
  }

  /** Makes a repository beside the project, with these files in its first commit. */
  makeBeside(name: string, files: Record<string, string>): string {
    const folder = join(this.home, name);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: folder });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@localhost');
    git('add', '.');
    git('commit', '-qm', 'start');
    return folder;
  }

  /** Where the agent works in one of the others. */
  placeOf(name: string): string {
    const { id } = this.state.repositories.find((one) => one.name === name)!;
    return this.chat.chat.repositories.find((one) => one.repositoryId === id)!.worktree!.folder;
  }

  /** Returns the files that git ignores. */
  private commitAll(): string[] {
    this.git('add', '.');
    if (this.git('status', '--porcelain')) this.git('commit', '-qm', 'prepared');
    return this.git('ls-files', '-z', '--others', '--ignored', '--exclude-standard').split('\0').filter(Boolean);
  }

  /** Where the agents of a project start. */
  repository(projectId = this.state.projects[0]!.id) {
    return repositoriesOf(this.state, this.state.projects.find((one) => one.id === projectId)!)[0]!;
  }

  get chat(): ChatState {
    return this.state.chats.get(this.chatId)!;
  }

  get turn(): Turn {
    return this.chat.turns.at(-1)!;
  }

  text = () => this.chat.items.flatMap((item) => (item.kind === 'text' && item.from === 'agent' ? [item.text] : [])).join('\n');

  async until(status: string) {
    // What the agent changed waits for Accept then.
    const now = () => chatStatus(this.chat).text;
    await expect.poll(() => (status === 'Done' && now() === 'Ready to accept' ? 'Done' : now()), { timeout: 60_000 }).toBe(status).catch((error: unknown) => {
      // Its folder is gone after the test, and with a real model nobody can look at the same turn again.
      if (error instanceof Error) error.message += `\n\nThe turn: ${JSON.stringify(this.chat.turns.at(-1))}\nIts last items: ${JSON.stringify(this.chat.items.slice(-4))}`;
      throw error;
    });
  }

  /** Answers every approval until the turn ends. Returns what was asked. */
  async answerAll(answer: boolean | ((item: ApprovalItem) => boolean)): Promise<ApprovalItem[]> {
    const asked: ApprovalItem[] = [];
    const next = () => this.chat.items.find((item) => item.kind === 'approval' && item.state === 'open') as ApprovalItem | undefined;
    for (;;) {
      await expect.poll(() => next() !== undefined || this.turn.state !== 'working', { timeout: 40_000 }).toBe(true);
      const item = next();
      if (!item) return asked;
      asked.push(item);
      const allowed = typeof answer === 'boolean' ? answer : answer(item);
      await this.ask('answerApproval', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, allowed });
      await expect.poll(() => next()?.id).not.toBe(item.id);
    }
  }

  /** How the programs that can post were called. None of them is the real one. */
  calls = () => callsIn(this.home);

  /** The branches on the remote. */
  pushed = () => execFileSync('git', ['for-each-ref', '--format=%(refname:short)'], { cwd: this.remote, encoding: 'utf8' });

  /** Everything that happened, for a test that fails. */
  story() {
    return JSON.stringify({ turns: this.chat?.turns, items: this.chat?.items }, null, 1);
  }

  async close() {
    for (const close of this.closing) close();
    await this.app?.close().catch(() => {});
    try {
      end(this.enginePid());
    } catch (error) {
      if (!isCode(error, 'ENOENT')) throw error; // It never started, so there is no file with its id.
    }
    rmSync(this.home, { recursive: true, force: true, maxRetries: 10 });
  }
}

const isCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;

/** Closing the app can take so long on a busy computer that the engine stopped by itself meanwhile. */
function end(engine: number) {
  try {
    process.kill(engine, 'SIGTERM');
  } catch (error) {
    if (!isCode(error, 'ESRCH')) throw error;
  }
}

export function isAlive(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

const inHome = async (provide: (real: RealApp) => Promise<void>, info: TestInfo, prepare: (real: RealApp) => Promise<void> | void) => {
  // Not in the temporary folder of the system: the sandbox lets commands write there.
  const base = join(import.meta.dirname, '../../.test-work');
  mkdirSync(base, { recursive: true });
  const real = new RealApp(realpathSync.native(mkdtempSync(join(base, 'r-'))));
  try {
    await prepare(real);
    await provide(real);
    console.log(`${info.title}: $${JSON.stringify(real.chat?.turns.map((turn) => turn.usage?.dollars))}`);
  } finally {
    if (info.status !== info.expectedStatus) console.log(real.state.connection, real.trace.join(', '), real.story(), real.stored(), real.log());
    await real.close();
  }
};

/* eslint-disable no-empty-pattern -- Playwright needs the braces. */
export const test = base.extend<{ real: RealApp; codex: RealApp; antigravity: RealApp }>({
  real: ({}, provide, info) => inHome(provide, info, (real) => real.open()),
  /** Not open yet: `openCodex` is for a scripted model, and `open` for the real one. */
  codex: ({}, provide, info) =>
    inHome(provide, info, (real) => {
      base.skip(!isInstalled('codex'), 'Codex is not installed on this computer, so nothing of it is tested.');
      real.agent = { agentId: 'codex', modelId: 'gpt-6-luna', effortId: 'low' };
    }),
  /** Not open yet either. */
  antigravity: ({}, provide, info) =>
    inHome(provide, info, (real) => {
      base.skip(!isInstalled('agy'), 'Antigravity is not installed on this computer, so nothing of it is tested.');
      real.agent = { agentId: 'antigravity', modelId: 'gemini-4-hydrogen', effortId: 'low' };
    }),
});

function isInstalled(program: string) {
  try {
    execFileSync('/bin/sh', ['-c', `command -v ${program}`]);
    return true;
  } catch {
    return false;
  }
}
