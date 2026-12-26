import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants, platform, setPriority } from 'node:os';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Store } from './store.ts';
import { logFault } from './log.ts';

// An agent starts programs, and those can outlive it, for example when the engine is killed. So the
// engine writes down which processes belong to a turn while it runs. They are ended when the turn
// ends, or else by the next engine, so that nothing runs twice when the user chooses Continue.

/** What has to be the same before a process is ended: its number can belong to another one by now. */
export interface AgentProcess {
  pid: number;
  /** Its process group. An agent and what it starts have groups of their own. */
  group: number;
  /** When it started, as an ISO date: see `startOf`. */
  started: string;
  /** Only the program: its arguments may hold a password. */
  program: string;
  /** Only of what the engine started itself: everything that comes from it has this in its environment. */
  mark?: string | null;
}

const MARK = 'PUFFIN_RUN';
/** By process number, from the start until the engine has written it down. */
const marks = new Map<number, string>();
/** How long an agent has to wait for a look, at most. */
const LONGEST_LOOK = 3000;

const LOOK_EVERY = 500;
const COLUMNS = ['-o', 'pid=,ppid=,pgid=,lstart=,comm='];
const PS = { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin' }, maxBuffer: 16 * 1024 * 1024 } as const;

export type Listed = AgentProcess & { parent: number };

/** A command of the agent, and from when until when it went on. */
export interface Command {
  since: number;
  /** Null while it goes on. */
  until: number | null;
  /** The user stopped the turn in the middle of it. */
  isCut?: boolean;
}

/**
 * Before, a start was written down as `ps` says it, in the time zone of that moment. Then the same process seemed to be
 * another one when the user travelled. What is not a date stays as it is, and fits no process.
 */
export function startOf(started: string): string {
  const at = Date.parse(started);
  return Number.isNaN(at) ? started : new Date(at).toISOString();
}

function readList(output: string, read = (started: string) => startOf(`${started} UTC`)): Listed[] {
  return output.split('\n').flatMap((line) => {
    const [, pid, parent, group, started, program] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line) ?? [];
    return pid ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), started: read(started!), program: program!.trim() }] : [];
  });
}

/**
 * What has one of these marks. A program with a group of its own whose parent is gone cannot be found in
 * another way. macOS does not show the environment of its own programs, such as `sleep`, so this is no
 * substitute for looking in time. The text holds passwords, so nothing of it is kept.
 */
async function markedWith(wanted: string[]): Promise<AgentProcess[]> {
  if (!wanted.length || platform() !== 'darwin') return [];
  // It has the environment of every program, so it can be very large, just when very many run.
  const ps = spawn('ps', ['-axwwE', '-o', 'pid=,command='], { env: PS.env, stdio: ['ignore', 'pipe', 'ignore'] });
  const found = new Set<number>();
  const read = async () => {
    for await (const line of createInterface({ input: ps.stdout.setEncoding('latin1') })) if (wanted.some((mark) => line.includes(`${MARK}=${mark}`))) found.add(Number.parseInt(line, 10));
  };
  const [[code]] = await Promise.all([once(ps, 'close') as Promise<[number | null]>, read()]);
  if (code !== 0) throw new Error('The list of processes was cut off.');
  return found.size ? (await listAll()).filter(({ pid }) => found.has(pid)).map(withoutParent) : [];
}

export const listAll = async () => readList((await promisify(execFile)('ps', ['-ax', ...COLUMNS], PS)).stdout);

export function identify(pid: number): AgentProcess | null {
  try {
    const [found] = readList(execFileSync('ps', ['-p', String(pid), ...COLUMNS], PS));
    return found ? withoutParent(found) : null;
  } catch {
    return null; // There is no such process.
  }
}

/** When it started as versions before UTC read it, which can work beside this one: in the time zone of now, just as `ps` says it. */
export function localStartOf(pid: number): string {
  const { LC_ALL, PATH } = PS.env;
  return readList(execFileSync('ps', ['-p', String(pid), ...COLUMNS], { ...PS, env: { LC_ALL, PATH } }), (started) => started)[0]!.started;
}

/**
 * Starts a program in a process group of its own. It does nothing until `record` has written it
 * down: it first waits for a line on an extra pipe, and leaves when the engine dies before that.
 */
export function spawnRecorded(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal }, record: (pid: number) => void) {
  const { child, gate } = start('read -r go <&3 && exec "$0" "$@" 3<&-', command, args, options, record);
  gate.end('go\n');
  return child;
}

function start(script: string, command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal }, record: (pid: number) => void, more: 'pipe'[] = []) {
  const mark = randomUUID();
  const child = spawn('/bin/sh', ['-c', script, command, ...args], {
    ...options,
    env: { ...(options.env ?? process.env), [MARK]: mark },
    detached: true,
    // Nothing is kept of what it says on stderr: that can hold anything.
    stdio: ['pipe', 'pipe', 'ignore', 'pipe', ...more],
  });
  const gate = child.stdio[3] as Writable;
  gate.on('error', () => {}); // It was stopped before it began.
  if (child.pid) {
    marks.set(child.pid, mark);
    record(child.pid);
    marks.delete(child.pid);
  }
  return { child: child as typeof child & { stdin: Writable; stdout: Readable }, gate };
}

/**
 * The same for a command that ends by itself, maybe sooner than anybody looks. The shell that began it stays until
 * `leave` is called: only through it is found what the command left running, and as long as it is there no other
 * program gets the number of its group. A command that ends its whole group does not end it.
 * `code` is that of the command, or null when the shell was ended.
 */
export function spawnWatched(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }, record: (pid: number) => void) {
  const { child, gate } = start('read -r go <&3 || exit; trap : TERM INT HUP; "$0" "$@" 3<&- 4>&-; echo $? >&4; exec 4>&- >/dev/null </dev/null; read -r go <&3', command, args, options, record, ['pipe']);
  gate.write('go\n');
  let told = '';
  const code = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => resolve(null));
    (child.stdio[4] as Readable).setEncoding('utf8').on('error', () => {}).on('data', (text: string) => {
      told += text;
      if (told.endsWith('\n')) resolve(Number(told));
    });
  });
  code.catch(() => {}); // Whoever stopped waiting does not hear it.
  return { child, code, leave: () => void gate.end() };
}

/** Writes down one that cannot start others, so nothing has to look at it again. Call it from `record`. */
export function recordOne(store: Store, pid: number) {
  const mark = marks.get(pid) ?? null;
  let known: AgentProcess | null = null;
  const again = () => {
    const now = identify(pid);
    if (!now || !store.isOpen) return;
    known = { ...now, mark };
    store.addProcess(known);
  };
  again();
  return {
    /** It is another program by now. */
    again,
    /** It is gone. */
    forget: () => {
      if (known && store.isOpen) store.removeProcess(known);
    },
  };
}

/** Lets everything else on the computer go first. What it starts after this gets the same. Call it from `record`. */
export function makeQuiet(pid: number) {
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch (error) {
    logFault('lowering the priority of a program', error); // Then it only is less quiet.
  }
}

/**
 * Ends a program at once, and first looks what it started: nothing leads to that when it is gone.
 * Meanwhile it stands still, so that it cannot start more.
 */
export async function killAfterLook(child: Pick<ChildProcess, 'kill' | 'exitCode' | 'signalCode'>, look: () => Promise<void>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGSTOP');
  try {
    await look();
  } finally {
    child.kill('SIGKILL');
  }
}

/** The processes of one turn, or of one question to an agent. What a turn leaves running stays in it. */
export class ProcessTree {
  private readonly known = new Map<number, AgentProcess>();
  /** By process: through which other one it was found, and when. */
  private readonly origins = new Map<number, { from: number | null; seenAt: number }>();
  /** What goes on after the turn. Null during it. */
  private staying: Set<number> | null = null;
  private readonly leader: AgentProcess | null;
  private readonly timer: NodeJS.Timeout;
  private looking: Promise<void> | null = null;
  private mark: string | null;

  constructor(private readonly store: Store, pid: number) {
    this.leader = identify(pid);
    this.mark = marks.get(pid) ?? null;
    if (this.leader) this.keep({ ...this.leader, mark: this.mark }, null);
    this.timer = setInterval(() => void this.look(), LOOK_EVERY);
  }

  /** Those that an earlier engine left running. */
  static of(store: Store, [first, ...others]: [AgentProcess, ...AgentProcess[]]): ProcessTree {
    const tree = new ProcessTree(store, first.pid);
    clearInterval(tree.timer);
    tree.mark = first.mark ?? null;
    for (const one of [first, ...others]) tree.keep(one, null);
    tree.staying = new Set([first, ...others].map(({ pid }) => pid));
    return tree;
  }

  /** Ends all of them. What was started just now is looked up first, and then `looked` is called. */
  async end(looked = () => {}) {
    clearInterval(this.timer);
    await this.lookWell();
    looked();
    if (this.store.isOpen) await endProcesses(this.store, [...this.known.values()]);
  }

  /**
   * After the turn: what a command of the agent started goes on, and all else is ended, such as its own servers. The
   * agent itself stays only when something of it hangs on it. False when nothing goes on.
   */
  async leave(commands: Command[]): Promise<boolean> {
    clearInterval(this.timer);
    await this.lookWell();
    const all = await listAll();
    if (!this.store.isOpen) return false;
    const alive = all.filter((one) => this.isKnown(one));
    this.staying = new Set(alive.filter(({ pid }) => this.stays(pid, commands)).map(({ pid }) => pid));
    // The next engine ends all with the mark of an agent, but for that of one that something stays of.
    for (const pid of this.staying) this.store.addProcess({ ...this.known.get(pid)!, mark: this.mark });
    const held = this.isHeld(alive, [...this.staying]);
    const isCut = ({ pid }: Listed) => this.commandOf(pid, commands)?.isCut === true;
    const over = alive.filter((one) => !this.staying!.has(one.pid) && (!held || isCut(one)));
    await endProcesses(this.store, over.map(({ pid }) => this.known.get(pid)!), [...this.staying].map((pid) => this.known.get(pid)!));
    return this.staying.size > 0;
  }

  /** What the agent began in a command and would end with the agent itself. */
  async underAgent(commands: Command[]): Promise<Listed[]> {
    await this.lookNow();
    const all = (await listAll()).filter((one) => this.isKnown(one));
    return all.filter(({ pid }) => this.stays(pid, commands) && this.isHeld(all, [pid]));
  }

  /** What still runs of what stayed, and what that started since. The rest is forgotten. */
  follow(all: Listed[]): Listed[] {
    this.take(all);
    const alive = all.filter((one) => this.isKnown(one));
    const pids = new Set(alive.map(({ pid }) => pid));
    for (const [pid, one] of this.known) {
      if (pids.has(pid) || alive.some(({ group }) => group === pid)) continue;
      this.known.delete(pid);
      this.origins.delete(pid);
      this.staying!.delete(pid);
      this.store.removeProcess(one);
    }
    return alive.filter(({ pid }) => this.staying!.has(pid));
  }

  /** For the record, so that the next engine finds them. */
  stayed = (): [number, string][] => [...(this.staying ?? [])].map((pid) => [pid, this.known.get(pid)!.started]);

  async endSome(pids: number[]) {
    await endProcesses(this.store, pids.flatMap((pid) => this.known.get(pid) ?? []));
  }

  /** Call it before a program goes away by itself or is ended: what it started is found through it. Does not fail, and does not take long. */
  async lookNow() {
    const looked = (this.looking ?? Promise.resolve()).then(() => this.look()); // One that is going on can have missed the newest.
    await Promise.race([looked, sleep(LONGEST_LOOK, undefined, { ref: false })]);
  }

  /** Also for what nothing leads to any more. */
  private async lookWell() {
    await this.looking;
    await this.look();
    if (!this.mark || !this.store.isOpen) return;
    const marked = await markedWith([this.mark]).catch((error: unknown) => (logFault('looking for processes', error), []));
    if (this.store.isOpen) for (const one of marked) if (this.known.get(one.pid)?.started !== one.started) this.keep(one, null);
  }

  private look(): Promise<void> {
    return (this.looking ??= listAll()
      .then((all) => (this.store.isOpen ? this.take(all) : clearInterval(this.timer)))
      .catch((error: unknown) => logFault('looking for processes', error))
      .finally(() => (this.looking = null)));
  }

  private isKnown = (one: AgentProcess) => this.known.get(one.pid)?.started === one.started;

  /** Children of known ones, and everything in a group that a known one started. */
  private take(all: Listed[]) {
    const ours = new Map<number, number | null>(all.filter(this.isKnown).map(({ pid }) => [pid, null]));
    /** By group: one of ours in it. */
    const groups = new Map<number, number>();
    for (const one of all) if (ours.has(one.pid) && (one.pid === one.group || this.known.has(one.group))) groups.set(one.group, one.pid);
    for (let before = -1; before !== ours.size; ) {
      before = ours.size;
      for (const { pid, parent, group } of all) {
        if (!ours.has(pid)) {
          if (ours.has(parent)) ours.set(pid, parent);
          else if (groups.has(group)) ours.set(pid, groups.get(group)!);
        }
        if (ours.has(pid) && pid === group) groups.set(group, pid);
      }
    }
    for (const one of all) {
      const from = ours.get(one.pid);
      if (from === undefined) continue;
      if (this.staying && from !== null && this.staying.has(from)) this.staying.add(one.pid);
      this.keep(withoutParent(one), from);
    }
  }

  /** The command that began this one. It is that of the first one on the way from the agent that a command began. */
  private commandOf(pid: number, commands: Command[]): Command | undefined {
    const way: number[] = [];
    for (let at: number | null | undefined = pid; at != null && !way.includes(at); at = this.origins.get(at)?.from) way.unshift(at);
    for (const one of way) {
      if (one === this.leader?.pid) continue;
      const { seenAt } = this.origins.get(one)!;
      // The system tells whole seconds, and the agent tells of a command just before or just after it begins.
      const began = Date.parse(this.known.get(one)!.started);
      const during = commands.filter(({ since, until }) => seenAt >= since && began + 1500 > since && (until === null || began < until + 1000));
      if (during.length) return during.find(({ isCut }) => isCut) ?? during[0];
    }
    return undefined;
  }

  private stays(pid: number, commands: Command[]) {
    const command = this.commandOf(pid, commands);
    return command !== undefined && !command.isCut;
  }

  /** Whether the agent is still there with something under it that stays. */
  private isHeld(alive: Listed[], staying: number[]): boolean {
    const parents = new Map(alive.map(({ pid, parent }) => [pid, parent]));
    return !!this.leader && parents.has(this.leader.pid) && staying.some((pid) => {
      for (let at: number | undefined = pid; at !== undefined; at = parents.get(at)) if (at === this.leader!.pid) return true;
      return false;
    });
  }

  /** Again when it became another program. */
  private keep(one: AgentProcess, from: number | null) {
    const before = this.known.get(one.pid);
    if (before?.started !== one.started) this.origins.set(one.pid, { from, seenAt: Date.now() });
    if (before?.started === one.started && before.program === one.program && before.group === one.group) return;
    const whole = { ...one, mark: one.mark ?? (this.staying ? this.mark : null) ?? (before?.started === one.started ? before.mark : null) };
    this.known.set(one.pid, whole);
    this.store.addProcess(whole);
  }
}

/**
 * Ends what a command left behind in this folder without any tie to it, such as a server that makes itself loose.
 * Nothing else leads to that but the folder in which it runs. A program in a terminal of the user has a parent.
 */
export async function endLooseIn(store: Store, folder: string, since: number) {
  if (platform() !== 'darwin') return;
  // It answers with an error when it may not look at some of them.
  const listed = await new Promise<string>((done) => execFile('/usr/sbin/lsof', ['-nP', '-u', String(process.getuid!()), '-d', 'cwd', '-Fpn'], { maxBuffer: 64 << 20, timeout: 30_000 }, (_, output) => done(output)));
  const there = new Set<number>();
  let pid = 0;
  for (const line of listed.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && `${line.slice(1)}/`.startsWith(`${folder}/`)) there.add(pid);
  }
  if (!there.size) return;
  // The system tells whole seconds.
  const loose = (await listAll()).filter((one) => there.has(one.pid) && one.parent === 1 && Date.parse(one.started) > since - 1000).map(withoutParent);
  if (!store.isOpen) return;
  for (const one of loose) store.addProcess(one);
  await endProcesses(store, loose);
}

/** After a crash: ends what the last engine wrote down, and what comes from it. Not those that `stay`, and what comes from the same agent. */
export async function endLeftBehind(store: Store, stay: AgentProcess[] = []) {
  const isStaying = (one: AgentProcess) => stay.some(({ pid, started }) => pid === one.pid && started === one.started);
  const records = store.processes().filter((one) => !isStaying(one));
  const marked = await markedWith(records.flatMap(({ mark }) => (mark && !stay.some((one) => one.mark === mark) ? mark : []))).catch((error: unknown) => (logFault('looking for processes', error), []));
  const others = marked.filter(({ pid }) => !records.some((one) => one.pid === pid));
  for (const one of others) store.addProcess(one);
  await endProcesses(store, [...records, ...others], stay);
}

/** Ends these processes with everything in their groups, but for a group with something that has to stay, and forgets each one only when it is gone. */
export async function endProcesses(store: Store, records: AgentProcess[], stay: AgentProcess[] = []) {
  for (const { name, wait } of [{ name: 'SIGTERM', wait: 2000 }, { name: 'SIGKILL', wait: 2000 }] as const) {
    let left = await stillThere(records);
    if (left.length) {
      signal(left, records, name, stay);
      for (let waited = 0; waited < wait && left.length; waited += 100) {
        await sleep(100);
        left = await stillThere(records);
      }
    }
    if (!store.isOpen) return;
    for (const one of records) if (!left.includes(one)) store.removeProcess(one);
    if (!left.length) return;
  }
}

async function stillThere(records: AgentProcess[]): Promise<AgentProcess[]> {
  const all = await listAll();
  return records.filter((record) =>
    all.some(({ pid, group, started, program }) => pid === record.pid && group === record.group && started === record.started && program === record.program),
  );
}

/**
 * A group number is not used again while a process is in it. So when one of ours is still there, the
 * whole group is ours, also when the one that started it is gone.
 */
function signal(left: AgentProcess[], records: AgentProcess[], name: NodeJS.Signals, stay: AgentProcess[]) {
  const groups = new Set(left.map(({ group }) => group).filter((group) => records.some(({ pid }) => pid === group) && !stay.some((one) => one.group === group)));
  const targets = [...[...groups].map((group) => -group), ...left.filter(({ group }) => !groups.has(group)).map(({ pid }) => pid)];
  for (const target of targets) {
    try {
      process.kill(target, name);
    } catch {
      // It ended just now.
    }
  }
}

const withoutParent = ({ pid, group, started, program }: Listed): AgentProcess => ({ pid, group, started, program });
