import { ports, type Listener } from '../platform/index.ts';

// The ports of this computer, for programs that Puffin starts by itself: they reach only their own servers.

/** Where tests start servers of their own: well-known ports, and those that the system gives when nobody asks for one. */
const SERVER_PORTS = [[3000, 3010], [4000, 4010], [4173, 4183], [4200, 4200], [4321, 4321], [5000, 5010], [5173, 5183], [6006, 6006], [8000, 8099], [8443, 8443], [8888, 8888], [9000, 9099], [9229, 9229], ports.given]
  .flatMap(([from, to]) => Array.from({ length: to! - from! + 1 }, (_, index) => from! + index));

/** Behind these a program does what it is told on this computer, or passes on what it gets. */
const NEVER = new Map([
  ...[22, 88, 445, 548, 2375, 2376, 3283, 5900, 9222].map((port) => [port, 'A program can control this computer through it, or get at your files.'] as const),
  ...[53, 1080, 3128, 9050].map((port) => [port, 'A program there passes things on to other computers.'] as const),
]);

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
