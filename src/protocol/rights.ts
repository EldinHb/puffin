import type { Manifest, Permission, Right, Screen } from './plugins.ts';
import { PRODUCT } from './product.ts';

// What a plugin wants, in plain words. The window shows it before the user agrees, and the engine uses
// the same to know whether an update wants more than what was agreed.

export interface RightLine {
  id: Permission | 'sends';
  text: string;
  /** Not in the version in use. Of a first install nothing is new, because all of it is. */
  isNew: boolean;
  /** Show it apart, and first. */
  isMarked: boolean;
  /** Exactly which files, sites or commands. Empty when the text says it all. */
  items: { text: string; isNew: boolean }[];
}

/** From what can do most to what does least. */
const TEXTS: [Permission, string][] = [
  ['files:write', 'Change these files in the project you use it in'],
  ['commands', 'Run these commands in the copy of a chat, in a sandbox and without network'],
  ['network', 'Talk to these sites'],
  ['files:read', 'Read these files in the project you use it in'],
  ['chats:read', 'Read what is said in your chats'],
  ['agents:words', 'Give your agents instructions'],
  ['agents:tools', 'Give your agents tools'],
  ['git:write', 'Choose what goes in a commit, without making one'],
  ['chats:draft', 'Put text in your reply box. You send it'],
  ['github:read', 'Read issues and pull requests, also private ones'],
  ['git:read', 'See your commits and changes'],
  ['chats:status', 'See which chats are at work'],
  ['notify', 'Send you notifications'],
];

/** What can leave the computer when there is a site to send it to. */
const SENDS: [Permission, string][] = [
  ['files:read', 'files of your project'],
  ['chats:read', 'what is said in your chats'],
  ['git:read', 'your commits and changes'],
  ['github:read', 'issues and pull requests, also private ones'],
  ['commands', 'what these commands print'],
];

/** Files that often hold keys or passwords. Only the exact name gives one of these to a plugin. */
const HOLDS_KEYS = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|\.pgpass|id_[a-z0-9]+|[^/]*(secret|credential|password|token)[^/]*|[^/]*\.(pem|key|p12|pfx|keystore|jks))$/i;

/** Whether a file with this name often holds keys or passwords. */
export const holdsKeys = (path: string) => HOLDS_KEYS.test(path);

/** What it may do, by name, with exactly which. An empty list is all of it. */
export function askedBy(rights: Right[]): Map<Permission, Set<string>> {
  const all = new Map<Permission, Set<string>>();
  for (const one of rights) {
    const name = typeof one === 'string' ? one : one.right;
    const which = typeof one === 'string' ? [] : 'paths' in one ? one.paths : 'hosts' in one ? one.hosts : one.commands;
    all.set(name, new Set([...(all.get(name) ?? []), ...which]));
  }
  return all;
}

/** `before` is the version in use, or null when there is none. */
export function rightsOf({ permissions }: Pick<Manifest, 'permissions'>, before: Pick<Manifest, 'permissions'> | null): RightLine[] {
  const now = askedBy(permissions);
  const had = before && askedBy(before.permissions);
  const isNew = (name: Permission, which?: string) => had !== null && !(which === undefined ? had.has(name) : had.get(name)?.has(which));
  const lines = TEXTS.flatMap(([id, text]): RightLine[] => {
    const which = now.get(id);
    if (!which) return [];
    const items = [...which].map((one) => ({ text: id.startsWith('files:') ? inWords(one) : one, isNew: isNew(id, one) }));
    return [{ id, text, isNew: isNew(id) || items.some((one) => one.isNew), isMarked: id.startsWith('files:') && [...which].some((one) => HOLDS_KEYS.test(one)), items }];
  });
  const sends = [...(now.get('network') ?? [])].flatMap((host) =>
    SENDS.filter(([name]) => now.has(name)).map(([name, what]) => ({ text: `${what} to ${host}`, isNew: isNew(name) || isNew('network', host) })),
  );
  const marked: RightLine[] = sends.length ? [{ id: 'sends', text: 'Together these let it send', isNew: sends.some((one) => one.isNew), isMarked: true, items: sends }] : [];
  return [...marked, ...lines.filter((one) => one.isMarked), ...lines.filter((one) => !one.isMarked)];
}

const inWords = (path: string) => (path === '**' ? 'every file, but none that often hold keys' : HOLDS_KEYS.test(path) && !path.includes('*') ? `${path}, which often holds keys` : path);

export const SCREEN_NAMES: Record<Screen, string> = { start: 'the start page', board: 'the board', files: 'Files', search: 'Search', git: 'Git' };

export interface AddedLine {
  kind: 'name' | 'theme' | 'layout' | 'category' | 'tab' | 'replaces' | 'block' | 'command' | 'settings' | 'code' | 'slot';
  text: string;
  isNew: boolean;
}

/** What you will see of it in the app. */
export function addsOf(manifest: Manifest, before: Manifest | null): AddedLine[] {
  const linesOf = ({ name, theme, layout, categories, tabs, replaces, blocks, commands, settings, hasSettings, code, slots }: Manifest): Omit<AddedLine, 'isNew'>[] => [
    { kind: 'name', text: `Its name in ${PRODUCT} is “${name}”` },
    ...(theme ? [{ kind: 'theme' as const, text: 'A theme that you can choose in Appearance' }] : []),
    ...(layout ? [{ kind: 'layout' as const, text: 'Another layout, with its look or alone, that you can choose in Appearance' }] : []),
    ...categories.map((one) => ({ kind: 'category' as const, text: `“${one.name}” at the side` })),
    ...tabs.map((one) => ({ kind: 'tab' as const, text: `A tab “${one.name}”` })),
    ...replaces.map((one) => ({ kind: 'replaces' as const, text: `A screen that you can put in the place of ${SCREEN_NAMES[one.screen]}` })),
    ...blocks.flatMap(({ kinds, opens }) => kinds.map((kind) => ({ kind: 'block' as const, text: `A button on ${kind} blocks in answers. A click gives “${tabs.find(({ id }) => id === opens)?.name ?? opens}” the text of that block` }))),
    ...commands.map((one) => ({ kind: 'command' as const, text: `A command “${one.name}”` })),
    ...slots.map((one) => ({ kind: 'slot' as const, text: one.where === 'category' ? `A badge on “${categories.find(({ id }) => id === one.category)?.name ?? one.category}”` : one.where === 'reply' ? 'A line at the reply box' : 'A line on the result of a chat' })),
    ...(code ? [{ kind: 'code' as const, text: 'Code that also runs when none of its screens is open, in a sandbox' }] : []),
    ...(hasSettings || settings.length ? [{ kind: 'settings' as const, text: 'A page in Settings' }] : []),
  ];
  const had = before && new Set(linesOf(before).map(({ kind, text }) => `${kind} ${text}`));
  return linesOf(manifest).map((one) => ({ ...one, isNew: had !== null && !had.has(`${one.kind} ${one.text}`) }));
}

/** Whether the user has to agree again: a first install, or an update with anything that was not agreed. */
export const wantsMore = (manifest: Manifest, before: Manifest | null) =>
  before === null || rightsOf(manifest, before).some((one) => one.isNew) || addsOf(manifest, before).some((one) => one.isNew);
