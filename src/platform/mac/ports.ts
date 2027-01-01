import { execFile } from 'node:child_process';
import type { Listener, Ports } from '../types.ts';

export const ports: Ports = {
  local: '127.0.0.1',
  given: [49152, 65535],

  async listeners() {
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
  },
};
