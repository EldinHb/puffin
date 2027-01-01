import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The file that says the user has heard it. */
const HEARD = 'remote-goes-on';

/**
 * The first quit while other devices can reach this Puffin: the user thinks it is gone, and it is not. Said once,
 * and never again, also when it could not be shown.
 */
export function sayItGoesOn(folder: string, isRemoteOn: boolean, show: (title: string, text: string) => void) {
  if (!isRemoteOn) return;
  try {
    writeFileSync(join(folder, HEARD), '', { flag: 'wx' });
  } catch {
    return; // Said before, or a folder that cannot be written to, where it would be said each time.
  }
  show('Puffin goes on in the background', 'So your devices can still reach this Mac. Settings, Remote turns that off.');
}
