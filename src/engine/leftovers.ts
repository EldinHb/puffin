import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

// An agent's process goes on when the engine is killed, and finishes the command it was running.
// The next engine ends it first, so that nothing runs twice when the user chooses Continue.

export interface AgentProcess {
  pid: number;
  /** When it started, as the system tells it. A number can be used again by another process. */
  started: string;
}

export function identify(pid: number): AgentProcess | null {
  const started = startOf(pid);
  return started ? { pid, started } : null;
}

export async function endLeftover({ pid, started }: AgentProcess) {
  const isAlive = () => startOf(pid) === started;
  if (!isAlive()) return;
  signal(pid, 'SIGTERM');
  for (let waited = 0; waited < 2000 && isAlive(); waited += 100) await sleep(100);
  if (isAlive()) signal(-pid, 'SIGKILL'); // With everything in its process group.
}

function startOf(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch {
    return ''; // There is no such process.
  }
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name);
  } catch {
    // It ended just now.
  }
}
