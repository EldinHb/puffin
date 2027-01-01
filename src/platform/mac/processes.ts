import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { Listed, Process, Processes } from '../types.ts';

const COLUMNS = ['-o', 'pid=,ppid=,pgid=,stat=,lstart=,comm='];
const PS = { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin' }, maxBuffer: 16 * 1024 * 1024 } as const;

const HELD = 'read -r go <&3 && exec "$0" "$@" 3<&-';
/** A command that ends its whole group does not end this shell. */
const WATCHED = 'read -r go <&3 || exit; trap : TERM INT HUP; "$0" "$@" 3<&- 4>&-; echo $? >&4; exec 4>&- >/dev/null </dev/null; read -r go <&3';

/**
 * Before, a start was written down as `ps` says it, in the time zone of that moment. Then the same process seemed to be
 * another one when the user travelled.
 */
function startOf(started: string): string {
  const at = Date.parse(started);
  return Number.isNaN(at) ? started : new Date(at).toISOString();
}

function readList(output: string, read = (started: string) => startOf(`${started} UTC`)): Listed[] {
  return output.split('\n').flatMap((line) => {
    const [, pid, parent, group, state, started, program] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line) ?? [];
    return pid ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), started: read(started!), program: program!.trim(), ...(state!.startsWith('Z') && { isOver: true }) }] : [];
  });
}

export const processes: Processes = {
  ownGroup: { detached: true },
  heldBack: (command, args, isWatched = false) => ['/bin/sh', ['-c', isWatched ? WATCHED : HELD, command, ...args]],

  list: async () => readList((await promisify(execFile)('ps', ['-ax', ...COLUMNS], PS)).stdout),

  identify(pid): Process | null {
    try {
      const [found] = readList(execFileSync('ps', ['-p', String(pid), ...COLUMNS], PS));
      return found ? { pid: found.pid, group: found.group, started: found.started, program: found.program } : null;
    } catch {
      return null; // There is no such process.
    }
  },

  startOf,

  /** In the time zone of now, just as `ps` says it. */
  localStartOf(pid) {
    const { LC_ALL, PATH } = PS.env;
    return readList(execFileSync('ps', ['-p', String(pid), ...COLUMNS], { ...PS, env: { LC_ALL, PATH } }), (started) => started)[0]!.started;
  },

  async marked(texts) {
    // It has the environment of every program, so it can be very large, just when very many run. The text holds
    // passwords, so nothing of it is kept.
    const ps = spawn('ps', ['-axwwE', '-o', 'pid=,command='], { env: PS.env, stdio: ['ignore', 'pipe', 'ignore'] });
    const found = new Set<number>();
    const read = async () => {
      for await (const line of createInterface({ input: ps.stdout.setEncoding('latin1') })) if (texts.some((text) => line.includes(text))) found.add(Number.parseInt(line, 10));
    };
    const [[code]] = await Promise.all([once(ps, 'close') as Promise<[number | null]>, read()]);
    if (code !== 0) throw new Error('The list of processes was cut off.');
    return found;
  },

  async workingIn(folder) {
    // It answers with an error when it may not look at some of them.
    const listed = await new Promise<string>((done) => execFile('/usr/sbin/lsof', ['-nP', '-u', String(process.getuid!()), '-d', 'cwd', '-Fpn'], { maxBuffer: 64 << 20, timeout: 30_000 }, (_, output) => done(output)));
    const there = new Set<number>();
    let pid = 0;
    for (const line of listed.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n') && `${line.slice(1)}/`.startsWith(`${folder}/`)) there.add(pid);
    }
    return there;
  },

  debugSignal: 'SIGUSR1',
  isLoose: ({ parent }) => parent === 1,

  end(groups, pids, how) {
    for (const target of [...groups.map((group) => -group), ...pids]) {
      try {
        process.kill(target, how === 'ask' ? 'SIGTERM' : 'SIGKILL');
      } catch {
        // It ended just now.
      }
    }
  },
  endNow: (child) => void child.kill('SIGKILL'),
  freeze: (child) => void child.kill('SIGSTOP'),

  async commandsOf(pids) {
    if (!pids.length) return new Map();
    // It ends with 1 when one of them is gone.
    const { stdout } = await promisify(execFile)('/bin/ps', ['-ww', '-o', 'pid=,command=', '-p', pids.join(',')], { env: { LC_ALL: 'en_US.UTF-8' }, maxBuffer: 16 << 20 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
    return new Map(stdout.split('\n').flatMap((line) => {
      const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
      return pid ? [[Number(pid), command!]] : [];
    }));
  },

  async portsOf(pids) {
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
  },

  bootId() {
    try {
      return execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  },

  folderOf: (pid) =>
    new Promise((resolve) =>
      execFile('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeout: 10_000 }, (error, out) => resolve(error ? null : (/^n(\/.*)$/m.exec(out)?.[1] ?? null))),
    ),

  async useOf(pids) {
    // An answer without them all has another exit code.
    const { stdout } = await promisify(execFile)('/bin/ps', ['-o', 'pid=,rss=,time=', '-p', pids.join()], { env: { LC_ALL: 'C' } }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
    return stdout.split('\n').flatMap((line) => {
      const [pid, memory, time] = line.trim().split(/\s+/);
      return time ? [{ pid: Number(pid), memory: Number(memory), time: millisecondsOf(time) }] : [];
    });
  },
};

/** `1:02:03.45` or `2:03.45`, as `ps` says it. */
const millisecondsOf = (time: string) => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000;
