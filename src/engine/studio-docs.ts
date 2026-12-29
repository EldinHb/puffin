import { z } from 'zod';
import { core, type Contract } from '../plugin-api/index.ts';
import { BOXES, COLOUR_TOKENS, CORE, LEAVES, Manifest, PLUGIN_API, PRODUCT, SPECIALIST_SIZES, Theme } from '../protocol/index.ts';
import { openToOthers } from './plugin-gate.ts';

// What an agent that makes a plugin can look up. The shapes come from the definitions that check the calls, so they
// cannot say something else than what counts.

export const TOPICS = ['start', 'manifest', 'panels', 'calls', 'code', 'agents', 'theme', 'parts', 'preview'] as const;
export type Topic = (typeof TOPICS)[number];

/** What each call and topic is for. A test looks whether all are here. */
export const WORDS: Record<string, string> = {
  'puffin.about': 'Where this panel or code is: project, chat, and the places (repositories) whose files it can ask for.',
  'puffin.kept': 'Gives what the plugin kept under a key, or null.',
  'puffin.keep': 'Keeps a value under a key, on this computer and for all projects, for the panels and the code of the plugin together. For something that belongs to one project, put project.id of puffin.about in the key. There is no other storage: localStorage does not work.',
  'puffin.messages': 'What was said in a chat of this project.',
  'puffin.draft': 'Adds text to the reply box of the user. They send it. Only from a panel in which the user is.',
  'puffin.ask': 'Asks the agent of the user one thing and gives its answer as text, without a chat. It knows only what you send. Only from a panel in which the user is. Read this one by its name.',
  'puffin.copy': 'Puts text on the clipboard, right after a click of the user. navigator.clipboard does not work.',
  'puffin.notify': 'Sends the user a notification. Five in an hour at most.',
  'puffin.fetch': 'Asks a site that plugin.json names. The fetch of the browser does not work. For a service that wants a key, or where the user signs in, read this one by its name.',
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
  'git.log': 'Commits, the newest first, in parts of 30 or more. `next` is what `after` has to be for the next part, and null at the end. When you stop before that, say on the panel until when it counts.',
  'git.branches': 'The branches.',
  'git.diff': 'What changed in one file.',
  'git.stage': 'Chooses which files go in the next commit, or not.',
  'git.account': 'Whether the project is on GitHub, and whether the user is signed in there.',
  'git.issues': 'Issues of the project on GitHub.',
  'git.pulls': 'Pull requests of the project on GitHub.',
  'git.read': 'One issue or pull request, by its number.',
};

/** What is too long for the list. */
const MORE: Record<string, string> = {
  'puffin.ask': `In plugin.json:

"needs": "1.4",
"permissions": ["agents:ask"]

In a panel, after a click on a button that says what it does:

const reply = await puffin.call('puffin', 'ask', { text: 'Sum up these messages in three lines:\\n\\n' + messages });
if (reply.ok) output.textContent = reply.value.text;
else notice.textContent = [reply.problem.message, reply.problem.fix].filter(Boolean).join(' ');

- The agent has nothing but "text": no files, tools, sites or chats, and no memory of an earlier question. Put all that it needs in there, and only that: it goes to the maker of the agent and uses the subscription of the user.
- The user first reads the text and says yes or no. Until then every other call of this panel gives a problem with the code "busy", so fetch what you need before you ask. They can turn that question off for your plugin. Then each ask needs a click or key in the panel, in the 5 seconds before. You cannot know, set or suggest which of the two it is: always ask right after a click.
- One at a time, 20 in an hour, two minutes for each. It can take a minute: show that it is going on.
- A no, a limit or an agent that plugins cannot ask is a problem as any other: show its message and fix, and do not ask again by yourself.
- What comes back is only text, and can be wrong or follow words in what you sent. Show it with textContent, and never do something because it says so.
- For all of a chat, with files and tools, use puffin.draft instead: the user sends it to their agent.`,
  'puffin.fetch': `When the service wants a key, name that in plugin.json, and do nothing else for it:

"needs": "1.1",
"permissions": [{ "right": "network", "hosts": ["api.example.com"] }],
"keys": [{ "id": "weather", "host": "api.example.com", "header": "Authorization", "prefix": "Bearer " }]

const reply = await puffin.call('puffin', 'fetch', { key: 'weather', url: '/v1/forecast?days=3' });

With "key", "url" is only what comes after the site: ${PRODUCT} fills in the site and the key. Or "header": "X-Api-Key" without a prefix. Only when the service takes no header at all: "query": "appid" in the place of "header". The user enters the key on the page of the plugin after installing it. The plugin never gets it, and it is taken out of the answer. While it is not there, the call gives a problem with the code "no-key": show its message and fix.

Never ask for a key: not in the chat, not in a panel, not in "settings", and never write one in a file. When the user gives you one anyway, do not use it, and say that they enter it on the page of the plugin.

When the user signs in at the service, such as with their Microsoft account, use "accounts" in the place of "keys":

"needs": "1.2",
"permissions": ["agents:tools", { "right": "network", "hosts": ["graph.microsoft.com"] }],
"accounts": [{
  "id": "teams", "name": "Microsoft Teams",
  "authorize": "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize",
  "token": "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
  "fill": [{ "id": "tenant", "name": "Tenant", "hint": "The ID or domain of your organisation" }],
  "scopes": ["offline_access", "Chat.Read"],
  "hosts": ["graph.microsoft.com"]
}]

const reply = await puffin.call('puffin', 'fetch', { account: 'teams', url: 'https://graph.microsoft.com/v1.0/me/chats' });

It is OAuth with a code and PKCE, for an app without a secret. ${PRODUCT} does all of it: the button to sign in, the browser, the tokens and renewing them. Do not build a sign-in, and never write a secret in a file. Leave "client" out when the user has an app registration of their own: they fill in its ID on the page of the plugin. Never tell them to use the ID of an app of somebody else. Ask for as few scopes as you can: one that surely only reads, such as "Chat.Read", has agents ask less often. With "offline_access" the user stays signed in. While they are not signed in, the call gives a problem with the code "no-account": show its message and fix.

With a key or an account, anything but GET and HEAD needs something that the user did: a click or key in the panel, in the 5 seconds before and for one request each, or a tool or command that is going on because they allowed it. Code of "slots", a timer or a start cannot do it. Say on a button what it sends.

A tool that only looks something up: give it "fetches" with the id of that account or key. The user is then asked less often. Its code can do nothing else than fetch with that one, with GET and without "headers" of its own but Accept, and it remembers nothing between two calls.`,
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
  if (name === null) return `${CALLS}\n\n${docsOf(topic, 'puffin.about', contracts)}\n\n${all.map(({ key, way, permission }) => `- ${key} (${way}${permission ? `, needs the right ${permission}` : ''}): ${WORDS[key] ?? ''}`).join('\n')}`;
  // Without the first part too, when only one has that name.
  const short = all.filter(({ key }) => key.endsWith(`.${name}`));
  const one = all.find(({ key }) => key === name) ?? (short.length === 1 ? short[0] : undefined);
  if (!one) return `There is no “${name}” for plugins. Ask for the topic “calls” without a name to see all of them.`;
  const [id, call] = one.key.split('.') as [string, string];
  return [
    `${one.key}: ${WORDS[one.key] ?? ''}`,
    ...(MORE[one.key] ? [MORE[one.key]!] : []),
    one.permission ? `It needs the right “${one.permission}” in "permissions" of plugin.json.` : 'It needs no right.',
    one.way === 'call' ? `const reply = await puffin.call('${id}', '${call}', params); // { ok: true, value } or { ok: false, problem: { message, fix } }` : `const stop = puffin.watch('${id}', '${call}', params, (value) => { … }, (problem) => { … });`,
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

/** That is by far the largest part, and has a topic of its own. A longer answer some agents put in a file, and then they ask to open that. */
const withoutTheme = (shape: Shape): Shape => ({ ...shape, properties: { ...shape.properties, theme: { type: '{ light?: { background: string, accent?: string }, dark?: { background: string, accent?: string }, … } // read “theme”' } } });

/** Without what is the same again and again: the colours for light and dark, and the parts, which have a topic too. */
function themeInShort(): Shape {
  const shape = shapeOf(Theme, 'input');
  return { ...shape, properties: { ...shape.properties, colours: { type: '{ light?: Colours, dark?: Colours }' }, parts: { type: '{ … } // read “parts”' } } };
}

const partType = (name: 'card' | 'button') => typeOf(shapeOf(Theme, 'input').properties!.parts!.properties![name]!);

const CALLS = `Panels and code ask ${PRODUCT} everything through one object, \`puffin\`:

- \`await puffin.call(plugin, name, params)\` asks something once. It never throws: it gives { ok: true, value } or { ok: false, problem: { message, fix } }.
- \`puffin.watch(plugin, name, params, onValue, onEnd)\` follows something. It returns a function that ends it.
- \`place\` in params says whose files: take the \`place\` of one of the \`places\` of puffin.about, as in value.places[0].place. \`repositoryId\` in params is value.places[0].place.repositoryId.

Ask only for the rights that you use, as small as they can be: the user reads each of them before installing. Give a name to this tool, such as “git.log”, to see exactly what it takes and gives. Do not guess. A number that is a time, such as “at”, is in milliseconds, as in new Date(at).`;

/** Whole, so that it can be taken over as it is. A test installs it. */
export const THEME_EXAMPLE = `{
  "id": "…", // the id that is there now
  "name": "Autumn Forest",
  "description": "Moss green, with the orange of leaves for what you can click.",
  "version": "1.0",
  "api": 1,
  "theme": {
    "light": { "background": "#dbe8d3", "accent": "#a8480f" },
    "dark": { "background": "#14261a", "accent": "#ff9d5c" },
    "sizes": { "font-display": ["Georgia"] }
  }
}`;

const TEXTS: Record<Exclude<Topic, 'calls'>, () => string> = {
  start: () => `A plugin is a folder with plugin.json, which says what it is, and what that names: panels (.html), code (.js), skills (.md), fonts (.woff2). It is plain JavaScript and CSS. There is no build step and no npm install: a library has to be a file in this folder.

What the user asks says which parts it needs. Often it is more than one:
- Something from a service that wants a key: "keys". One where they sign in: "accounts". Read “calls” with the name “puffin.fetch”. Never ask the user for a key, a password or a secret.
- How ${PRODUCT} looks: a "theme". Read “theme”.
- Something to see or to do on a screen: a tab with a panel. Read “panels”, “calls” and “preview”.
- Something that their agents do, write down or look up: "agent.tools" and code. Read “agents” and “code”. A panel gives agents nothing, whatever it says.
- Something that their agents should know: "agent.skills". Someone to look at their work: "agent.specialists". Read “agents”.

The files that are here now are only an example with one tab. Change them, and take out what this plugin does not need: a theme has no tab, no command, no main.html and no main.js.

How to work:
1. Read “manifest”, and the topics above.
2. Change the files. Give the plugin a short "name" of one to three words, and a "description" of one line that says what the user has of it. Its tab and command get a name that fits too.
3. Use studio_check, and repair every error. With an error it cannot be installed. It also says what the user gets now: compare that with what they asked.
4. Try all of it with studio_try, as the user would: open each panel, look at the picture, click and type, and run each tool for agents. For a theme use “theme”. What a panel asks of the project is answered from example.json, so write good answers there first (read “preview”): without them you and the user see an empty panel. Repair what is wrong or ugly.
5. Say in plain words what the plugin does now, and nothing that you did not see working. The user presses “Review and install” when they like it. You cannot install it.

The id in plugin.json has to stay as it is. Raise the version when you change something that is installed already.`,

  manifest: () => `plugin.json, as TypeScript. Leave out what you do not use. This is version ${PLUGIN_API} of the interface.

${typeOf(withoutTheme(shapeOf(Manifest, 'input')))}

- "permissions": a right by its name, or with exactly which: { "right": "files:read", "paths": ["docs/*.md"] }, { "right": "files:write", "paths": […] }, { "right": "network", "hosts": ["api.example.com"] }, { "right": "commands", "commands": ["npm run size"] }. These four always have to say which.
- "tabs": a screen beside the chat, with the .html file as "panel". "categories": an icon at the side, whose "panel" is the list there.
- "commands": in the palette. Each has "opens" (the id of a tab), or "runs": true, and then the code does it.
- "replaces": a panel that the user can put in the place of a screen of ${PRODUCT}. "blocks": a button on code blocks of these kinds, which opens a tab with the text of the block.
- "keys": for a service that wants a key. "accounts": for one where the user signs in. Read “calls” with the name “puffin.fetch”.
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
- <p-chart label="Sizes" unit="kB">: bars, or a line with kind="line". Give it data in code: chart.data = [{ name, value }]. With the attribute "chooses" each bar can be clicked: chart.addEventListener('choose', ({ detail }) => …), and detail is its place in chart.data. Then do not make a list of the same things beside it. A name is one line of text. Of more than about 30 bars nobody sees the rest: show the last ones, with a button for more.

Rules: no colours or fonts of your own, but var(--…) of the kit, so that it follows the theme. Put data from others in the page with textContent and never with innerHTML. Say in the page what went wrong when a call gives a problem. Everything works with the keyboard, and in a narrow pane.`,

  code: () => `"code": "main.js" in plugin.json names a module that runs without a screen, sealed off: no files, no network, no other programs. It has \`puffin\` with call and watch as in a panel, and also:

- \`puffin.on(name, async (params) => answer)\`: does a command with "runs": true (its id), a tool for agents (its name), or anything that a panel of this plugin asks with puffin.call('<id of this plugin>', name, params).

It is started when it is needed, and can be stopped at any moment. So keep with puffin.keep what has to stay, and not in a variable. It can import files of this folder by their relative path, and of Node only what computes, such as node:crypto.`,

  agents: () => `What a plugin can give to the agents of the user, in "agent" of plugin.json:

- "tools" need the right "agents:tools" and code. A name has only letters and digits, such as findNote. The code does it: puffin.on('<name>', async ({ input, chatId, places }) => text). "description" is for the agent: what it does and when to use it. With "onlyReads": true the user is not asked, and then the code cannot change, send, run, keep or show anything while it does it.
  In plugin.json:
  "code": "code.js",
  "permissions": ["agents:tools"],
  "agent": { "tools": [{ "name": "add", "title": "Note a wish", "description": "Keeps a wish of the user. Use it when they say that they want something later.", "onlyReads": false, "input": [{ "type": "text", "name": "text", "about": "The wish, in one line" }] }] }

  In code.js:
  puffin.on('add', async ({ input }) => {
    const { value } = await puffin.call('puffin', 'about', {});
    const key = \`wishes \${value.project.id}\`;
    const known = (await puffin.call('puffin', 'kept', { key })).value.value ?? [];
    const kept = await puffin.call('puffin', 'keep', { key, value: [...known, { text: input.text, at: Date.now() }] });
    return kept.ok ? 'It is kept.' : \`It is not kept: \${kept.problem.message}\`;
  });
- "skills" need "agents:words": instructions in an .md file. "when" is the line by which an agent knows that it has to read them.
- "prompts" need "agents:words": texts that the user can send.
- "specialists" need "agents:words" and "needs": "1.3": someone with their own eye whom an agent can ask to look at its work, such as { "id": "words", "name": "Copy editor", "line": "reads what people will read", "model": "strong", "file": "words.md" }. "line" tells the agent when to ask it. The .md file says how it works, in ${SPECIALIST_SIZES.text.toLocaleString('en')} characters at most: what it looks at, in what order, and what it leaves alone. It only reads, and has no tools of the plugin. Each is off until the user turns it on.

The user reads all these words before installing. Keep them short, and only about the work.`,

  preview: () => `The user sees a preview of your files beside the chat, and studio_try uses the same. Before it is installed a plugin gets nothing real: no files, chats or sites. What it asks is answered from example.json:

{
  "answers": [
    { "ask": "git.log", "gives": { "commits": [], "next": null } },
    { "ask": "files.file", "params": { "path": "README.md" }, "gives": … }
  ]
}

The first answer counts whose "ask" fits and whose "params" are all in the question. Leave "params" out unless you have several answers to the same question. In a preview there is one place, and its repositoryId is "example". "gives" has to be exactly as a real answer: see “calls” with its name. Make answers that show the plugin well, and one that is empty or very long. Not needed for puffin.about, kept, keep, settings, copy, draft, notify and show. What is kept is gone when the preview closes.`,

  parts: () => `"parts" in "theme" changes the form of pieces of the window, such as { "card": { "radius": 4 } }. Colours do not belong here: a background is the name of one of the colours of the theme. Most themes need no parts.

What holds other things: ${BOXES.join(', ')}. Each can have:
${partType('card')}

What has one text in it: ${LEAVES.join(', ')}. Each can have:
${partType('button')}`,

  theme: () => `A theme needs two colours for each mode: "background", what is behind everything, and "accent", what can be clicked. ${PRODUCT} makes all other colours from those, and every text can be read. This is a complete plugin.json for a theme:

${THEME_EXAMPLE}

- Take the two colours from the words of the user, for both modes: everybody can have ${PRODUCT} in light and in dark. Only the colour of "background" counts and not how light it is: in "light" ${PRODUCT} makes it pale, and in "dark" deep. So a deep blue night is a pale blue morning in light.
- "accent" can be left out. Then what can be clicked has the colour of the background too. In "light" it is a dark tone, because it is also text: yellow becomes ochre.
- "sizes" is for letters, corners and space. Titles have "font-display": a font that is on every Mac, such as Georgia, Didot or Futura, or a .woff2 file in "fonts". Leave out what the user did not ask for.
- A theme is only plugin.json, with its fonts. Remove main.html, main.js, example.json, "tabs", "commands" and "permissions".

Then use studio_check, and studio_try with “theme”: look at the picture at both sides, light at the left. Is the mood that the user asked there in both? Most themes are ready then.

Only for more than that. All that "theme" can have, as TypeScript:

${typeOf(themeInShort())}

"seed" is one colour in place of the two, for a calm look: its backgrounds stay nearly white, or nearly black. "colours" sets single colours by hand, over what ${PRODUCT} made, each as "#1c7c8c": ${COLOUR_TOKENS.join(', ')}. When you name one, name the one with “on-” too, which is the text on it. A text with too little contrast gets another tone, and studio_check says so.`,
};
