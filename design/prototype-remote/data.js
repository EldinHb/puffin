// Example names only. `SCREENS` is read by index.html too.
const MAC = 'Studio Mac';
/** Before pairing nothing tells the name of the Mac, so the page uses the first part of its address. */
const UNKNOWN = 'studio-mac';
const HOST = 'studio-mac.fern-lake.ts.net';
const LONG_NAME = 'Old laptop in the greenhouse, top shelf';

const CHATS = [
  { id: 'frost', project: 'garden-planner', title: 'Frost warnings', status: 'Needs you', look: 'needed' },
  { id: 'export', project: 'garden-planner', title: 'Export of all plants', status: '' },
  { id: 'share', project: 'garden-planner', title: 'Share a garden with a neighbour who has no account yet', status: 'Working', look: 'working' },
  { id: 'dates', project: 'garden-planner', title: 'Dates in the summary', status: '' },
  { id: 'login', project: 'greenhouse-api', title: 'Sign in with a passkey', status: 'Stopped' },
];
const CATEGORIES = [
  ['inbox', 'Inbox', 'inbox'], ['chats', 'Chats', 'forum'], ['files', 'Files', 'folder'], ['search', 'Search', 'search'], ['git', 'Git', 'commit'],
  ['board', 'Board', 'view_kanban'], ['schedules', 'Schedules', 'schedule'], ['plugins', 'Plugins', 'extension'], ['settings', 'Settings', 'settings'],
];
const PAGES = [['look', 'Appearance', 'palette'], ['start', 'New chats', 'forum'], ['safeguards', 'Safeguards', 'shield'], ['projects', 'Projects', 'folder'], ['notices', 'Notifications', 'notifications'], ['remote', 'Remote', 'devices'], ['kept', 'Kept files', 'history'], ['keys', 'Keyboard', 'keyboard']];
const FILES = [['src', 'folder'], ['tests', 'folder'], ['package.json', 'description'], ['README.md', 'description'], ['fern.png', 'image']];

const DEVICES = [
  { id: 'd1', name: 'iPhone', kind: 'language', with: 'Browser', now: true },
  { id: 'd2', name: 'Travel Mac', kind: 'laptop_mac', with: 'Puffin app', now: true },
  { id: 'd3', name: LONG_NAME, kind: 'language', with: 'Browser', seen: 'Last seen on 14 December' },
];

/** What Settings, Remote says for each state. `on` means that devices can reach it. */
const ADMIN = 'Whoever manages the network can turn it on in the Tailscale admin console, under DNS.';
const STATES = {
  'not-installed': ['Tailscale is not on this Mac', 'Puffin uses it so that only devices in your own network can reach this Mac. Install it and sign in there. It is a program of another company, with its own terms.', 'Get Tailscale'],
  'not-running': ['Tailscale is not running', 'Open it and choose Connect.', 'Open Tailscale'],
  'signed-out': ['Tailscale is signed out', 'Open it and sign in, with the same account as on your other devices.', 'Open Tailscale'],
  'not-approved': ['This Mac waits to be let into your Tailscale network', 'Whoever manages the network can approve it in the Tailscale admin console, under Machines.', 'Open the admin console'],
  'dns-off': ['MagicDNS is off in your Tailscale network', `Without it this Mac has no name that your devices can go to. ${ADMIN}`, 'Open the admin console'],
  'https-off': ['HTTPS is off in your Tailscale network', `Puffin only goes over an encrypted address. ${ADMIN}`, 'Open the admin console'],
  other: ['Your Tailscale network does not allow Serve yet', 'Puffin needs it to show itself to your devices. Tailscale has a page where you turn it on.', 'Open that page'],
  'port-in-use': ['Every address that Puffin can use is taken', 'Other programs on this Mac use all of them in Tailscale. Take one away there, and Puffin goes on.', 'Look again'],
  'open-to-all': ['This address is open to the whole internet', 'Tailscale Funnel is on for it, so Puffin stays away from it. Turn Funnel off for this Mac.', 'How to turn it off'],
  'not-undone': ['Remote is off, but its address is still in Tailscale', 'Nothing of Puffin answers there any more. Puffin could not take the address away.', 'Try again'],
  failed: ['Tailscale could not do this', 'It said: “failed to connect to local Tailscale service”.', 'Try again'],
};

const FOLDERS = {
  '~': [['Desktop'], ['Documents'], ['Downloads'], ['Projects'], ['Pictures']],
  '~/Projects': [['garden-planner', 'Has git'], ['greenhouse-api', 'Has git'], ['notes'], ['seed-catalogue-of-everything-we-ever-grew-2019-to-2026', 'Has git']],
  '~/Documents': null,
  '~/Projects/notes': [],
};

const phone = (tab, more) => (s) => { Object.assign(s, { place: 'remote', view: 'tab', tab, cat: 'chats' }, more); };
const settings = (more) => (s) => { Object.assign(s, { place: 'mac', cat: 'settings', tab: 'settings', page: 'remote', view: 'tab', isOn: true, state: 'on', devices: [...DEVICES] }, more); };
const pair = (step) => (s) => { Object.assign(s, { place: 'pair', pair: step }); };
// Name, group, and the size that index.html shows it in.
const SCREENS = [
  ['Remote: off', 'On the Mac', 'window', settings({ isOn: false, state: 'off', devices: [] })],
  ['Remote: turning on', 'On the Mac', 'window', settings({ state: 'starting', devices: [] })],
  ['Remote: on, no devices yet', 'On the Mac', 'window', settings({ devices: [] })],
  ['Remote: on, with devices', 'On the Mac', 'window', settings()],
  ['Remote: what can be in the way', 'On the Mac', 'window', settings({ state: 'https-off', isTrouble: true })],
  ['Add a device', 'On the Mac', 'window', settings({ dialog: 'add' })],
  ['Connect to another Puffin', 'On the Mac', 'window', settings({ dialog: 'connect' })],
  ['A window of another Mac', 'On the Mac', 'window', (s) => Object.assign(s, { place: 'remote', isApp: true, view: 'tab', tab: 'chat:export', cat: 'chats', noside: false })],
  ['A window whose Mac does not answer', 'On the Mac', 'window', (s) => Object.assign(s, { place: 'pair', isApp: true, pair: 'asleep' })],
  ['From the link', 'Pairing', 'phone', pair('link')],
  ['With a code', 'Pairing', 'phone', pair('typed')],
  ['Wrong code', 'Pairing', 'phone', pair('wrong')],
  ['The link is over', 'Pairing', 'phone', pair('over')],
  ['Too many tries', 'Pairing', 'phone', pair('many')],
  ['Removed while in use', 'Pairing', 'phone', pair('removed')],
  ['Remote was turned off', 'Pairing', 'phone', pair('off')],
  ['Chats', 'In use', 'phone', phone('chat:frost', { view: 'list' })],
  ['A chat that asks', 'In use', 'phone', phone('chat:frost')],
  ['Its approval', 'In use', 'phone', phone('chat:frost', { asksOpen: true })],
  ['A result to accept', 'In use', 'phone', phone('chat:export')],
  ['Writing, with the keyboard', 'In use', 'phone', phone('chat:export', { keyboard: true })],
  ['Changes, with a line chosen', 'In use', 'phone', phone('changes', { line: 3 })],
  ['Terminal', 'In use', 'phone', phone('terminal')],
  ['Browser: the page on the Mac', 'In use', 'phone', phone('browser')],
  ['Browser: Puffin is closed there', 'In use', 'phone', phone('browser', { appClosed: true })],
  ['Find', 'In use', 'phone', phone('chat:export', { dialog: 'find' })],
  ['More', 'In use', 'phone', phone('chat:export', { sheet: 'more' })],
  ['Open tabs', 'In use', 'phone', phone('chat:export', { sheet: 'tabs' })],
  ['The connection is lost', 'What differs', 'phone', phone('chat:frost', { line2: 'lost', asksOpen: true })],
  ['A newer Puffin', 'What differs', 'phone', phone('chat:export', { line2: 'newer' })],
  ['Open a folder of the Mac', 'What differs', 'phone', phone('chat:new', { dialog: 'folders' })],
  ['Files from the phone', 'What differs', 'phone', phone('chat:export', { files: true })],
  ['Look at a file', 'What differs', 'phone', phone('chat:export', { files: true, dialog: 'file' })],
  ['A key of a plugin', 'What differs', 'phone', phone('plugin', { cat: 'plugins' })],
  ['A tab of a plugin that is not switched on', 'What differs', 'phone', phone('panel', { cat: 'plugins' })],
  ['Remote, seen from this device', 'What differs', 'phone', settings({ place: 'remote' })],
];
