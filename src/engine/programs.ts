import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { visible, type Program } from '../protocol/index.ts';
import { endLeftBehind, listAll, ProcessTree, startOf, type Command, type Listed } from './leftovers.ts';
import { logFault } from './log.ts';
import type { Store } from './store.ts';

// What an agent leaves running for the user after its turn, such as a server. It goes on until the user stops it, the
// chat or its copy goes, or Puffin quits. The next engine goes on with them after a crash or an update.

/** Something new can still open its port, or end at once. After that it is looked at less often. */
const LOOK_SOON = 1000;
const LOOK_LATER = 5000;
const JUST_ENDING = 300;
const IS_NEW = 60_000;
const RECORD = 'programs';
const LONGEST_COMMAND = 300;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish']);
const isShell = ({ program }: Listed) => SHELLS.has(basename(program).replace(/^-/, ''));

/** What the next engine has to know. */
type Saved = Record<string, { pids: [number, string][]; programs: Program[]; awaited?: string[] }>;
/** One in the list, with all processes that end with it. */
type Found = Program & { pids: number[] };

export class Programs {
  private readonly trees = new Map<string, Set<ProcessTree>>();
  private readonly found = new Map<string, Found[]>();
  /** By id: the agent would have heard of their end, but its turn is over. */
  private readonly awaited = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private looking: Promise<void> | null = null;

  constructor(
    private readonly store: Store,
    /** Where the chat works. Commands are shown without it. */
    private readonly foldersOf: (chatId: string) => string[],
    /** Some that the agent waited for ended, and not because of us. */
    private readonly onEnded: (chatId: string, programs: Program[]) => void = () => {},
  ) {}

  /** For the window, in the order in which they began. */
  list(): { chatId: string; programs: Program[] }[] {
    return [...this.found.keys()].flatMap((chatId) => (this.of(chatId).length ? [{ chatId, programs: this.of(chatId) }] : []));
  }

  of(chatId: string): Program[] {
    return (this.found.get(chatId) ?? []).map(({ id, command, startedAt, ports }) => ({ id, chatId, command, startedAt, ports }));
  }

  has = (chatId: string) => this.trees.has(chatId);

  /**
   * After a crash or an update: goes on with those that still run, and ends all else that the last engine left. Returns
   * what ended meanwhile, by chat.
   */
  async takeUp(isThere: (chatId: string) => boolean): Promise<Map<string, Program[]>> {
    const before = this.saved();
    for (const one of this.store.processes()) if (one.started !== startOf(one.started)) this.store.addProcess({ ...one, started: startOf(one.started) }); // Of an earlier version.
    const records = this.store.processes();
    const chats = Object.entries(before).filter(([chatId]) => isThere(chatId));
    const staying = chats.map(([chatId, { pids }]) => ({ chatId, mine: records.filter((one) => pids.some(([pid, started]) => one.pid === pid && one.started === startOf(started))) }));
    const all = await listAll();
    for (const { chatId, mine } of staying) {
      const [first, ...others] = mine.filter((one) => all.some(({ pid, started }) => pid === one.pid && started === one.started));
      if (first) this.trees.set(chatId, new Set([ProcessTree.of(this.store, [first, ...others])]));
    }
    for (const [, { awaited }] of chats) for (const id of awaited ?? []) this.awaited.add(id);
    await this.look();
    await endLeftBehind(this.store, staying.flatMap(({ mine }) => mine));
    this.save(); // What ended is told once.
    return new Map(chats.flatMap(([chatId, { programs }]) => {
      const gone = programs.filter(({ id }) => !this.of(chatId).some((one) => one.id === id));
      return gone.length ? [[chatId, gone]] : [];
    }));
  }

  /** At the end of a turn of this chat. `isAwaited`: the agent still waited for what it left. */
  async add(chatId: string, tree: ProcessTree, commands: Command[], isAwaited = false) {
    const before = new Set(this.of(chatId).map(({ id }) => id));
    if (!(await tree.leave(commands)) || !this.store.isOpen) return;
    this.trees.set(chatId, (this.trees.get(chatId) ?? new Set()).add(tree));
    this.save();
    await sleep(JUST_ENDING); // Such as what git does after a commit: that is never shown.
    if (!this.store.isOpen) return;
    await this.lookNow();
    if (!isAwaited || !this.store.isOpen) return;
    for (const { id } of this.of(chatId)) if (!before.has(id)) this.awaited.add(id);
    this.save();
  }

  async stop(chatId: string, programId: string) {
    const one = this.found.get(chatId)?.find(({ id }) => id === programId);
    this.awaited.delete(programId);
    if (one) await Promise.all([...(this.trees.get(chatId) ?? [])].map((tree) => tree.endSome(one.pids)));
    await this.lookNow();
  }

  /** Returns those that it ended. From here on they are not in the list any more. */
  async stopAll(chatId: string): Promise<Program[]> {
    const trees = [...(this.trees.get(chatId) ?? [])];
    const programs = this.of(chatId);
    for (const { id } of programs) this.awaited.delete(id);
    this.trees.delete(chatId);
    this.show(chatId, []);
    await Promise.all(trees.map((tree) => tree.end()));
    if (this.store.isOpen) this.save();
    return programs;
  }

  /** When Puffin quits. If it stays after all, new ones are followed as before. */
  async end() {
    clearTimeout(this.timer);
    await this.looking;
    await Promise.all([...this.trees.keys()].map((chatId) => this.stopAll(chatId)));
  }

  /** Before the agent hears of them. */
  async lookNow() {
    await this.looking;
    await this.look();
  }

  private lookIn(time: number) {
    clearTimeout(this.timer);
    if (this.store.isOpen && this.trees.size) this.timer = setTimeout(() => void this.look(), time).unref();
  }

  private look(): Promise<void> {
    return (this.looking ??= this.find()
      .catch((error: unknown) => logFault('looking which programs still run', error))
      .finally(() => {
        this.looking = null;
        const newest = Math.max(0, ...[...this.found.values()].flat().map(({ startedAt }) => startedAt));
        this.lookIn(Date.now() - newest < IS_NEW ? LOOK_SOON : LOOK_LATER);
      }));
  }

  private async find() {
    if (!this.trees.size) return;
    const all = await listAll();
    if (!this.store.isOpen) return;
    const alive = new Map<string, Listed[]>();
    const over: ProcessTree[] = [];
    for (const [chatId, trees] of this.trees) {
      const here: Listed[] = [];
      for (const tree of trees) {
        const some = tree.follow(all);
        here.push(...some);
        if (some.length) continue;
        trees.delete(tree);
        over.push(tree);
      }
      if (!trees.size) this.trees.delete(chatId);
      alive.set(chatId, here);
    }
    const pids = [...alive.values()].flat().map(({ pid }) => pid);
    const [ports, commands] = await Promise.all([portsOf(pids), commandsOf(pids)]);
    if (!this.store.isOpen) return;
    for (const [chatId, here] of alive) {
      if (!this.trees.has(chatId) && here.length) continue; // They were stopped meanwhile.
      this.show(chatId, foundIn(here).map(({ top, pids: own }) => ({
        id: `${top.pid}-${Date.parse(top.started)}`,
        chatId,
        command: plain(commands.get(top.pid) ?? top.program, top.program, this.foldersOf(chatId)),
        startedAt: Date.parse(top.started),
        ports: [...new Set(own.flatMap((pid) => ports.get(pid) ?? []))].sort((a, b) => a - b),
        pids: own,
      })));
    }
    this.save();
    // The agent itself, when it only stayed because of them.
    await Promise.all(over.map((tree) => tree.end()));
  }

  private show(chatId: string, now: Found[]) {
    const before = this.of(chatId);
    if (now.length) this.found.set(chatId, now);
    else this.found.delete(chatId);
    if (!isDeepStrictEqual(before, this.of(chatId))) this.store.announce({ type: 'programs', chatId, programs: this.of(chatId) });
    const ended = before.filter(({ id }) => this.awaited.has(id) && !now.some((one) => one.id === id));
    for (const { id } of ended) this.awaited.delete(id);
    if (ended.length) this.onEnded(chatId, ended);
  }

  private save() {
    const now: Saved = Object.fromEntries([...this.trees].map(([chatId, trees]) => {
      const programs = this.of(chatId);
      const awaited = programs.map(({ id }) => id).filter((id) => this.awaited.has(id));
      return [chatId, { pids: [...trees].flatMap((tree) => tree.stayed()), programs, ...(awaited.length && { awaited }) }];
    }));
    const text = JSON.stringify(now);
    if ((this.store.setting(RECORD) ?? '{}') !== text) this.store.setSetting(RECORD, text);
  }

  private saved(): Saved {
    return JSON.parse(this.store.setting(RECORD) ?? '{}') as Saved;
  }
}

/**
 * One program for each process that nothing else in the list began. The shell around a command does not count when what
 * it runs is there: that has the name that the user knows.
 */
export function foundIn(alive: Listed[]): { top: Listed; pids: number[] }[] {
  const byPid = new Map(alive.map((one) => [one.pid, one]));
  const above = (one: Listed) => byPid.get(one.parent) ?? (one.group === one.pid ? undefined : byPid.get(one.group));
  const under = (one: Listed) => alive.filter((other) => other !== one && above(other) === one);
  const whole = (one: Listed): number[] => [one.pid, ...under(one).flatMap(whole)];
  const isWrapper = (one: Listed) => isShell(one) && under(one).length > 0 && under(one).every(({ started }) => Date.parse(started) - Date.parse(one.started) <= 2000);
  const open = (one: Listed, shells: number[]): { top: Listed; pids: number[] }[] => {
    if (!isWrapper(one)) return [{ top: one, pids: [...shells, ...whole(one)] }];
    const inside = under(one);
    // A shell with one program in it can start that again, so it ends with it.
    return inside.flatMap((each) => open(each, inside.length === 1 ? [...shells, one.pid] : []));
  };
  return alive.filter((one) => !above(one)).flatMap((one) => open(one, [])).sort((a, b) => Date.parse(a.top.started) - Date.parse(b.top.started) || a.top.pid - b.top.pid);
}

const HIDDEN = '•••';
const SECRET = String.raw`[\w-]*(?:token|secret|pass|pwd|key|auth|credential)[\w-]*`;

/** As the user would write it, without the folder of the copy and without what looks like a password. */
export function plain(command: string, program: string, folders: string[]): string {
  // `claude` puts its own words around a command.
  let text = /\beval '([^]*)'(?: \\?<|(?: && pwd)|$)/.exec(command)?.[1]?.replaceAll(`'\\''`, "'") ?? command.replace(/^\S*\/?(?:sh|bash|zsh) -l?c /, '');
  if (text === command) text = command.startsWith(program) ? basename(program) + command.slice(program.length) : command.replace(/^\/\S*\//, '');
  for (const folder of folders) text = text.replaceAll(`${folder}/`, '').replaceAll(folder, '.');
  text = text
    .replace(new RegExp(String.raw`(\b${SECRET}=)("[^"]*"|'[^']*'|\S+)`, 'gi'), `$1${HIDDEN}`)
    .replace(new RegExp(String.raw`(--?${SECRET}\s+)("[^"]*"|'[^']*'|\S+)`, 'gi'), `$1${HIDDEN}`)
    .replace(/(\s-u\s*[^\s:]+:)\S+/g, `$1${HIDDEN}`)
    .replace(/(:\/\/)[^\s/]+@/g, `$1${HIDDEN}@`)
    .replace(/\b(?:sk-|gh[a-z]_|github_pat_|xox[a-z]-|eyJ|AKIA)[\w.-]+/g, HIDDEN)
    .replace(/(\bBearer\s+)\S+/gi, `$1${HIDDEN}`);
  text = visible(text.replace(/\s+/g, ' ').trim());
  return text.length > LONGEST_COMMAND ? `${text.slice(0, LONGEST_COMMAND)}…` : text;
}

async function commandsOf(pids: number[]): Promise<Map<number, string>> {
  if (!pids.length) return new Map();
  // It ends with 1 when one of them is gone.
  const { stdout } = await promisify(execFile)('/bin/ps', ['-ww', '-o', 'pid=,command=', '-p', pids.join(',')], { env: { LC_ALL: 'en_US.UTF-8' }, maxBuffer: 16 << 20 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
  return new Map(stdout.split('\n').flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    return pid ? [[Number(pid), command!]] : [];
  }));
}

/** Whether each program among these is a server itself. */
export async function onlyServers(listed: Listed[]): Promise<boolean> {
  const pids = listed.map(({ pid }) => pid);
  const [ports, commands] = await Promise.all([portsOf(pids), commandsOf(pids)]);
  return foundIn(listed).every(({ top }) => isServer(top, listed, ports, commands));
}

/** What only runs one other program: npm and the like. */
const RUNNER = /^(?:\S*\/)?(?:node\s+(?:\S*\/)?)?(?:npm|npx|pnpm|pnpx|yarn|bunx|bun run)(?:-cli)?(?:\.c?js)?(?:\s|$)/;
/** What starts its server again when a file changes, with maybe something of its own beside it. */
const RELOADER = /^(?:\S*\/)?(?:(?:node|bun|python[\d.]*)\s+(?:-\S+\s+)*)?(?:\S*\/)?(?:nodemon(?:\.js)?\s|next\s+dev\b|tsx\s+(?:watch\b|\S*--watch\b)|flask\s.*(?:--debug|--reload)\b|uvicorn\s.*--reload\b|dotnet(?:-watch\.dll|\s+watch)\b|dotnet\s.*dotnet-watch\.dll\b)|^(?:\S*\/)?node\s(?:-\S+\s+)*--watch\b/i;
const DEBUGGED = /\s--inspect(?:-brk|-wait)?(?:[=\s]|$)/;

/**
 * Work can have a server of its own, such as a test in a browser or a build. So it has to listen itself, or be a shell or
 * npm around the one that does, or what starts that one again at every change. The port of a debugger does not count.
 */
export function isServer(one: Listed, listed: Listed[], ports: Map<number, number[]>, commands: Map<number, string>): boolean {
  const command = commands.get(one.pid) ?? '';
  if (new Set(ports.get(one.pid)).size > (DEBUGGED.test(command) ? 1 : 0)) return true;
  const inside = listed.filter(({ parent }) => parent === one.pid);
  const serves = (child: Listed) => isServer(child, listed, ports, commands);
  return RELOADER.test(command) ? inside.some(serves) : inside.length === 1 && (isShell(one) || RUNNER.test(command)) && serves(inside[0]!);
}

/** On which ports each of these waits for a browser or another program. */
async function portsOf(pids: number[]): Promise<Map<number, number[]>> {
  const found = new Map<number, number[]>();
  if (!pids.length) return found;
  // It ends with 1 when one of them has none.
  const output = await new Promise<string>((done) => execFile('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fpn'], { maxBuffer: 16 << 20, timeout: 10_000 }, (_, out) => done(out)));
  let pid = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    const port = /^n.*:(\d+)$/.exec(line)?.[1];
    if (port) found.set(pid, [...(found.get(pid) ?? []), Number(port)]);
  }
  return found;
}
