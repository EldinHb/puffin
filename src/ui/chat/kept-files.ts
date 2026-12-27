import { engineState, onBack, request } from '../client.ts';
import { savedId } from '../lib/saved.ts';
import { files, tellOut } from './files.ts';
import { sending } from './sending.ts';

const DAY = 24 * 3600_000;
const LOOK_EVERY = 3600_000;

/**
 * Tells the engine which files are in a message that it does not have yet. It deletes others that were never sent after
 * two days, and forgets what it did not hear again for a month. All drafts are saved in one place, so the id is of that place.
 */
export function followFiles() {
  const windowId = savedId();
  let told: string | null = null;
  let toldAt = 0;
  const tell = () => {
    const fileIds = [...new Set([...Object.values(files.get()), ...sending.get().map((one) => one.files)].flat().map(({ id }) => id))];
    const now = fileIds.join();
    if ((now === told && Date.now() - toldAt < DAY) || engineState().connection !== 'online') return;
    told = now;
    toldAt = Date.now();
    request('keepFiles', { windowId, fileIds }).catch(() => (toldAt = 0)); // The next connection or the next look does this again.
  };
  const again = () => {
    told = null;
    tellOut();
    tell();
  };
  files.subscribe(tell);
  sending.subscribe(tell);
  onBack(again);
  setInterval(tell, LOOK_EVERY); // A timer of a whole day stands still while the computer sleeps.
  again();
}
