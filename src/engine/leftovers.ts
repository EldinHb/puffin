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
  /** When it started, as the system tells it. */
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
const PS = { encoding: 'utf8', env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' }, maxBuffer: 16 * 1024 * 1024 } as const;

type Listed = AgentProcess & { parent: number };

function readList(output: string): Listed[] {
  return output.split('\n').flatMap((line) => {
    const [, pid, parent, group, started, program] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line) ?? [];
    return pid ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), started: started!, program: program!.trim() }] : [];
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

const listAll = async () => readList((await promisify(execFile)('ps', ['-ax', ...COLUMNS], PS)).stdout);

export function identify(pid: number): AgentProcess | null {
  try {
    const [found] = readList(execFileSync('ps', ['-p', String(pid), ...COLUMNS], PS));
    return found ? withoutParent(found) : null;
  } catch {
    return null; // There is no such process.
  }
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

/** The processes of one turn, or of one question to an agent. */
export class ProcessTree {
  private readonly known = new Map<number, AgentProcess>();
  private readonly timer: NodeJS.Timeout;
  private looking: Promise<void> | null = null;
  private readonly mark: string | null;

  constructor(private readonly store: Store, pid: number) {
    const leader = identify(pid);
    this.mark = marks.get(pid) ?? null;
    if (leader) this.keep({ ...leader, mark: this.mark });
    this.timer = setInterval(() => void this.look(), LOOK_EVERY);
  }

  /** Ends all of them. What was started just now is looked up first, and then `looked` is called. */
  async end(looked = () => {}) {
    clearInterval(this.timer);
    await this.looking;
    await this.look();
    if (this.mark && this.store.isOpen) {
      const marked = await markedWith([this.mark]).catch((error: unknown) => (logFault('looking for processes', error), []));
      if (this.store.isOpen) for (const one of marked) if (this.known.get(one.pid)?.started !== one.started) this.keep(one);
    }
    looked();
    if (this.store.isOpen) await endProcesses(this.store, [...this.known.values()]);
  }

  /** Call it before a program goes away by itself or is ended: what it started is found through it. Does not fail, and does not take long. */
  async lookNow() {
    const looked = (this.looking ?? Promise.resolve()).then(() => this.look()); // One that is going on can have missed the newest.
    await Promise.race([looked, sleep(LONGEST_LOOK, undefined, { ref: false })]);
  }

  private look(): Promise<void> {
    return (this.looking ??= this.find()
      .catch((error: unknown) => logFault('looking for processes', error))
      .finally(() => (this.looking = null)));
  }

  /** Children of known ones, and everything in a group that a known one started. */
  private async find() {
    const all = await listAll();
    if (!this.store.isOpen) return clearInterval(this.timer);
    const isSame = (one: Listed) => this.known.get(one.pid)?.started === one.started;
    const ours = new Set(all.filter(isSame).map(({ pid }) => pid));
    const groups = new Set([...ours].filter((pid) => all.some((one) => one.pid === pid && one.group === pid)));
    for (const one of all) if (ours.has(one.pid) && this.known.has(one.group)) groups.add(one.group);
    for (let before = -1; before !== ours.size; ) {
      before = ours.size;
      for (const { pid, parent, group } of all) {
        if (ours.has(parent) || groups.has(group)) ours.add(pid);
        if (ours.has(pid) && pid === group) groups.add(group);
      }
    }
    for (const one of all) if (ours.has(one.pid)) this.keep(withoutParent(one));
  }

  /** Again when it became another program. */
  private keep(one: AgentProcess) {
    const before = this.known.get(one.pid);
    if (before?.started === one.started && before.program === one.program && before.group === one.group) return;
    const whole = { ...one, mark: one.mark ?? (before?.started === one.started ? before.mark : null) };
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

/** After a crash: ends what the last engine wrote down, and what comes from it. */
export async function endLeftBehind(store: Store) {
  const records = store.processes();
  const marked = await markedWith(records.flatMap(({ mark }) => mark ?? [])).catch((error: unknown) => (logFault('looking for processes', error), []));
  const others = marked.filter(({ pid }) => !records.some((one) => one.pid === pid));
  for (const one of others) store.addProcess(one);
  await endProcesses(store, [...records, ...others]);
}

/** Ends these processes with everything in their groups, and forgets each one only when it is gone. */
export async function endProcesses(store: Store, records: AgentProcess[]) {
  for (const { name, wait } of [{ name: 'SIGTERM', wait: 2000 }, { name: 'SIGKILL', wait: 2000 }] as const) {
    let left = await stillThere(records);
    if (left.length) {
      signal(left, records, name);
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
function signal(left: AgentProcess[], records: AgentProcess[], name: NodeJS.Signals) {
  const groups = new Set(left.map(({ group }) => group).filter((group) => records.some(({ pid }) => pid === group)));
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
