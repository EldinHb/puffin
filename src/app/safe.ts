import { app, safeStorage } from 'electron';
import { desktop } from '../platform/index.ts';
import { ProblemError } from '../protocol/index.ts';

/** Where the system keeps what only Puffin may read. Only the app has it: the engine is plain Node. */
export interface Safe {
  /** Encrypted, so that it can be in a file. */
  seal(text: string): Promise<string>;
  /** Throws when it is not from this user on this computer, or the user says no to the system. */
  open(sealed: string): Promise<string>;
}

/** In the Keychain it is called "puffin-ide Safe Storage". An earlier app was called Puffin, and has its own. */
const NAME = 'puffin-ide';

/** The system takes the name that the app has when it starts. Call it before the app is ready. */
export function nameSafe(isPlayed: boolean) {
  app.setName(NAME);
  if (isPlayed) app.commandLine.appendSwitch('use-mock-keychain'); // A test never comes near the Keychain of the user.
}

/** On macOS its key is in the Keychain, and macOS gives that to no other program without asking the user. */
export const safe: Safe = {
  async seal(text) {
    await ready();
    return (await safeStorage.encryptStringAsync(text)).toString('base64');
  },
  async open(sealed) {
    await ready();
    return (await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'))).result;
  },
};

async function ready() {
  // Without it, Electron can fall back to a password that everybody knows.
  if (desktop.safe !== true) throw new ProblemError('no-access', desktop.safe.message);
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new ProblemError('no-access', 'The keychain of this Mac did not open.', 'Unlock it, then try again.');
}
