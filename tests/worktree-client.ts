import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { TurnInput } from '../src/engine/agents/agent.ts';
import type { Queue } from '../src/engine/queue.ts';
import type { Store } from '../src/engine/store.ts';
import type { EnginePlugin } from '../src/plugin-api/index.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import type { Params, ResultItem, Worktree } from '../src/protocol/index.ts';
import { agentThat, eventually, firstOf, folder, naming, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';
import { gitIn } from './git-in.ts';
import { wholeOf } from './whole-of.ts';

export { gitIn };

// A chat in its own copy, with real git. Each message to the agent is a command that it runs there.

// Hundreds of git calls each, and nothing is measured: a busy computer may take its time.
vi.setConfig({ testTimeout: 300_000 });

export let home: string;
export let project: string;
export let copiesRoot: string;
export let keptHome: string;
export let inputs: TurnInput[];
export let copiesOf: (store: Store, queue?: Queue) => Worktrees;

export const git = (...args: string[]) => gitIn(project, ...args);
export function write(path: string, text: string, place = project) {
  mkdirSync(dirname(join(place, path)), { recursive: true });
  writeFileSync(join(place, path), text);
}
export const read = (path: string, place = project) => readFileSync(join(place, path), 'utf8');

/** Nothing that happens in here may change anything of the user. */
export async function changesNothing<T>(work: () => Promise<T>, places = [project]): Promise<T> {
  const before = places.map(wholeOf);
  const outcome = await work();
  expect(places.map(wholeOf)).toEqual(before);
  return outcome;
}

export const shellAgent = agentThat(async (input, events) => {
  inputs.push(input);
  events.session('talk');
  let command = input.prompt ?? 'true';
  // "@add /some/folder read: command" asks for a repository, and runs the command in its copy.
  const [, asked, access, then] = /^@add (\S+) (change|read): (.*)$/s.exec(command) ?? [];
  if (asked) {
    const added = await events.repository({ folder: asked, access: access as 'change', note: 'I need it.' });
    command = added ? `cd '${added.folder}' && ${then}` : 'echo no';
  }
  // "@later command" asks something without waiting for the answer, and runs the command.
  if (command.startsWith('@later ')) {
    await input.tools!.find(({ name }) => name === 'ask_without_waiting')!.call({ question: 'How long?', options: [], multiple: false, meanwhile: 'I keep them for 30 days.' } as never);
    command = command.slice('@later '.length);
  }
  const [, taken] = /@take back (\S+)$/.exec(command) ?? [];
  if (taken) {
    await input.tools!.find(({ name }) => name === 'take_back_question')!.call({ id: taken, reason: 'You said it.' } as never);
    command = 'true';
  }
  // "@message ..." proposes a commit message, and "@branch name: ..." a name for a new branch with it.
  const [, branch, message] = /^@branch (.*?): (.*)$/s.exec(command) ?? [];
  if (command.startsWith('@message ') || message !== undefined) {
    events.commitMessage(message ?? command.slice('@message '.length), undefined, branch);
    command = 'echo more > more.txt';
  }
  const output = await new Promise<string>((done) => {
    execFile('/bin/sh', ['-c', command], { cwd: input.repositories[0].folder, signal: input.signal }, (_, stdout, stderr) => done(stdout + stderr));
  });
  if (command.startsWith(': spend;')) events.usage({ inputTokens: 1, cachedTokens: 0, outputTokens: 1, dollars: 9 });
  events.text('output', output || 'done');
});

export const startReal = (plugins: EnginePlugin[] = []) => start(0, shellAgent, undefined, (store, queue) => copiesOf(store, queue), plugins);

beforeEach(async () => {
  inputs = [];
  stop();
  home = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
  copiesRoot = join(home, 'copies');
  keptHome = join(folder, 'kept');
  copiesOf = (store, queue) => new Worktrees(store, copiesRoot, keptHome, queue);
  project = join(home, 'garden');
  mkdirSync(project);
  git('init', '-q');
  write('.gitignore', '.env\nnode_modules/\n');
  write('a.txt', 'one\ntwo\nthree\nfour\nfive\n');
  write('b.txt', 'b\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  await startReal();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); // Git can still write its last file.
});

export interface Begun {
  client: TestClient;
  chatId: string;
  say: (text: string) => Promise<void>;
}

/** Waits until the turn of the last message ended, and what follows it. */
export async function settled(client: TestClient, chatId: string, turns: number) {
  await eventually(
    () => {
      const chat = client.chat(chatId);
      expect(chat.turns).toHaveLength(turns);
      expect(chat.turns.at(-1)!.state).not.toBe('working');
      expect(chat.items.some((item) => item.kind === 'result' && item.repositories.some(({ tests }) => tests?.state === 'running'))).toBe(false);
    });
}

export async function begin(text: string, settings: Partial<Params<'updateRepository'>> = {}, at = project, files: string[] = []): Promise<Begun> {
  const client = await online();
  await eventually(() => expect(client.state.agents).not.toHaveLength(0));
  const projectId = await openTrusted(client, at);
  if (Object.keys(settings).length) await client.ask('updateRepository', { repositoryId: firstOf(client, projectId).id, ...settings });
  const chatId = await changesNothing(async () => {
    const given: string[] = [];
    for (const from of files) given.push((await client.ask('addFile', { file: { from } })).file.id);
    const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text, ...(given.length && { files: given }) });
    await settled(client, chatId, 1);
    return chatId;
  });
  return { client, chatId, say: sayIn(client, chatId) };
}

const sayIn = (client: TestClient, chatId: string) => (more: string) =>
  changesNothing(async () => {
    const count = client.chat(chatId).turns.length;
    await client.ask('sendMessage', { chatId, text: more });
    await settled(client, chatId, count + 1);
  });

/** What a crash is for the records: a new engine finds them as they were. */
export async function restart(chatId: string): Promise<Begun> {
  stop();
  await startReal();
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  await client.ask('loadChat', { chatId });
  return { client, chatId, say: sayIn(client, chatId) };
}

export const results = ({ client, chatId }: Begun) => client.chat(chatId).items.filter((item): item is ResultItem => item.kind === 'result');
export const result = (begun: Begun) => results(begun).at(-1)!;
export const filesIn = (begun: Begun) => result(begun).repositories[0]?.files.map(({ path, change }) => `${change} ${path}`);
export const copy = ({ client, chatId }: Begun): Worktree => client.chat(chatId).chat.repositories[0]!.worktree!;
export const accept = (begun: Begun, more: { newBranch?: string } = {}) => begun.client.request('acceptResult', { ...naming(result(begun)), ...more });
export const problemOf = (begun: Begun) => begun.client.chat(begun.chatId).turns.at(-1)!.problem;

/** For the next engine. */
export const setCopies = (make: typeof copiesOf) => (copiesOf = make);
