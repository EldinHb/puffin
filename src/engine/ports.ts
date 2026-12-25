import { execFile } from 'node:child_process';

// The ports of this computer, for programs that Puffin starts by itself: they reach only their own servers.

/** Where tests start servers of their own: well-known ports, and those that macOS gives when nobody asks for one. */
const SERVER_PORTS = [[3000, 3010], [4000, 4010], [4173, 4183], [4200, 4200], [4321, 4321], [5000, 5010], [5173, 5183], [6006, 6006], [8000, 8099], [8443, 8443], [8888, 8888], [9000, 9099], [9229, 9229], [49152, 65535]]
  .flatMap(([from, to]) => Array.from({ length: to! - from! + 1 }, (_, index) => from! + index));

/** Behind these a program does what it is told on this computer, or passes on what it gets. */
const NEVER = new Map([
  ...[22, 88, 445, 548, 2375, 2376, 3283, 5900, 9222].map((port) => [port, 'A program can control this computer through it, or get at your files.'] as const),
  ...[53, 1080, 3128, 9050].map((port) => [port, 'A program there passes things on to other computers.'] as const),
]);

export interface Listener {
  pid: number;
  program: string;
}

/** By port, what has it open now. Not what another user of this computer runs: macOS does not tell that. */
export async function listeners(): Promise<Map<number, Listener>> {
  const output = await new Promise<string>((resolve, reject) =>
    // It also ends with 1 when it found nothing.
    execFile('/usr/sbin/lsof', ['+c0', '-nP', '-iTCP', '-sTCP:LISTEN', '-iUDP', '-Fpcn'], { maxBuffer: 64 << 20, timeout: 30_000 }, (error, out) => (error && error.code !== 1 ? reject(new Error('Puffin could not see which programs listen on this computer.')) : resolve(out))),
  );
  const found = new Map<number, Listener>();
  let now: Listener = { pid: 0, program: '' };
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) now = { pid: Number(line.slice(1)), program: '' };
    else if (line.startsWith('c')) now.program = line.slice(1).replace(/\\x20/g, ' ');
    const port = /^n[^>]*:(\d+)$/.exec(line)?.[1];
    if (port && !found.has(Number(port))) found.set(Number(port), now);
  }
  return found;
}

/** The folder that a program works in now. Null when it is gone, or not of this user. */
export const workingFolder = (pid: number): Promise<string | null> =>
  new Promise((resolve) =>
    execFile('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeout: 10_000 }, (error, out) => resolve(error ? null : (/^n(\/.*)$/m.exec(out)?.[1] ?? null))),
  );

/**
 * Of those for servers, the ones on which no program of the user listens now: such a program could pass
 * something on. One that starts later, or that another user runs, is not noticed.
 */
export const freePorts = (taken: Map<number, Listener>) => SERVER_PORTS.filter((port) => !taken.has(port));

/** `localhost:5432` as a number. Null when it is no port. */
export const portOf = (place: string) => (/^localhost:\d{1,5}$/.test(place) ? Number(place.slice('localhost:'.length)) : null);

/** Why the user cannot open this port for an agent that works by itself. */
export function cannotOpenPort(port: number, taken: Map<number, Listener>): string | null {
  if (port < 1 || port > 65535) return 'There is no such port.';
  return NEVER.get(port) ?? (taken.get(port)?.pid === process.pid ? 'It is Puffin’s own.' : null);
}
