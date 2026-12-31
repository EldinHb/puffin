import { execFileSync } from 'node:child_process';

/**
 * The engines of this data folder, by what each process was started with. Not by engine.pid: that can be half written,
 * which reads as 0 and means the whole process group, or be left by an engine that crashed, and be another program now.
 */
export function enginesOf(home: string): number[] {
  const list = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 << 20 });
  return list.split('\n').flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line.trimEnd()) ?? [];
    return command?.includes('engine.js') && command.includes(home) && Number(pid) > 1 ? [Number(pid)] : [];
  });
}

/** Asks them to stop, and returns at once, with which ones: an app that is still open starts another. */
export function askToEnd(home: string) {
  const asked = enginesOf(home);
  for (const pid of asked) {
    try {
      process.kill(pid, 'SIGTERM');
      process.kill(pid, 'SIGCONT'); // A test may have left it standing still.
    } catch {
      // It stopped by itself.
    }
  }
  return asked;
}

export function isRunning(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
