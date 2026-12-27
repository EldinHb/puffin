import { engineState, onBack, request } from '../client.ts';
import { files, tellOut } from './files.ts';
import { sending } from './sending.ts';

/** Tells the engine which files are in a message that it does not have yet. It deletes others that were never sent after two days. */
export function followFiles() {
  let told: string | null = null;
  const tell = () => {
    const fileIds = [...new Set([...Object.values(files.get()), ...sending.get().map((one) => one.files)].flat().map(({ id }) => id))];
    const now = fileIds.join();
    if (now === told || engineState().connection !== 'online') return;
    told = now;
    request('keepFiles', { fileIds }).catch(() => {}); // Without a connection, the next one does this again.
  };
  const again = () => {
    told = null;
    tellOut();
    tell();
  };
  files.subscribe(tell);
  sending.subscribe(tell);
  onBack(again);
  again();
}
