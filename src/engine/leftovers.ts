import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, setPriority } from 'node:os';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { processes, type Listed, type Process, type Start } from '../platform/index.ts';
import type { Store } from './store.ts';
import { logFault } from './log.ts';

// An agent starts programs, and those can outlive it, for example when the engine is killed. So the
// engine writes down which processes belong to a turn while it runs. They are ended when the turn
// ends, or else by the next engine, so that nothing runs twice when the user chooses Continue.

export interface AgentProcess extends Process {
  /** Only of what the engine started itself: everything that comes from it has this in its environment. */
  mark?: string | null;
}

const MARK = 'PUFFIN_RUN';
/** By process number, from the start until the engine has written it down. */
const marks = new Map<number, string>();
/** How long an agent has to wait for a look, at most. */
const LONGEST_LOOK = 3000;

const LOOK_EVERY = 500;

export const { identify, startOf } = processes;

/** A command of the agent, and from when until when it went on. */
export interface Command {
  since: number;
  /** Null while it goes on. */
  until: number | null;
  /** The user stopped the turn in the middle of it. */
  isCut?: boolean;
}

/** What has one of these marks. A program with a group of its own whose parent is gone cannot be found in another way. */
async function markedWith(wanted: string[]): Promise<AgentProcess[]> {
  if (!wanted.length) return [];
  const found = await processes.marked(wanted.map((mark) => `${MARK}=${mark}`));
  return found.size ? (await processes.list()).filter(({ pid }) => found.has(pid)).map(withoutParent) : [];
}

/**
 * Starts a program in a process group of its own. It does nothing until `record` has written it
 * down: it first waits for a line on an extra pipe, and leaves when the engine dies before that.
 */
export function spawnRecorded(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal }, record: (pid: number) => void) {
  const { child, gate } = start(processes.heldBack(command, args), options, record);
  gate.end('go\n');
  return child;
}

function start([shell, held]: Start, options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal }, record: (pid: number) => void, more: 'pipe'[] = []) {
  const mark = randomUUID();
  const child = spawn(shell, held, {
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
  const { child, gate } = start(processes.heldBack(command, args, true), options, record, ['pipe']);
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
  processes.freeze(child);
  try {
    await look();
  } finally {
    processes.endNow(child);
  }
}

/** Through which other one a process was found, and when. It holds on to those that are gone, for as long as something that came from them is there. */
interface Origin {
  pid: number;
  started: string;
  from: Origin | null;
  seenAt: number;
}

/** The processes of one turn, or of one question to an agent. What a turn leaves running stays in it. */
export class ProcessTree {
  /** What is there now, and the leader of a group that is there. All of it is written down, and nothing else. */
  private readonly known = new Map<number, AgentProcess>();
  private readonly origins = new Map<number, Origin>();
  /** What goes on after the turn. Null during it. */
  private staying: Set<number> | null = null;
  private readonly leader: AgentProcess | null;
  private readonly timer: NodeJS.Timeout;
  private looking: Promise<void> | null = null;
  private mark: string | null;

  constructor(private readonly store: Store, pid: number) {
    this.leader = identify(pid);
    this.mark = marks.get(pid) ?? null;
    if (this.leader) this.keep([[{ ...this.leader, mark: this.mark }, null]]);
    this.timer = setInterval(() => void this.look(), LOOK_EVERY);
  }

  /** Those that an earlier engine left running. */
  static of(store: Store, [first, ...others]: [AgentProcess, ...AgentProcess[]]): ProcessTree {
    const tree = new ProcessTree(store, first.pid);
    clearInterval(tree.timer);
    tree.mark = first.mark ?? null;
    tree.keep([first, ...others].map((one) => [one, null]));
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
    const all = await processes.list();
    if (!this.store.isOpen) return false;
    const alive = all.filter((one) => this.isKnown(one));
    this.staying = new Set(alive.filter(({ pid }) => this.stays(pid, commands)).map(({ pid }) => pid));
    // The next engine ends all with the mark of an agent, but for that of one that something stays of.
    const staying = [...this.staying].map((pid) => ({ ...this.known.get(pid)!, mark: this.mark }));
    this.store.write(() => staying.forEach((one) => this.store.addProcess(one)));
    const held = this.isHeld(alive, [...this.staying]);
    const isCut = ({ pid }: Listed) => this.commandOf(pid, commands)?.isCut === true;
    const over = alive.filter((one) => !this.staying!.has(one.pid) && (!held || isCut(one)));
    // When nothing stays, nobody looks after this again, so also what is gone already is forgotten.
    await endProcesses(this.store, staying.length ? over.map(({ pid }) => this.known.get(pid)!) : [...this.known.values()], staying);
    return staying.length > 0;
  }

  /** What the agent began in a command and would end with the agent itself. */
  async underAgent(commands: Command[]): Promise<Listed[]> {
    await this.lookNow();
    const all = (await processes.list()).filter((one) => this.isKnown(one));
    return all.filter(({ pid }) => this.stays(pid, commands) && this.isHeld(all, [pid]));
  }

  /** What still runs of what stayed, and what that started since. The rest is forgotten. */
  follow(all: Listed[]): Listed[] {
    this.take(all);
    return all.filter((one) => !one.isOver && this.isKnown(one) && this.staying!.has(one.pid));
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
    if (this.store.isOpen) this.keep(marked.filter((one) => !this.isKnown(one)).map((one) => [one, null]));
  }

  private look(): Promise<void> {
    return (this.looking ??= processes.list()
      .then((all) => (this.store.isOpen ? this.take(all) : clearInterval(this.timer)))
      .catch((error: unknown) => logFault('looking for processes', error))
      .finally(() => (this.looking = null)));
  }

  private isKnown = (one: AgentProcess) => this.known.get(one.pid)?.started === one.started;

  /** Children of known ones, and everything in a group that a known one started. What is gone is forgotten. */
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
    const now = new Map(all.map((one) => [one.pid, one]));
    const alive = new Set(all.filter(({ isOver }) => !isOver).map(({ group }) => group));
    /** One that is over still says whose its group is. The number of a group is not used again while something is in it. */
    const counts = ({ pid, isOver }: Listed) => !isOver || alive.has(pid);
    const found: [AgentProcess, number | null][] = [];
    // In the order in which they were found, so what one came from is before it.
    for (const [pid, from] of ours) {
      const one = now.get(pid)!;
      if (!counts(one)) continue;
      if (this.staying && from !== null && this.staying.has(from)) this.staying.add(pid);
      found.push([withoutParent(one), from]);
    }
    const isThere = new Set(found.map(([{ pid }]) => pid)); // Maybe as another one with the same number.
    this.keep(found, [...this.known.values()].filter(({ pid }) => {
      if (isThere.has(pid) || (!now.has(pid) && alive.has(pid))) return false;
      // The next engine finds by the mark of the agent what nothing else leads to.
      return this.staying !== null || pid !== this.leader?.pid;
    }));
  }

  /** The command that began this one. It is that of the first one on the way from the agent that a command began. */
  private commandOf(pid: number, commands: Command[]): Command | undefined {
    const way: Origin[] = [];
    for (let at = this.origins.get(pid) ?? null; at; at = at.from) way.push(at);
    for (const { pid: one, started, seenAt } of way.reverse()) {
      if (one === this.leader?.pid && started === this.leader.started) continue;
      // The system tells whole seconds, and the agent tells of a command just before or just after it begins.
      const began = Date.parse(started);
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

  /** Each with the one that it was found through. Again when it became another program. All of it is written down in one go, and only then it counts. */
  private keep(found: [AgentProcess, number | null][], gone: AgentProcess[] = []) {
    const changed = found.flatMap(([one, from]) => {
      const before = this.known.get(one.pid);
      const isSame = before?.started === one.started;
      if (isSame && before.program === one.program && before.group === one.group) return [];
      // The mark of the agent stays written down when one that came from it gets its number.
      return [{ one: { ...one, mark: one.mark ?? (this.staying ? this.mark : null) ?? before?.mark ?? null }, from, isSame, before }];
    });
    if (!changed.length && !gone.length) return;
    this.store.write(() => {
      for (const one of gone) this.store.removeProcess(one);
      for (const { one, isSame, before } of changed) {
        if (before && !isSame) this.store.removeProcess(before); // Its number is used again.
        this.store.addProcess(one);
      }
    });
    for (const { pid } of gone) {
      this.known.delete(pid);
      this.origins.delete(pid);
      this.staying?.delete(pid);
    }
    for (const { one, from, isSame } of changed) {
      this.known.set(one.pid, one);
      if (!isSame) this.origins.set(one.pid, { pid: one.pid, started: one.started, from: from === null ? null : (this.origins.get(from) ?? null), seenAt: Date.now() });
    }
  }
}

/**
 * Ends what a command left behind in this folder without any tie to it, such as a server that makes itself loose.
 * Nothing else leads to that but the folder in which it runs. A program in a terminal of the user has a parent.
 */
export async function endLooseIn(store: Store, folder: string, since: number) {
  const there = await processes.workingIn(folder);
  if (!there.size) return;
  // The system tells whole seconds.
  const loose = (await processes.list()).filter((one) => there.has(one.pid) && processes.isLoose(one) && Date.parse(one.started) > since - 1000).map(withoutParent);
  if (!store.isOpen) return;
  for (const one of loose) store.addProcess(one);
  await endProcesses(store, loose);
}

/**
 * Forgets what the last engine wrote down of processes that are gone, without reading it: there can be millions. What stays has the number of something
 * that runs, or of its group, or a mark. `endLeftBehind` looks closer at those.
 */
export async function forgetGone(store: Store) {
  const last = store.lastProcess();
  const all = await processes.list();
  if (!store.isOpen || !all.some(({ pid }) => pid === process.pid)) return; // Without this engine in it, it is no whole list.
  store.forgetProcesses(last, [...new Set(all.flatMap(({ pid, group }) => [pid, group]))]);
}

/** After a crash: ends what the last engine wrote down, and what comes from it. Not those that `stay`, and what comes from the same agent. */
export async function endLeftBehind(store: Store, stay: AgentProcess[] = []) {
  const keyOf = ({ pid, started }: AgentProcess) => `${pid} ${started}`;
  const staying = new Set(stay.map(keyOf));
  const records = store.processes().filter((one) => !staying.has(keyOf(one)));
  const marked = await markedWith(records.flatMap(({ mark }) => (mark && !stay.some((one) => one.mark === mark) ? mark : []))).catch((error: unknown) => (logFault('looking for processes', error), []));
  // One can have become another program just before the crash. Then it goes on under what it is now.
  const exactly = (one: AgentProcess) => `${keyOf(one)} ${one.group} ${one.program}`;
  const known = new Set(records.map(exactly));
  const others = marked.filter((one) => !known.has(exactly(one)) && !staying.has(keyOf(one)));
  const renewed = new Set(others.map(keyOf));
  store.write(() => others.forEach((one) => store.addProcess(one)));
  await endProcesses(store, [...records.filter((one) => !renewed.has(keyOf(one))), ...others], stay);
}

/** Ends these processes with everything in their groups, but for a group with something that has to stay, and forgets each one only when it is gone. */
export async function endProcesses(store: Store, records: AgentProcess[], stay: AgentProcess[] = []) {
  for (const { how, wait } of [{ how: 'ask', wait: 2000 }, { how: 'now', wait: 2000 }] as const) {
    let left = await stillThere(records);
    if (left.length) {
      end(left, records, how, stay);
      for (let waited = 0; waited < wait && left.length; waited += 100) {
        await sleep(100);
        left = await stillThere(records);
      }
    }
    if (!store.isOpen) return;
    const isLeft = new Set(left);
    store.write(() => records.forEach((one) => !isLeft.has(one) && store.removeProcess(one)));
    if (!left.length) return;
  }
}

async function stillThere(records: AgentProcess[]): Promise<AgentProcess[]> {
  const all = new Map((await processes.list()).map((one) => [one.pid, one]));
  return records.filter((record) => {
    const now = all.get(record.pid);
    return now !== undefined && !now.isOver && now.group === record.group && now.started === record.started && now.program === record.program;
  });
}

/**
 * A group number is not used again while a process is in it. So when one of ours is still there, the
 * whole group is ours, also when the one that started it is gone.
 */
function end(left: AgentProcess[], records: AgentProcess[], how: 'ask' | 'now', stay: AgentProcess[]) {
  const leaders = new Set(records.map(({ pid }) => pid));
  const staying = new Set(stay.map(({ group }) => group));
  const groups = new Set(left.map(({ group }) => group).filter((group) => leaders.has(group) && !staying.has(group)));
  processes.end([...groups], left.filter(({ group }) => !groups.has(group)).map(({ pid }) => pid), how);
}

const withoutParent = ({ pid, group, started, program }: Listed): AgentProcess => ({ pid, group, started, program });
