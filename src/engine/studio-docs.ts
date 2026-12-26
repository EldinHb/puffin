import { z } from 'zod';
import { core, type Contract } from '../plugin-api/index.ts';
import { CORE, Manifest, PLUGIN_API, PRODUCT, Theme } from '../protocol/index.ts';
import { openToOthers } from './plugin-gate.ts';

// What an agent that makes a plugin can look up. The shapes come from the definitions that check the calls, so they
// cannot say something else than what counts.

export const TOPICS = ['start', 'manifest', 'panels', 'calls', 'code', 'agents', 'theme', 'preview'] as const;
export type Topic = (typeof TOPICS)[number];

/** What each call and topic is for. A test looks whether all are here. */
export const WORDS: Record<string, string> = {
  'puffin.about': 'Where this panel or code is: project, chat, and the places (repositories) whose files it can ask for.',
  'puffin.kept': 'Gives what the plugin kept under a key, or null.',
  'puffin.keep': 'Keeps a value under a key, on this computer and for all projects. There is no other storage: localStorage does not work.',
  'puffin.messages': 'What was said in a chat of this project.',
  'puffin.draft': 'Adds text to the reply box of the user. They send it. Only from a panel in which the user is.',
  'puffin.copy': 'Puts text on the clipboard, right after a click of the user. navigator.clipboard does not work.',
  'puffin.notify': 'Sends the user a notification. Five in an hour at most.',
  'puffin.fetch': 'Asks a site that plugin.json names. The fetch of the browser does not work.',
  'puffin.run': 'Runs a command that plugin.json names, in the copy of a chat whose agent is not at work.',
  'puffin.show': 'Fills one of the slots of plugin.json. Only from code.',
  'puffin.settings': 'What the user chose in the settings that plugin.json names. Again at every change.',
  'puffin.chats': 'The chats of this project and their state. Again at every change.',
  'files.find': 'Finds files by a part of their name.',
  'files.file': 'What is in one file. Again at every change of it.',
  'files.folder': 'What is in one folder. Again at every change of it.',
  'files.write': 'Writes a file. `version` is the one that you read, or null for a new file.',
  'files.makeFolder': 'Makes a folder.',
  'files.move': 'Moves or renames a file.',
  'files.remove': 'Removes a file. The user can bring it back.',
  'search.results': 'Searches in the text of files. The results come in parts.',
  'git.state': 'The branch, and which files changed. Again at every change.',
  'git.log': 'Commits, the newest first, in parts.',
  'git.branches': 'The branches.',
  'git.diff': 'What changed in one file.',
  'git.stage': 'Chooses which files go in the next commit, or not.',
  'git.account': 'Whether the project is on GitHub, and whether the user is signed in there.',
  'git.issues': 'Issues of the project on GitHub.',
  'git.pulls': 'Pull requests of the project on GitHub.',
  'git.read': 'One issue or pull request, by its number.',
};

interface Offered {
  key: string;
  way: 'call' | 'watch';
  permission: string | null;
  params: z.ZodType;
  gives: z.ZodType;
}

/** Everything that a plugin from outside can use. */
export function offered(contracts: Record<string, Contract>): Offered[] {
  const open = new Set(openToOthers());
  return Object.entries({ [CORE]: core, ...contracts }).flatMap(([id, { calls, topics }]) => [
    ...Object.entries(calls).map(([name, { permission, params, result }]): Offered => ({ key: `${id}.${name}`, way: 'call', permission, params, gives: result })),
    ...Object.entries(topics).map(([name, { permission, params, value }]): Offered => ({ key: `${id}.${name}`, way: 'watch', permission, params, gives: value })),
  ]).filter(({ key }) => key.startsWith(`${CORE}.`) || open.has(key));
}

/** `name` is one of the calls, such as "git.log", for exactly what it takes and gives. */
export function docsOf(topic: Topic, name: string | null, contracts: Record<string, Contract>): string {
  if (topic !== 'calls') return TEXTS[topic]();
  const all = offered(contracts);
  if (name === null) return `${CALLS}\n\n${all.map(({ key, way, permission }) => `- ${key} (${way}${permission ? `, needs the right ${permission}` : ''}): ${WORDS[key] ?? ''}`).join('\n')}`;
  const one = all.find(({ key }) => key === name);
  if (!one) return `There is no “${name}” for plugins. Ask for the topic “calls” without a name to see all of them.`;
  const [id, short] = name.split('.') as [string, string];
  return [
    `${name}: ${WORDS[name] ?? ''}`,
    one.permission ? `It needs the right “${one.permission}” in "permissions" of plugin.json.` : 'It needs no right.',
    one.way === 'call' ? `const reply = await puffin.call('${id}', '${short}', params); // { ok: true, value } or { ok: false, problem: { message, fix } }` : `const stop = puffin.watch('${id}', '${short}', params, (value) => { … }, (problem) => { … });`,
    `params: ${typeOf(shapeOf(one.params, 'input'))}`,
    `value: ${typeOf(shapeOf(one.gives, 'output'))}`,
  ].join('\n\n');
}

interface Shape {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: Shape[];
  oneOf?: Shape[];
  allOf?: Shape[];
  items?: Shape;
  properties?: Record<string, Shape>;
  required?: string[];
  additionalProperties?: Shape | boolean;
  default?: unknown;
}

const shapeOf = (type: z.ZodType, io: 'input' | 'output') => z.toJSONSchema(type, { io, unrepresentable: 'any' }) as Shape;

/** As TypeScript, which is shorter than a JSON schema and which every agent reads. */
export function typeOf(shape: Shape, room = ''): string {
  if (shape.const !== undefined) return JSON.stringify(shape.const);
  if (shape.enum) return shape.enum.map((one) => JSON.stringify(one)).join(' | ');
  const some = shape.anyOf ?? shape.oneOf;
  if (some) return [...new Set(some.map((one) => typeOf(one, room)))].join(' | ');
  if (shape.allOf) return shape.allOf.map((one) => typeOf(one, room)).join(' & ');
  if (Array.isArray(shape.type)) return shape.type.map((type) => typeOf({ ...shape, type }, room)).join(' | ');
  if (shape.type === 'array') {
    const inner = typeOf(shape.items ?? {}, room);
    return / [|&] /.test(inner) ? `(${inner})[]` : `${inner}[]`;
  }
  if (shape.type === 'object') {
    const all = Object.entries(shape.properties ?? {});
    if (!all.length) return typeof shape.additionalProperties === 'object' && Object.keys(shape.additionalProperties).length ? `Record<string, ${typeOf(shape.additionalProperties, room)}>` : '{}';
    const next = `${room}  `;
    return `{\n${all.map(([name, one]) => `${next}${/^[A-Za-z_]\w*$/.test(name) ? name : JSON.stringify(name)}${shape.required?.includes(name) ? '' : '?'}: ${typeOf(one, next)}${one.default === undefined ? '' : ` // when left out: ${JSON.stringify(one.default)}`}`).join('\n')}\n${room}}`;
  }
  if (shape.type === 'integer') return 'number';
  return shape.type ?? 'unknown';
}

const CALLS = `Panels and code ask ${PRODUCT} everything through one object, \`puffin\`:

- \`await puffin.call(plugin, name, params)\` asks something once. It never throws: it gives { ok: true, value } or { ok: false, problem: { message, fix } }.
- \`puffin.watch(plugin, name, params, onValue, onEnd)\` follows something. It returns a function that ends it.
- \`place\` in params says whose files: take one from the \`places\` of puffin.about.

Ask only for the rights that you use, as small as they can be: the user reads each of them before installing. Give a name to this tool, such as “git.log”, to see exactly what it takes and gives. Do not guess.`;

const TEXTS: Record<Exclude<Topic, 'calls'>, () => string> = {
  start: () => `A plugin is a folder with plugin.json, which says what it is, and what that names: panels (.html), code (.js), skills (.md), fonts (.woff2). It is plain JavaScript and CSS. There is no build step and no npm install: a library has to be a file in this folder.

How to work:
1. Look up what you need with studio_docs: manifest, panels, calls, code, agents, theme, preview.
2. Change the files.
3. Use studio_check, and repair every error. With an error it cannot be installed. Then use it yourself with studio_try, and look at its “picture” in light and dark.
4. Say what the plugin does now. The user presses “Review and install” when they like it. You cannot install it.

The id in plugin.json has to stay as it is. Raise the version when you change something that is installed already.`,

  manifest: () => `plugin.json, as TypeScript. Leave out what you do not use. This is version ${PLUGIN_API} of the interface.

${typeOf(shapeOf(Manifest, 'input'))}

- "permissions": a right by its name, or with exactly which: { "right": "files:read", "paths": ["docs/*.md"] }, { "right": "files:write", "paths": […] }, { "right": "network", "hosts": ["api.example.com"] }, { "right": "commands", "commands": ["npm run size"] }. These four always have to say which.
- "tabs": a screen beside the chat, with the .html file as "panel". "categories": an icon at the side, whose "panel" is the list there.
- "commands": in the palette. Each has "opens" (the id of a tab), or "runs": true, and then the code does it.
- "replaces": a panel that the user can put in the place of a screen of ${PRODUCT}. "blocks": a button on code blocks of these kinds, which opens a tab with the text of the block.
- "settings": fields that ${PRODUCT} draws. Follow puffin.settings to know what was chosen.
- "slots": small places that the code fills with puffin.show.
- "icon" is a name of Material Symbols, such as "bar_chart".
- An empty "text" of a skill: ${PRODUCT} fills it in from its file.`,

  panels: () => `A panel is an .html file in a box of its own. It reaches nothing but its own folder and \`puffin\`: no other site, no fetch, no localStorage, no clipboard, no pop-ups, no frames.

Begin it like this:

<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>…</title>
<link rel="stylesheet" href="puffin/kit.css">
<script type="module" src="puffin/kit.js"></script>
<script type="module" src="main.js"></script>

puffin/ is not a folder that you make: ${PRODUCT} puts it there. With the kit ordinary HTML looks like ${PRODUCT}, in every theme, light and dark: h1 to h3, p, small, button (class "main" for the one most important, "quiet" for the least), label, input, select, textarea, progress, table, code and pre. And it has these elements:

- <p-row>: things beside each other. <p-card>: a card.
- <p-list> with buttons or links in it; aria-current="true" marks the chosen one.
- <p-tabs value="a"> with <button value="a">; it says "change", and has "value".
- <p-badge>, <p-notice>: with kind="good" or kind="bad" (a notice only "bad"). <p-empty>: for when there is nothing yet, with a line and a button.
- <p-icon name="add">: a Material Symbol.
- <p-chart label="Sizes" unit="kB">: bars, or a line with kind="line". Give it data in code: chart.data = [{ name, value }].

Rules: no colours or fonts of your own, but var(--…) of the kit, so that it follows the theme. Put data from others in the page with textContent and never with innerHTML. Say in the page what went wrong when a call gives a problem. Everything works with the keyboard, and in a narrow pane.`,

  code: () => `"code": "main.js" in plugin.json names a module that runs without a screen, sealed off: no files, no network, no other programs. It has \`puffin\` with call and watch as in a panel, and also:

- \`puffin.on(name, async (params) => answer)\`: does a command with "runs": true (its id), a tool for agents (its name), or anything that a panel of this plugin asks with puffin.call('<id of this plugin>', name, params).

It is started when it is needed, and can be stopped at any moment. So keep with puffin.keep what has to stay, and not in a variable. It can import files of this folder by their relative path, and of Node only what computes, such as node:crypto.`,

  agents: () => `What a plugin can give to the agents of the user, in "agent" of plugin.json:

- "tools" need the right "agents:tools" and code. The code does it: puffin.on('<name>', async ({ input, chatId, places }) => text). "description" is for the agent: what it does and when to use it. With "onlyReads": true the user is not asked, and then the code cannot change, send, run, keep or show anything while it does it.
- "skills" need "agents:words": instructions in an .md file. "when" is the line by which an agent knows that it has to read them.
- "prompts" need "agents:words": texts that the user can send.

The user reads all these words before installing. Keep them short, and only about the work.`,

  preview: () => `The user sees a preview of your files beside the chat, and studio_try uses the same. Before it is installed a plugin gets nothing real: no files, chats or sites. What it asks is answered from example.json:

{
  "answers": [
    { "ask": "git.log", "gives": { "commits": [], "next": null } },
    { "ask": "files.file", "params": { "path": "README.md" }, "gives": … }
  ]
}

The first answer counts whose "ask" fits and whose "params" are all in the question. "gives" has to be exactly as a real answer: see “calls” with its name. Make answers that show the plugin well, and one that is empty or very long. Not needed for puffin.about, kept, keep, settings, copy, draft, notify and show. What is kept is gone when the preview closes.`,

  theme: () => `"theme" in plugin.json, as TypeScript:

${typeOf(shapeOf(Theme, 'input'))}

A theme begins with "seed", one colour from which all others are made, for light and dark. That is often enough. Name other tokens only when the seed does not give what the user wants. A text with too little contrast gets another tone from ${PRODUCT}, and studio_check says so.`,
};
