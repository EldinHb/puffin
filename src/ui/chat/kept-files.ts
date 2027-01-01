import { engineState, onBack, request } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedId, sharedStore } from '../lib/saved.ts';
import { tabById } from '../panes/workspace.ts';
import { undos } from '../shell/state.ts';
import { choices } from './drafts.ts';
import { files, tellOut } from './files.ts';
import { sending } from './sending.ts';

const DAY = 24 * 3600_000;
const LOOK_EVERY = 3600_000;

/** Chats that went with their project, and until when they can come back with it: also after a restart, and by opening the folder again. */
export const awayUntil = sharedStore<Record<string, number>>('away-until', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).filter((one): one is [string, number] => typeof one[1] === 'number' && one[1] > Date.now())) : null,
);

/** Also a removed chat, for as long as the user can bring it back, and a new one that is on its way without a tab. */
const isThere = (key: string) =>
  engineState().chats.has(key) || undos.get().some(({ chatIds }) => chatIds?.includes(key)) || (awayUntil.get()[key] ?? 0) > Date.now() || tabById(key) !== undefined || key in choices.get();

/**
 * Tells the engine which files are in a message that it does not have yet. It deletes others that were never sent after
 * two days, and forgets what it did not hear again for a month. All drafts are saved in one place, so the id is of that place.
 */
export function followFiles() {
  const windowId = savedId();
  let told: string | null = null;
  let toldAt = 0;
  const tell = () => {
    const fileIds = [...new Set([...Object.entries(files.get()).flatMap(([key, own]) => (isThere(key) ? [own] : [])), ...sending.get().map((one) => one.files)].flat().map(({ id }) => id))];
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
  undos.subscribe(tell);
  awayUntil.subscribe(tell);
  onBack(again);
  setInterval(tell, LOOK_EVERY); // A timer of a whole day stands still while the computer sleeps.
  again();
}
