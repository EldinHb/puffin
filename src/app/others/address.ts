import { ports } from '../../platform/index.ts';
import { PAIR_FRAGMENT, ProblemError } from '../../protocol/index.ts';

const NOT_ONE = new ProblemError('invalid', 'This is not an address of a Puffin. It ends in .ts.net.', null);
const LONGEST = 2000;
const IN_TAILSCALE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/;

export interface Given {
  /** With nothing behind the name and the port. */
  address: string;
  /** From a link that pairs. It goes to the page of that Puffin, and is never written down. */
  code: string | null;
}

/** Reads what the user pasted: a link of “Add a device”, or only the address. `mayBeHere` is for tests, where the other Puffin is on this computer too. */
export function readAddress(text: string, { own = null, mayBeHere = false }: { own?: string | null; mayBeHere?: boolean } = {}): Given {
  const typed = text.trim();
  if (!typed) throw new ProblemError('invalid', 'Paste the link first.');
  const whole = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
  if (typed.length > LONGEST || !URL.canParse(whole)) throw NOT_ONE;
  const url = new URL(whole);
  const isHere = mayBeHere && [ports.local, 'localhost'].includes(url.hostname) && ['http:', 'https:'].includes(url.protocol);
  if (!isHere && (url.protocol !== 'https:' || !IN_TAILSCALE.test(url.hostname))) throw NOT_ONE;
  if (url.username || url.password) throw NOT_ONE;
  if (url.origin === own) throw new ProblemError('invalid', 'This is the address of this Mac. Copy the link on the other one.');
  const code = url.hash.startsWith(`#${PAIR_FRAGMENT}`) ? url.hash.slice(PAIR_FRAGMENT.length + 1) : '';
  return { address: url.origin, code: /^[\w-]{1,100}$/.test(code) ? code : null };
}

/** The first part of its name, until the other Mac says what it is called. */
export const firstName = (address: string) => {
  const { hostname, port } = new URL(address);
  return hostname.endsWith('.ts.net') ? hostname.split('.')[0]! : `${hostname}${port && `:${port}`}`;
};
