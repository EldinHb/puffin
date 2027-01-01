import { Icon } from '../components/Icon.tsx';
import { localServer } from './local-address.ts';
import { canOpenOnDevice, openOnDevice } from './local.ts';

/** A small button beside a link to localhost. A finger has no menu for a link everywhere. Nothing on the Mac itself. */
export function OpenHere({ address }: { address: string }) {
  if (!canOpenOnDevice(address)) return null;
  const name = `Open localhost:${localServer(address)!.port} on this device`;
  return (
    <button type="button" className="openhere" aria-label={name} data-tip="Opens the real page in a new tab" onClick={() => openOnDevice(address)}>
      <Icon name="open_in_new" />
    </button>
  );
}
