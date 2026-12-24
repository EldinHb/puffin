import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The folder with the database, the socket and the key. The app and the engine both check it before
// they use anything in it.

/** Makes the folder, or checks the one that is there. Throws when someone else could have written in it. */
export function openDataFolder(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = lstatSync(folder);
  if (!stat.isDirectory()) throw new Error(`The data folder is not a folder: ${folder}`);
  if (stat.uid !== process.getuid!()) throw new Error(`The data folder belongs to another user: ${folder}`);
  if (stat.mode & 0o022) throw new Error(`Other users can write in the data folder: ${folder}. Run chmod 700 on it if you trust what is in it.`);
  if (stat.mode & 0o077) chmodSync(folder, 0o700);
}

/** Who knows this may talk to the engine. The page never gets it. */
export function connectionKey(folder: string): string {
  const path = join(folder, 'engine.key');
  try {
    writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(path);
  const key = readFileSync(path, 'utf8');
  if (!stat.isFile() || stat.uid !== process.getuid!() || stat.mode & 0o077 || !/^[0-9a-f]{64}$/.test(key)) {
    throw new Error(`The engine's key is damaged or open to others. Delete it and start again: ${path}`);
  }
  return key;
}
