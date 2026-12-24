import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { TurnInput } from '../src/engine/agents/agent.ts';
import type { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import type { Params, ResultItem, Worktree } from '../src/protocol/index.ts';
import { agentThat, eventually, firstOf, naming, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';

// A chat in its own copy, with real git. Each message to the agent is a command that it runs there.

// Hundreds of git calls each, and nothing is measured: a busy computer may take its time.
vi.setConfig({ testTimeout: 120_000 });

export let home: string;
export let project: string;
export let copiesRoot: string;
export let inputs: TurnInput[];
export let copiesOf: (store: Store) => Worktrees;

export const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
export const git = (...args: string[]) => gitIn(project, ...args);
export function write(path: string, text: string, place = project) {
  mkdirSync(dirname(join(place, path)), { recursive: true });
  writeFileSync(join(place, path), text);
}
export const read = (path: string, place = project) => readFileSync(join(place, path), 'utf8');

/** Everything that is the user's in a repository. What Puffin keeps in it has a name of its own, and is left out. */
export function wholeOf(place: string): Record<string, string> {
  const all: Record<string, string> = {};
  const look = (at: string, name: string) => {
    for (const one of readdirSync(at).sort()) {
      if (one === '.git' && name === '') continue;
      const path = join(at, one);
      const stat = lstatSync(path);
      if (stat.isDirectory()) look(path, `${name}${one}/`);
      else all[`${name}${one}`] = stat.isSymbolicLink() ? `-> ${readlinkSync(path)}` : `${(stat.mode & 0o777).toString(8)} ${createHash('sha1').update(readFileSync(path)).digest('hex')}`;
    }
  };
  look(place, '');
  if (!existsSync(join(place, '.git'))) return all;
  const own = gitIn(place, 'rev-parse', '--absolute-git-dir');
  const common = resolve(place, gitIn(place, 'rev-parse', '--git-common-dir'));
  look(join(common, 'hooks'), '.git/hooks/');
  for (const name of ['config', 'config.worktree', 'packed-refs', 'shallow', 'info/exclude']) if (existsSync(join(common, name))) all[`.git/${name}`] = readFileSync(join(common, name), 'utf8');
  return {
    ...all,
    head: readFileSync(join(own, 'HEAD'), 'utf8'),
    index: gitIn(place, 'ls-files', '--stage', '-v'),
    refs: gitIn(place, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((line) => !line.startsWith('refs/puffin/')).join('\n'),
    stash: gitIn(place, 'stash', 'list', '--format=%H %s'),
    worktrees: gitIn(place, 'worktree', 'list', '--porcelain'),
    inGit: readdirSync(own).filter((name) => /HEAD|MERGE|REVERT|rebase|BISECT|sequencer|lock|puffin/.test(name) && name !== 'puffin-accept-done').join(),
  };
}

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
  // "@message ..." proposes a commit message.
  if (command.startsWith('@message ')) {
    events.commitMessage(command.slice('@message '.length));
    command = 'echo more > more.txt';
  }
  const output = await new Promise<string>((done) => {
    execFile('/bin/sh', ['-c', command], { cwd: input.repositories[0].folder, signal: input.signal }, (_, stdout, stderr) => done(stdout + stderr));
  });
  events.text('output', output || 'done');
});

export const startReal = () => start(0, shellAgent, undefined, (store) => copiesOf(store));

beforeEach(async () => {
  inputs = [];
  stop();
  home = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
  copiesRoot = join(home, 'copies');
  copiesOf = (store) => new Worktrees(store, copiesRoot);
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
  rmSync(home, { recursive: true, force: true });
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

export async function begin(text: string, settings: Partial<Params<'updateRepository'>> = {}, at = project): Promise<Begun> {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, at);
  if (Object.keys(settings).length) await client.ask('updateRepository', { repositoryId: firstOf(client, projectId).id, ...settings });
  const chatId = await changesNothing(async () => {
    const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text });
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
export const accept = (begun: Begun) => begun.client.request('acceptResult', naming(result(begun)));
export const problemOf = (begun: Begun) => begun.client.chat(begun.chatId).turns.at(-1)!.problem;

/** For the next engine. */
export const setCopies = (make: typeof copiesOf) => (copiesOf = make);
