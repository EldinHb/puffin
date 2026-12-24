import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { safePath } from '../shell-env.ts';

const run = promisify(execFile);

/** An agent that the user installed, and the environment it would have in their terminal. */
export interface AgentProgram {
  path: string;
  env: Record<string, string>;
}

/** Where a program is that the user can start from a terminal, or undefined. */
export function findProgram(name: string, path: string | undefined): string | undefined {
  const folders = [...safePath(path).split(delimiter), join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return folders.filter(Boolean).map((folder) => join(folder, name)).find(isProgram);
}

function isProgram(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Three numbers. All zero when it does not say. */
export async function versionOf({ path, env }: AgentProgram): Promise<number[]> {
  const { stdout } = await run(path, ['--version'], { env, timeout: 15_000 });
  return stdout.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? [0, 0, 0];
}

/** Below zero when the first is older. */
export const compareVersions = (one: number[], other: number[]) => one.map((part, index) => part - other[index]!).find((difference) => difference !== 0) ?? 0;
