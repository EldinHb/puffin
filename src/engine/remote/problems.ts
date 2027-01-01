import { NoWay } from './way.ts';

// What stands in the way, in the words that the user reads: design/remote.md, section 1. The real Tailscale and the
// played one say the same.

const ADMIN = 'https://login.tailscale.com/admin';

export const notInstalled = () => new NoWay('not-installed', 'Tailscale is not on this Mac', 'Puffin uses it so that only devices in your own network can reach this Mac. Install it and sign in there. It is a program of another company, with its own terms.', 'https://tailscale.com/download');
export const notRunning = () => new NoWay('not-running', 'Tailscale is not running', 'Open it and choose Connect.');
export const signedOut = () => new NoWay('signed-out', 'Tailscale is signed out', 'Open it and sign in, with the same account as on your other devices.');
export const notApproved = () => new NoWay('not-approved', 'This Mac waits to be let into your Tailscale network', 'Whoever manages the network can approve it in the Tailscale admin console, under Machines.', `${ADMIN}/machines`);
export const dnsOff = () => new NoWay('dns-off', 'MagicDNS is off in your Tailscale network', 'Without it this Mac has no name that your devices can go to. Whoever manages the network can turn it on in the Tailscale admin console, under DNS.', `${ADMIN}/dns`);
export const httpsOff = () => new NoWay('https-off', 'HTTPS is off in your Tailscale network', 'Puffin only goes over an encrypted address. Whoever manages the network can turn it on in the Tailscale admin console, under DNS.', `${ADMIN}/dns`);
export const portInUse = () => new NoWay('port-in-use', 'Every address that Puffin can use is taken', 'Other programs on this Mac use all of them in Tailscale. Take one away there, and Puffin goes on.');
export const openToAll = () => new NoWay('open-to-all', 'This address is open to the whole internet', 'Tailscale Funnel is on for it, so Puffin stays away from it. Turn Funnel off for this Mac.', 'https://tailscale.com/kb/1223/funnel');
/** For a server on localhost: what is left is in use, or was the address of another one. */
export const numbersUsedUp = () => new NoWay('port-in-use', 'There is no address left for this server', 'Each is in use, or was that of a server on another port, whose page the browser of your device still remembers. Open a port that you opened before.');
/** Tailscale printed a page where the user says yes. */
export const notAllowed = (page: string) => new NoWay('other', 'Your Tailscale network does not allow Serve yet', 'Puffin needs it to show itself to your devices. Tailscale has a page where you turn it on.', page);
/** `said`: its own first line. */
export const failed = (said: string | null) => new NoWay('other', 'Tailscale could not do this', said === null ? 'It said nothing about why. Install the newest version of Tailscale.' : `It said: “${said}”.`);
export const noNameNow = () => new NoWay('not-running', 'Tailscale does not say what this Mac is called', 'Open it and sign in.');
/** It is off, and what led here is still there. Puffin holds its port and keeps trying to take it away. `why`: what is in the way, and what helps. */
export const notUndone = (why: string) => new NoWay('not-undone', 'Remote is off, but its address is still in Tailscale', `Puffin refuses everybody there, and takes the address away as soon as it can. ${why}`);
export const ofOtherAccount = () => notUndone('It was made with another Tailscale account on this Mac, or before you signed in again. Change to that account in Tailscale once. When you removed that account, the address is gone already.');
export const besideOthers = (name: string) => notUndone(`It is at ${name}. This Mac had another name before, and under that one you serve something on the same port, which Tailscale would close too. Take that away when you do not need it: \`tailscale serve status\` shows it.`);
export const underOtherName = (name: string) => notUndone(`It is under ${name}, and Tailscale only changes what is under the name that this Mac has now. Give this Mac that name again in Tailscale for a moment. Or look at \`tailscale serve status\`, and when you need nothing of what is there, \`tailscale serve reset\` takes all of it away.`);
