import { app } from 'electron';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// macOS allows 103 bytes for the path of a socket.
const LONGEST_SOCKET_PATH = 103;

export interface Home {
  /** Everything Puffin stores is in here: database, socket, log and the window's own storage. */
  folder: string;
  socketPath: string;
  /** True for development and test runs, which get the fake agent. */
  isTrial: boolean;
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
    throw new Error(`The data folder needs a shorter path, for the engine's socket: ${folder}`);
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return { folder, socketPath, isTrial: Boolean(trial) };
}
