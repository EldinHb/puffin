import { z } from 'zod';
import { Account, GivenAccount, ToolChoice } from './accounts.ts';
import { isHost } from './hosts.ts';
import { Theme } from './look.ts';
import { Problem } from './problem.ts';
import { Source, Usage } from './records.ts';
import { visible } from './visible.ts';

const id = z.string().min(1);

/**
 * Which files something is about: the user's own folder, or the copy of it in which the agent of one
 * chat works. Everything that shows files or runs in a folder has one, and says it on the screen.
 * A chat that works in the folder itself, or has no copy yet, has no "copy".
 */
export const Place = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('own'), repositoryId: id }),
  z.strictObject({ kind: z.literal('copy'), chatId: id, repositoryId: id }),
]);
export type Place = z.infer<typeof Place>;

/**
 * What a plugin may use of others. A built-in category offers its calls under these names, and Puffin
 * checks them at every call. What an outside plugin can never get has no name here: approvals, the Inbox,
 * a limit for spending, a terminal, a push, and anything that is posted.
 */
export const Permission = z.enum(['files:read', 'files:write', 'git:read', 'git:write', 'github:read', 'chats:status', 'chats:read', 'chats:draft', 'network', 'commands', 'agents:tools', 'agents:words', 'agents:ask', 'notify']);
export type Permission = z.infer<typeof Permission>;

/** On one line, and nothing in it that cannot be seen. */
const isPlain = (text: string) => visible(text) === text && text.trim() === text && !/[\n\t]/.test(text);
/** `*` is a part of one name, and `**` any folders. A folder of git is never part of it. */
const isPath = (path: string) =>
  isPlain(path) && !path.includes('\\') && !path.startsWith('~') && path.split('/').every((name) => !['', '.', '..', '.git'].includes(name.toLowerCase()) && (name === '**' || !name.includes('**')));
const listOf = (one: z.ZodType<string>) => z.array(one).min(1).max(20);
/** A right as a plugin asks it: by its name, or with exactly which files, sites or commands. */
export const Right = z.union([
  Permission,
  z.strictObject({ right: z.enum(['files:read', 'files:write']), paths: listOf(z.string().max(200).refine(isPath, 'a path in the project such as docs/*.md')) }),
  z.strictObject({ right: z.literal('network'), hosts: listOf(z.string().refine(isHost, 'the exact name of a public site such as api.example.com')) }),
  z.strictObject({ right: z.literal('commands'), commands: listOf(z.string().min(1).max(200).refine(isPlain, 'a command on one line')) }),
]);
export type Right = z.infer<typeof Right>;
/** They mean nothing without which. Only what comes with Puffin has the first two in full. */
export const NEED_WHICH: Partial<Record<Permission, string>> = { 'files:read': 'paths', 'files:write': 'paths', network: 'hosts', commands: 'commands' };

/** A screen of a plugin from outside: a page in its folder, drawn in a box of its own. `puffin/` there is what Puffin adds. */
const Panel = z.string().max(200).regex(/^[\w-]+(\/[\w-]+)*\.html$/, 'an .html file in its folder');

/** One that Puffin draws and keeps. The plugin only reads what the user chose. */
const field = { id: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/, 'a name such as showAll'), name: z.string().min(1), about: z.string().optional() };
export const PluginField = z.discriminatedUnion('type', [
  z.strictObject({ ...field, type: z.literal('switch'), default: z.boolean() }),
  z.strictObject({ ...field, type: z.literal('text'), default: z.string().max(1000).default('') }),
  z.strictObject({ ...field, type: z.literal('number'), default: z.number(), min: z.number().optional(), max: z.number().optional() }),
  z.strictObject({ ...field, type: z.literal('choice'), default: z.string(), choices: z.array(z.strictObject({ value: z.string().min(1).max(100), name: z.string().min(1) })).min(2).max(20) }),
]);
export type PluginField = z.infer<typeof PluginField>;
export const FieldValue = z.union([z.boolean(), z.number(), z.string()]);
export type FieldValue = z.infer<typeof FieldValue>;

export function fitsField(field: PluginField, value: unknown): boolean {
  if (field.type === 'switch') return typeof value === 'boolean';
  if (field.type === 'number') return typeof value === 'number' && value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity);
  if (field.type === 'choice') return field.choices.some((one) => one.value === value);
  return typeof value === 'string' && value.length <= 1000 && visible(value) === value;
}

/** What counts now. What was chosen for a field that is another one in this version does not. */
export const fieldValues = (fields: PluginField[], chosen: Record<string, unknown>): Record<string, FieldValue> =>
  Object.fromEntries(fields.map((field) => [field.id, Object.hasOwn(chosen, field.id) && fitsField(field, chosen[field.id]) ? (chosen[field.id] as FieldValue) : field.default]));

/** What of the window a plugin can stand in for, when the user chooses it. Never a place where the user agrees to something. */
export const SCREENS = ['start', 'board', 'files', 'search', 'git'] as const;
export type Screen = (typeof SCREENS)[number];

/** They stay in reach, whatever a layout says. */
export const ALWAYS_SHOWN = ['inbox', 'chats', 'plugins', 'settings'];
const Category = z.string().regex(/^[a-z][a-z0-9-]*(\.[\w-]+)?$/, 'the name of a category such as files');
/** Where things are. It counts when the user chooses the look of this plugin, and what they chose themselves comes first. */
export const Layout = z.strictObject({
  /** The categories in this order, and the others after them. */
  rail: z.array(Category).max(30).optional(),
  hidden: z.array(Category.refine((name) => !ALWAYS_SHOWN.includes(name), `a category that can be missed, so not ${ALWAYS_SHOWN.join(', ')}`)).max(30).optional(),
  sidebar: z.enum(['left', 'right']).optional(),
  density: z.enum(['compact', 'standard', 'roomy']).optional(),
});
export type Layout = z.infer<typeof Layout>;

const ToolInput = z.discriminatedUnion('type', [
  z.strictObject({ name: z.string(), about: z.string(), isOptional: z.boolean().default(false), type: z.literal('text') }),
  z.strictObject({ name: z.string(), about: z.string(), isOptional: z.boolean().default(false), type: z.literal('number') }),
  z.strictObject({ name: z.string(), about: z.string(), isOptional: z.boolean().default(false), type: z.literal('switch') }),
  z.strictObject({ name: z.string(), about: z.string(), isOptional: z.boolean().default(false), type: z.literal('choice'), choices: z.array(z.string().min(1).max(100)).min(1).max(30) }),
]);
/** Its code does it: `puffin.on` with this name, which gets `{ input, chatId, places }` and returns the answer. */
export const PluginTool = z.strictObject({
  name: z.string(),
  /** For the user, such as "Look up a flight". */
  title: z.string(),
  /** For the agent: what it does, and when to use it. */
  description: z.string(),
  /** It needs no question. Puffin holds it to that: this code cannot change, send, run or keep anything. */
  onlyReads: z.boolean().default(false),
  /** The one account or key with which it fetches, by its id. Puffin holds it to that: it can ask with GET and HEAD, and nothing else. */
  fetches: z.string().optional(),
  input: z.array(ToolInput).max(10).default([]),
});
export type PluginTool = z.infer<typeof PluginTool>;

/** What agents get of it. All words in here are instructions for them, so the user reads them in full before agreeing. */
export const ForAgents = z.strictObject({
  tools: z.array(PluginTool).max(10).default([]),
  /** Instructions that an agent reads when it needs them, such as how to make a release, or how to divide work over a team. */
  skills: z.array(z.strictObject({ id, name: z.string(), /** When an agent has to read it. */ when: z.string(), file: z.string().max(200).regex(/^[\w-]+(\/[\w-]+)*\.md$/, 'an .md file in its folder'), /** What is in that file. Puffin puts it here. */ text: z.string().default('') })).max(10).default([]),
  /** Beside the prompts of the user, who can change the text before sending it. */
  prompts: z.array(z.strictObject({ id, name: z.string(), text: z.string() })).max(20).default([]),
  /** Specialists that the lead can ask for a look. They only read, and get no rights of the plugin. Each is off until the user saw all its words and turned it on. */
  specialists: z.array(z.strictObject({ id, name: z.string(), /** What it is good at, in one line. */ line: z.string(), model: z.enum(['strong', 'everyday']).default('strong'), file: z.string().max(200).regex(/^[\w-]+(\/[\w-]+)*\.md$/, 'an .md file in its folder'), /** What is in that file. Puffin puts it here. */ text: z.string().default('') })).max(10).default([]),
});
export type ForAgents = z.infer<typeof ForAgents>;

/**
 * A key of a service. The user gives it to Puffin, and the plugin never sees it: it names the key in `fetch`, and Puffin fills
 * in the site and the key. It goes in a `header`, or in a field of the address when the service takes nothing else.
 */
export const ServiceKey = z.strictObject({
  id: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/, 'a name such as weather'),
  host: z.string().refine(isHost, 'the exact name of a public site such as api.example.com'),
  header: z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,59}$/, 'the name of a header such as Authorization').optional(),
  /** What stands before the key in that header, such as "Bearer ", with the space. */
  prefix: z.string().regex(/^([\x21-\x7e]{1,30} ?)?$/, 'one word such as "Bearer "').default(''),
  query: z.string().regex(/^[A-Za-z][\w.-]{0,39}$/, 'the name of a field such as api_key').optional(),
});
export type ServiceKey = z.infer<typeof ServiceKey>;
/** What the user types. A shorter one could stand anywhere in an answer by chance. */
export const PluginKey = z.string().regex(/^[\x21-\x7e]{8,4000}$/, 'A key has 8 characters at least, and no spaces.');
/** What is known of a key that the user gave. Never the key. */
export const GivenKey = z.object({
  /** "locked": the app has not opened it yet, which takes a moment. "lost": the Keychain did not open it. */
  state: z.enum(['there', 'locked', 'lost']),
  savedAt: z.number(),
  /** To the minute. */
  usedAt: z.number().nullable(),
  /** The service did not take it the last time. */
  isRefused: z.boolean(),
});
export type GivenKey = z.infer<typeof GivenKey>;

/** What a plugin says about itself. Only data, so it can be shown and checked before anything of it runs. */
export const Manifest = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  name: z.string().min(1),
  /** One sentence, for Settings. */
  description: z.string(),
  version: z.string(),
  /** Of this interface. A plugin for a newer one does not load. */
  api: z.literal(1),
  /** What it needs of this interface beyond 1.0, such as "1.2". */
  needs: z.string().regex(/^1\.\d{1,3}$/, 'a version such as 1.2').optional(),
  permissions: z.array(Right).default([]),
  /** Keys of services, which only Puffin sees. */
  keys: z.array(ServiceKey).max(5).default([]),
  /** Where the user can sign in, and only Puffin has what comes of it. */
  accounts: z.array(Account).max(3).default([]),
  /** An icon in the rail, with a list in the sidebar. */
  categories: z.array(z.strictObject({ id, name: z.string(), icon: z.string(), /** From the top. Chats are 0. */ order: z.number(), /** From outside: what the sidebar shows. */ panel: Panel.optional() })).default([]),
  tabs: z.array(z.strictObject({ id, name: z.string(), icon: z.string(), /** It is in the `+` of a pane. For what has no category. */ isInPlus: z.boolean().default(false), /** Keys that it needs for itself while it has the focus, such as Control R. The key that starts the pane keys is never among them. */ keys: z.array(z.string()).default([]), /** From outside: what it shows. */ panel: Panel.optional() })).default([]),
  /** What it always offers by name. Its window half can add those that depend on what is in view. */
  commands: z.array(z.strictObject({ id, name: z.string(), icon: z.string(), also: z.string().default(''), /** After the key that starts the pane keys. Puffin's own keys come first. */ paneKey: z.string().length(1).optional(), /** From outside: the tab that it opens, by its id. */ opens: id.optional(), /** Or its code does it: `puffin.on` with the id of this command. */ runs: z.literal(true).optional() })).default([]),
  /** It has a page in Settings. */
  hasSettings: z.boolean().default(false),
  /** On a page in Settings that Puffin draws. For what comes with Puffin, `hasSettings` is a page of its own. */
  settings: z.array(PluginField).max(30).default([]),
  /** Offered in Settings, Appearance. It counts when the user chooses it. */
  theme: Theme.optional(),
  /** The same, with the theme or alone. */
  layout: Layout.optional(),
  /** The user can put this panel in the place of a screen, and go back with one click. */
  replaces: z.array(z.strictObject({ screen: z.enum(SCREENS), panel: Panel })).max(SCREENS.length).default([]),
  /** A button on code blocks of these kinds, such as "mermaid", which opens the tab beside the chat with the text of that block. */
  blocks: z.array(z.strictObject({ kinds: z.array(z.string().regex(/^[a-z0-9][a-z0-9+#._-]{0,29}$/, 'a kind of code such as mermaid')).min(1).max(20), opens: id })).max(20).default([]),
  /** A module in its folder that runs without a screen, sealed off, while something of it is needed. Only on macOS. */
  code: z.string().max(200).regex(/^[\w-]+(\/[\w-]+)*\.m?js$/, 'a .js file in its folder').optional(),
  /** Small places in Puffin that its code fills with `show`, and that Puffin draws. A click opens the tab, when it has one. */
  slots: z.array(z.discriminatedUnion('where', [
    /** A badge on a category of this plugin. */
    z.strictObject({ where: z.literal('category'), id, category: id }),
    /** A line at the reply box, or on the result of a chat. */
    z.strictObject({ where: z.enum(['reply', 'result']), id, opens: id.optional() }),
  ])).max(10).default([]),
  /** Tools need the right `agents:tools`, and the rest `agents:words`. */
  agent: ForAgents.optional(),
});
export type Manifest = z.infer<typeof Manifest>;

/** What a choice of the user for this tool was made for. When it is another one, "never" and "once" go back to "mode". */
export const stampOf = ({ permissions, keys, accounts }: Manifest, tool: PluginTool) => JSON.stringify([tool, permissions, keys, accounts]);

/** Of what an outside plugin can use. The first number is `api`. Within it things are only added. */
export const PLUGIN_API = '1.4';

/**
 * A plugin from outside that asks something of Puffin or of another plugin, with exactly which version, and the project
 * and chat in which the user has it open. The app fills it in, which knows whose panel asks. The plugin has no say in it.
 */
export const From = z.strictObject({ pluginId: id, hash: id, projectId: id.nullable(), chatId: id.nullable() });
export type From = z.infer<typeof From>;

/** The name under which such a plugin asks what Puffin itself offers, as if that were a plugin too. */
export const CORE = 'puffin';

/** What Puffin found in the folder of a plugin. With an "error" it does not load. */
export const Finding = z.object({
  level: z.enum(['error', 'warning']),
  /** A file, and in `plugin.json` the place in it, such as "plugin.json: theme.sizes.lh". */
  where: z.string(),
  message: z.string(),
});
export type Finding = z.infer<typeof Finding>;

/** Where a plugin from outside came from. Its id belongs to this place, so another place cannot replace it. */
export const PluginOrigin = z.object({ kind: z.enum(['folder', 'git']), address: z.string(), /** Null for the one that the place itself calls the main one, and for a folder. */ branch: z.string().nullable() });
export type PluginOrigin = z.infer<typeof PluginOrigin>;

/** What a slot shows now. Text and icon are drawn by Puffin, beside the name of the plugin. */
export const Shown = z.object({
  /** One of `manifest.slots`. */
  slot: id,
  /** Only there. */
  projectId: id,
  /** Null for a badge, and for a line at the reply box of every chat of the project. */
  chatId: id.nullable(),
  text: z.string(),
  icon: z.string().nullable(),
  tone: z.enum(['plain', 'good', 'bad']),
});
export type Shown = z.infer<typeof Shown>;

/** What only a plugin from outside has. */
export const Outside = z.object({
  origin: PluginOrigin,
  /** The version in use: exactly the files that the user agreed to. */
  hash: z.string(),
  /** That Puffin still has, the one in use first. `usePluginVersion` goes to another one, with the data it had then. */
  versions: z.array(z.object({ hash: z.string(), version: z.string(), commit: z.string().nullable(), installedAt: z.number() })),
  /** Why it does not run. It is off then, and cannot be turned on. */
  problem: Problem.nullable(),
  /** Why Puffin turned this version off, because it went wrong again and again. The user can turn it on. */
  stopped: Problem.nullable().default(null),
  /** What the user chose in the fields of `manifest.settings`, by id. The default where there is none. */
  settings: z.record(z.string(), FieldValue).default({}),
  /** Which of `manifest.keys` the user gave, by id. One that is not in here was not given. */
  keys: z.record(z.string(), GivenKey).default({}),
  /** Of each of `manifest.accounts`, by id. */
  accounts: z.record(z.string(), GivenAccount).default({}),
  /** What the user chose for its tools, by name. "mode" for one that is not in here. */
  tools: z.record(z.string(), ToolChoice).default({}),
  /** Whether the user is asked before each question of its panels to an agent. Only means something with the right `agents:ask`. Set it with `setPluginAsksFirst`. */
  asksFirst: z.boolean().default(true),
  /**
   * Whether its panels are also drawn in the browser of another device, where its code then runs. Off as it begins. Set it with `setPluginAfar`.
   * All that Puffin draws itself, such as badges and themes, is there without this.
   */
  isDrawnAfar: z.boolean().default(false),
  /** An update that wants or says something else turned that off, and the user did not choose since. */
  isAfarLapsed: z.boolean().default(false),
  /** What its questions to agents used, since it was installed. Null when it never asked one. */
  asked: z.object({ count: z.number(), usage: Usage }).nullable().default(null),
  /** What its slots show now, in the projects that `showPlugins` named. */
  shown: z.array(Shown).default([]),
  /** The user removed it. `undoRemovePlugin` brings it back with its data, until no days are left. Days on which Puffin ran. */
  removed: z.object({ daysLeft: z.number() }).nullable(),
});
export type Outside = z.infer<typeof Outside>;

/**
 * A panel of a plugin asks an agent something, with the call `ask`. All that are open come in one message, and are in
 * `ClientState.pluginAsks`. There is one at most for each plugin.
 */
export const PluginAsk = z.object({
  /** For `answerPluginAsk` and `stopPluginAsk`. */
  id,
  pluginId: id,
  /** The one of `PanelResult<'open'>`, or of `openFarPanel`. Until the user answered, every other call of this panel is refused. */
  panelId: id,
  pluginName: z.string(),
  /** Exactly what the agent gets of the plugin. Show all of it as plain text: the plugin wrote it, and not the user. */
  text: z.string(),
  agentId: id,
  agentName: z.string(),
  modelId: id,
  modelName: z.string(),
  /** "asks": nothing went to the agent, and the user says yes or no. "works": the agent answers, and the user can stop it. */
  state: z.enum(['asks', 'works']),
  since: z.number(),
});
export type PluginAsk = z.infer<typeof PluginAsk>;

/** What Puffin found when the user let it look at a plugin. Nothing of it is installed, and nothing of it ran. */
export const PluginProposal = z.object({
  id,
  /** Of exactly these files, as in `outside.versions`. */
  hash: z.string().default(''),
  origin: PluginOrigin,
  commit: z.string().nullable(),
  /** Null when it cannot be read; `findings` says why. */
  manifest: Manifest.nullable(),
  findings: z.array(Finding),
  /** The version in use, for an update. `rightsOf` and `addsOf` take both and say what is new. */
  before: Manifest.nullable(),
  /** Exactly what is in use already. There is nothing to do. */
  isSame: z.boolean(),
  mayInstall: z.boolean(),
  /** Show the window with rights. Otherwise it is an update that wants nothing more, and one click will do. */
  needsYes: z.boolean(),
  files: z.number(),
  bytes: z.number(),
});
export type PluginProposal = z.infer<typeof PluginProposal>;

/** Something of a plugin that cannot go on without the user, and that is in no chat. Only plugins that come with Puffin can have it. */
export const PluginWait = z.object({
  /** Stays the same while it is about the same thing. */
  id,
  /** Another one when it changed. */
  version: z.string(),
  since: z.number(),
  projectId: id.nullable(),
  /** What is the matter, in a few words of Puffin, such as "Cannot start". */
  title: z.string(),
  /** What it is about, such as the name of a schedule. */
  about: z.string(),
  /** What went wrong and what to do about it. Null when nothing did, and it is only the user's turn. */
  problem: Problem.nullable(),
  /** For a pull request that waits for the user and has no card in a chat: why, as in the list of all pull requests. Many of one group are one line. Absent for all else. */
  group: z.enum(['went-back', 'changed-after', 'to-merge', 'before', 'changed-often', 'stopped', 'comments', 'changes-asked', 'check-failed', 'asks-review']).optional(),
  /** For "to-merge": why it cannot be merged now, a sentence of Puffin. `title` says then that it cannot. */
  blocked: z.string().optional(),
  /** What it is about, for its title. Those are words of others: only as a quotation, never as the title of the row or on a button. */
  source: Source.optional(),
  /** What to say below that, such as for when it was meant. */
  note: z.string().nullable(),
  /** Its tab, by the id in the manifest and what it is about. Null when it has none. */
  opens: z.object({ tabId: id, about: z.string() }).nullable(),
});
export type PluginWait = z.infer<typeof PluginWait>;

export const Plugin = z.object({
  id,
  manifest: Manifest,
  isOn: z.boolean(),
  /** What stops when it is turned off, in words, such as "a program in a terminal". Say it before. */
  running: z.array(z.string()).default([]),
  /** For the Inbox. */
  waits: z.array(PluginWait).optional(),
  /** Null for what comes with Puffin. */
  outside: Outside.nullable().default(null),
});
export type Plugin = z.infer<typeof Plugin>;

/**
 * Plugin Studio: what the window and the app follow with `watchPlugin` under this name. "preview" with `{ chatId }` gives a
 * StudioPreview. "work" is for the app, which answers with the call "did".
 */
export const STUDIO = 'studio';

/** Whose panels a preview has: for `open` of a panel and for its fonts. Longer than the id of any plugin, so none can have it. */
export const previewId = (chatId: string) => `preview-${chatId}`;
export const isPreview = (pluginId: string) => /^preview-.{33,}$/.test(pluginId);

/** The files of a chat as they can be shown now. Open its panels with this `pluginId` and `hash`, and close those of before once the new one is there. */
export const StudioPreview = z.object({
  pluginId: id,
  /** The last version without an error. Null when there was none yet. */
  hash: z.string().nullable(),
  manifest: Manifest.nullable(),
  /** Of the files as they are now, which can be newer than what is shown. */
  findings: z.array(Finding),
});
export type StudioPreview = z.infer<typeof StudioPreview>;
/** What the engine offers under `STUDIO` to the window, besides what is for the app. */
export interface StudioForWindow {
  calls: Record<string, never>;
  topics: { preview: { permission: null; params: z.ZodType<{ chatId: string }>; value: typeof StudioPreview } };
}

const job = { id, chatId: id, pluginId: id, hash: z.string() };
const number = z.number().int().min(1);
/** What the app does in a panel of a preview for an agent. */
export const StudioJob = z.discriminatedUnion('do', [
  z.object({ ...job, do: z.literal('open'), file: z.string() }),
  z.object({ ...job, do: z.literal('look') }),
  /** In light and dark, side by side. */
  z.object({ ...job, do: z.literal('picture') }),
  /** Pieces of Puffin in this theme, in light and dark. Its fonts are in base64. */
  z.object({ ...job, do: z.literal('theme'), theme: Theme, fonts: z.array(z.object({ name: z.string(), data: z.string() })) }),
  z.object({ ...job, do: z.literal('click'), number }),
  z.object({ ...job, do: z.literal('type'), number, text: z.string() }),
  z.object({ id, chatId: id, do: z.literal('close') }),
]);
export type StudioJob = z.infer<typeof StudioJob>;
export const StudioDid = z.object({ /** What is on it now. */ page: z.string().max(50_000), problem: z.string().max(1000).nullable(), errors: z.array(z.string().max(1000)).max(50), /** A JPEG as a `data:` address. */ picture: z.string().max(600_000).nullable().default(null) });
export type StudioDid = z.infer<typeof StudioDid>;
