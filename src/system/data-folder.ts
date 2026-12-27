import { randomBytes } from 'node:crypto';
import { accessSync, closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { disk } from '../platform/index.ts';
import { ProblemError } from '../protocol/index.ts';

// The folder with the database, the socket and the key. The app and the engine both check it before
// they use anything in it.

/** Makes the folder, or checks the one that is there. Throws when someone else could have written in it. */
export function openDataFolder(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = lstatSync(folder);
  if (!stat.isDirectory()) throw refuse(`Puffin's data folder is not a folder: ${folder}.`, 'Move what is there to another place.');
  if (!disk.isMine(stat)) throw refuse(`Puffin's data folder belongs to another user: ${folder}.`, 'Move it to another place.');
  if (disk.canOthersWrite(stat)) throw refuse(`Other users can write in Puffin's data folder: ${folder}.`, `If you trust what is in it, run: ${disk.commandToClose(folder)}`);
  if (!disk.isPrivate(stat)) disk.setRights(folder, 0o700);
  accessSync(folder, constants.R_OK | constants.W_OK | constants.X_OK);
}

/** Makes a file for this user only, when it is not there yet, and returns its path. SQLite gives what it puts beside a database the same rights. */
export function privateFile(path: string): string {
  try {
    closeSync(openSync(path, 'wx', 0o600)); // Closing one that is there would drop the locks that this process has on it.
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return path;
}

/** Takes the rights of others away from a folder of Puffin and from what lies in it. Deeper is out of their reach then. */
export function closeToOthers(folder: string) {
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const path of [folder, ...readdirSync(folder).map((name) => join(folder, name))]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isSymbolicLink() && disk.isMine(stat) && !disk.isPrivate(stat)) disk.setRights(path, stat.mode & 0o700);
  }
}

const refuse = (message: string, fix: string) => new ProblemError('no-access', message, fix);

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
  if (!stat.isFile() || !disk.isMine(stat) || !disk.isPrivate(stat) || !/^[0-9a-f]{64}$/.test(key)) {
    throw refuse("The engine's key is damaged or open to others.", `Delete this file and start again: ${path}`);
  }
  return key;
}

/**
 * Where the copies are that agents work in. Beside the data folder and not in it, because agents may
 * not see that one. The user's own is in a place without a space, which many build tools cannot take.
 */
export const copiesFolder = (folder: string) => (basename(folder) === 'puffin-ide' && !process.env.PUFFIN_HOME ? join(homedir(), '.puffin', 'copies') : `${folder}-copies`);

/** Where the files are that the user gives to agents. Beside the copies, for the same reasons. */
export const filesFolder = (folder: string) => (basename(folder) === 'puffin-ide' && !process.env.PUFFIN_HOME ? join(homedir(), '.puffin', 'files') : `${folder}-files`);

/** Where the repositories are of plugins that are made in Puffin. Beside the copies, for the same reason. */
export const studioFolder = (folder: string) => (basename(folder) === 'puffin-ide' && !process.env.PUFFIN_HOME ? join(homedir(), '.puffin', 'plugins') : `${folder}-plugins`);

/** How the file begins that a damaged database is kept as. */
export const DAMAGED = 'puffin-damaged-';
