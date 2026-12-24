import { app } from 'electron';
import { join, resolve } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { connectionKey, openDataFolder } from '../system/data-folder.ts';

// macOS allows 103 bytes for the path of a socket.
const LONGEST_SOCKET_PATH = 103;

export interface Home {
  /** Everything Puffin stores is in here: database, socket, log and the window's own storage. */
  folder: string;
  socketPath: string;
  /** What the engine wants to hear first. The page never gets it. */
  key: string;
  /** Development and test runs get the fake agent, unless PUFFIN_AGENT says claude. */
  agent: 'claude' | 'fake';
}

/**
 * PUFFIN_HOME gives a development or test run its own folder, and with it its own engine.
 * The normal folder is not called "Puffin", because an earlier app with that name uses that one.
 */
export function findHome(): Home {
  const trial = process.env.PUFFIN_HOME;
  const folder = trial ? resolve(trial) : join(app.getPath('appData'), 'puffin-ide');
  const socketPath = join(folder, 'engine.sock');
  if (Buffer.byteLength(socketPath) > LONGEST_SOCKET_PATH) {
    throw new ProblemError('invalid', `The path of Puffin's data folder is too long: ${folder}.`, `macOS allows ${LONGEST_SOCKET_PATH - '/engine.sock'.length} characters, and this has ${Buffer.byteLength(folder)}. Set PUFFIN_HOME to a shorter one.`);
  }
  openDataFolder(folder);
  return { folder, socketPath, key: connectionKey(folder), agent: trial && process.env.PUFFIN_AGENT !== 'claude' ? 'fake' : 'claude' };
}
