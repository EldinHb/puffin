import { goesWith, onlyReadsWith, signInHost, tokenHost, type Account, type ToolChoice } from './accounts.ts';
import { stampOf, type ForAgents, type Manifest, type Permission, type Right, type Screen, type ServiceKey } from './plugins.ts';
import { PRODUCT } from './product.ts';

// What a plugin wants, in plain words. The window shows it before the user agrees, and the engine uses
// the same to know whether an update wants more than what was agreed.

export interface RightLine {
  /** "keys" is what can be done with a key, and "key" for which site it is. "account" is one for each place to sign in. */
  id: Permission | 'sends' | 'keys' | 'key' | 'account';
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
  ['agents:ask', 'Ask your agent something from its panel. That uses your subscription, and the text goes to the maker of that agent. The agent knows the email address that you signed in with, and Puffin can only filter it out of the answer'],
  ['agents:words', 'Give your agents instructions'],
  ['agents:tools', 'Give your agents tools'],
  ['git:write', 'Choose what goes in a commit, without making one'],
  ['chats:draft', 'Put text in your reply box. You send it'],
  ['github:read', 'Read issues and pull requests, also private ones'],
  ['git:read', 'See your commits and changes'],
  ['chats:status', 'See which chats are at work'],
  ['notify', 'Send you notifications'],
];

/** To whom a question to an agent goes. */
const MAKER = 'the maker of your agent';
/** What can leave the computer when there is a site to send it to, or an agent to ask. */
const SENDS: [Permission, string][] = [
  ['files:read', 'files of your project'],
  ['chats:read', 'what is said in your chats'],
  ['git:read', 'your commits and changes'],
  ['github:read', 'issues and pull requests, also private ones'],
  ['commands', 'what these commands print'],
  ['agents:tools', 'what your agents give its tools'],
  ['agents:ask', 'what an agent answers it'],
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

type Asks = Pick<Manifest, 'permissions'> & { agent?: ForAgents | undefined; keys?: ServiceKey[] | undefined; accounts?: Account[] | undefined };
/** All in the words of Puffin, because a plugin could call a key anything. */
const sitesOf = ({ keys = [] }: Asks) => new Map(keys.map(({ host, header, prefix, query }) => [`${host}${query === undefined ? '' : ', in the address, which services often write in their logs'}`, `${host} ${header?.toLowerCase()} ${prefix} ${query}`]));
/** What a tool that only reads gets cannot leave. */
const canSend = (name: Permission, { permissions, agent }: Asks) => askedBy(permissions).has(name) && (name !== 'agents:tools' || !!agent?.tools.some(({ onlyReads }) => !onlyReads));

/** One place to sign in, in words of Puffin. Its scopes stand there as the site knows them: nobody else can say what each one means. */
function accountLine(account: Account, had: Account | null | undefined): RightLine {
  const [site, tokens] = [signInHost(account), tokenHost(account)];
  const canChange = !onlyReadsWith(account);
  const others = account.hosts.filter((host) => !goesWith(account, host));
  // `had`: undefined for a first install, and null when the version in use has none like it.
  const isNew = (what: (one: Account) => boolean) => had !== undefined && !(had && what(had));
  const items = [
    ...(canChange ? [{ text: 'This can change or send things in your name', isNew: isNew((one) => !onlyReadsWith(one)) }] : []),
    { text: `It asks ${site} for: ${account.scopes.join(', ')}`, isNew: isNew((one) => account.scopes.every((scope) => one.scopes.includes(scope))) },
    { text: `${account.hosts.join(', ')} ${account.hosts.length === 1 ? 'gets' : 'get'} what you sign in with`, isNew: isNew((one) => account.hosts.every((host) => one.hosts.includes(host))) },
    ...others.map((host) => ({ text: `Puffin does not know that ${host} belongs to ${site}. Whoever has it can use your account`, isNew: isNew((one) => one.hosts.includes(host)) })),
    ...(tokens === site ? [] : [{ text: `The sign-in comes from another site than where you sign in: ${tokens}`, isNew: isNew((one) => tokenHost(one) === tokens) }]),
    { text: `Its panels and code can read there without asking. Sending something needs a click of yours, or a tool or command that you allowed`, isNew: false },
  ];
  const isOther = isNew((one) => JSON.stringify([one.authorize, one.token, one.client, one.fill, one.parameters, one.loopback]) === JSON.stringify([account.authorize, account.token, account.client, account.fill, account.parameters, account.loopback]));
  return { id: 'account', text: `Lets you sign in at ${site} as you`, isNew: isOther || items.some((one) => one.isNew), isMarked: canChange || others.length > 0 || tokens !== site, items };
}

/** `before` is the version in use, or null when there is none. */
export function rightsOf(manifest: Asks, before: Asks | null): RightLine[] {
  const now = askedBy(manifest.permissions);
  const had = before && askedBy(before.permissions);
  const isNew = (name: Permission, which?: string) => had !== null && !(which === undefined ? had.has(name) : had.get(name)?.has(which));
  const lines = TEXTS.flatMap(([id, text]): RightLine[] => {
    const which = now.get(id);
    if (!which) return [];
    const items = [...which].map((one) => ({ text: id.startsWith('files:') ? inWords(one) : one, isNew: isNew(id, one) }));
    return [{ id, text, isNew: isNew(id) || items.some((one) => one.isNew), isMarked: id.startsWith('files:') && [...which].some((one) => HOLDS_KEYS.test(one)), items }];
  });
  const isNewTo = (name: Permission) => before !== null && !canSend(name, before);
  const sends = [
    ...[...(now.get('network') ?? [])].flatMap((host) => SENDS.filter(([name]) => canSend(name, manifest)).map(([name, what]) => ({ text: `${what} to ${host}`, isNew: isNewTo(name) || isNew('network', host) }))),
    // What it puts in a question. The answer comes from there.
    ...(now.has('agents:ask') ? SENDS.filter(([name]) => name !== 'agents:ask' && canSend(name, manifest)).map(([name, what]) => ({ text: `${what} to ${MAKER}`, isNew: isNewTo(name) || isNew('agents:ask') })) : []),
  ];
  const marked: RightLine[] = sends.length ? [{ id: 'sends', text: 'Together these let it send', isNew: sends.some((one) => one.isNew), isMarked: true, items: sends }] : [];
  const known = before && [...sitesOf(before).values()];
  const sites = [...sitesOf(manifest)].map(([text, way]) => ({ text, isNew: known !== null && !known.includes(way) }));
  const isNewKey = sites.some((one) => one.isNew);
  const [keys, key]: RightLine[][] = sites.length
    ? [
        [{ id: 'keys', text: 'With your key it can do what you can do there', isNew: isNewKey, isMarked: true, items: [...new Set(manifest.keys?.map(({ host }) => host))].map((host) => ({ text: `It can ask ${host} anything that your key allows, also when that costs money or changes something. Use a key that can only read, when the service has those.`, isNew: false })) }],
        [{ id: 'key', text: 'Use your key for this site, and never see it', isNew: isNewKey, isMarked: false, items: sites }],
      ]
    : [[], []];
  const accounts = (manifest.accounts ?? []).map((account) => accountLine(account, before ? before.accounts?.find(({ id }) => id === account.id) ?? null : undefined));
  return [...marked, ...accounts.filter((one) => one.isMarked), ...keys!, ...lines.filter((one) => one.isMarked), ...accounts.filter((one) => !one.isMarked), ...key!, ...lines.filter((one) => !one.isMarked)];
}

const inWords = (path: string) => (path === '**' ? 'every file, but none that often hold keys' : HOLDS_KEYS.test(path) && !path.includes('*') ? `${path}, which often holds keys` : path);

export const SCREEN_NAMES: Record<Screen, string> = { start: 'the start page', board: 'the board', files: 'Files', search: 'Search', git: 'Git' };

export interface AddedLine {
  kind: 'name' | 'theme' | 'layout' | 'category' | 'tab' | 'replaces' | 'block' | 'command' | 'settings' | 'code' | 'slot' | 'tool' | 'skill' | 'specialist' | 'prompt';
  text: string;
  /** What agents will read, in full. Show it as plain text, not drawn as Markdown, which can hide some of it. The user has to have opened it before agreeing. */
  words?: string;
  isNew: boolean;
}

/** What you will see of it in the app. */
export function addsOf(manifest: Manifest, before: Manifest | null): AddedLine[] {
  const linesOf = ({ name, theme, layout, categories, tabs, replaces, blocks, commands, settings, hasSettings, code, slots, agent }: Manifest): Omit<AddedLine, 'isNew'>[] => [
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
    ...(agent?.tools ?? []).map((one) => ({ kind: 'tool' as const, text: `A tool “${one.title}” for your agents, which ${one.onlyReads ? 'only reads' : one.fetches !== undefined ? 'only looks something up with your sign-in' : 'asks you as the mode wants'}`, words: [one.name, one.description, ...one.input.map((field) => `${field.name}: ${field.about}${field.type === 'choice' ? ` (${field.choices.join(', ')})` : ''}`)].join('\n') })),
    ...(agent?.skills ?? []).map((one) => ({ kind: 'skill' as const, text: `Instructions “${one.name}” for your agents`, words: `${one.id}: ${one.when}\n\n${one.text}` })),
    ...(agent?.specialists ?? []).map((one) => ({ kind: 'specialist' as const, text: `A specialist “${one.name}”, who only reads. It is off until you turn it on in Settings`, words: `${one.id}: ${one.line}\n\n${one.text}` })),
    ...(agent?.prompts ?? []).map((one) => ({ kind: 'prompt' as const, text: `A prompt “${one.name}”`, words: one.text })),
    ...(hasSettings || settings.length ? [{ kind: 'settings' as const, text: 'A page in Settings' }] : []),
  ];
  // Another word for an agent is another instruction.
  const keyOf = ({ kind, text, words }: Omit<AddedLine, 'isNew'>) => JSON.stringify([kind, text, words]);
  const had = before && new Set(linesOf(before).map(keyOf));
  return linesOf(manifest).map((one) => ({ ...one, isNew: had !== null && !had.has(keyOf(one)) }));
}

/** The names of tools for which "Don't ask" and "Ask once per chat" go back with this version, and those that stay on "Don't ask" with other code. */
export function choicesAfter(chosen: Record<string, ToolChoice>, before: Manifest, manifest: Manifest): { back: string[]; stays: string[] } {
  const [back, stays]: string[][] = [[], []];
  for (const [name, choice] of Object.entries(chosen)) {
    if (choice !== 'never' && choice !== 'once') continue;
    const [had, has] = [before, manifest].map((one) => one.agent?.tools.find((tool) => tool.name === name));
    if (!had) continue;
    if (!has || stampOf(before, had) !== stampOf(manifest, has)) back!.push(had.title);
    else if (choice === 'never') stays!.push(had.title);
  }
  return { back: back!, stays: stays! };
}

/** Whether the user has to agree again: a first install, or an update with anything that was not agreed. */
export const wantsMore = (manifest: Manifest, before: Manifest | null) =>
  before === null || rightsOf(manifest, before).some((one) => one.isNew) || addsOf(manifest, before).some((one) => one.isNew);
