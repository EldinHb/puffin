import type { z } from 'zod';
import { accountFaults, askedBy, goesWith, MICROSOFT, signInHost, fitsField, KB, Manifest, MB, NEED_WHICH, PLUGIN_API, plainOf, PRODUCT, SPECIALIST_SIZES, fileSize, surfacesLeft, surfacesOfOther, unreadable, visible, type Finding } from '../protocol/index.ts';
import { toolName } from './plugin-agents.ts';
import { hashOf, isPlain, readFolder, shown, type PluginFiles } from '../system/plugin-files.ts';

const MOST_MANIFEST = 256 * KB;
const MOST_FONT = 2 * MB;
/** In one place, so that one plugin does not push the others away. */
const MOST_LINES = 2;
/** In characters, of all that agents read of one plugin. A person has to read it too. */
const MOST_WORDS = 60_000;
/** Some agents take no longer name of a tool than 64, with what they put before it. */
const MOST_TOOL_NAME = 50;
const OWN_FONTS = ['Google Sans Flex', 'Google Sans Code', 'Roboto Slab'];

export interface PluginFolder {
  /** Null when it cannot be read. With an "error" in `findings` it does not load. */
  manifest: Manifest | null;
  findings: Finding[];
  /** By path, with what is in them. */
  files: Map<string, Buffer>;
  /** Of all paths and all that is in them. Another byte is another plugin. Empty when not all of it was read. */
  hash: string;
}

/**
 * Reads the folder of a plugin and says what is wrong with it. Nothing of it runs. `reserved` are the
 * plugins that come with Puffin. What it returns is what it checked, so copy that and not the folder.
 */
export const readPlugin = async (folder: string, reserved: { id: string; name: string }[]) => checkPlugin(await readFolder(folder), reserved);

export function checkPlugin({ files, fault }: PluginFiles, reserved: { id: string; name: string }[]): PluginFolder {
  const findings: Finding[] = fault ? [fault] : [];
  const say = (level: Finding['level'], where: string, message: string) => void findings.push({ level, where, message });
  const hash = fault ? '' : hashOf(files);
  // Of a part nobody knows whether this file is only missing there.
  if (fault && !files.has('plugin.json')) return { manifest: null, findings, files, hash };
  const manifest = manifestOf(files.get('plugin.json'), (where, message) => say('error', where, message));
  if (manifest) {
    checkName(manifest, reserved, (where, message) => say('error', where, message));
    checkTheme(manifest, files, say);
    checkAdds(manifest, files, say);
    checkAgent(manifest, files, say);
    checkKeys(manifest, say);
    checkNeeds(manifest, say);
    checkAccounts(manifest, say);
    checkRights(manifest, (where, message) => say('error', where, message));
  }
  return { manifest, findings, files, hash };
}

export const mayLoad = ({ manifest, findings, hash }: Pick<PluginFolder, 'manifest' | 'findings' | 'hash'>) => manifest !== null && hash !== '' && !findings.some(({ level }) => level === 'error');

type Fault = (where: string, message: string) => void;

function manifestOf(text: Buffer | undefined, fault: Fault): Manifest | null {
  if (!text) {
    fault('plugin.json', 'This file is missing. It says what the plugin is.');
    return null;
  }
  if (text.length > MOST_MANIFEST) {
    fault('plugin.json', `This can be ${fileSize(MOST_MANIFEST)} at most.`);
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(text));
  } catch (error) {
    fault('plugin.json', `There is a mistake in how this file is written, so it cannot be read: ${visible((error as Error).message).slice(0, 200)}`);
    return null;
  }
  // First, because all else can be unknown in a newer one.
  const { api, needs } = (typeof data === 'object' && data !== null ? data : {}) as { api?: unknown; needs?: unknown };
  const [major, minor] = PLUGIN_API.split('.').map(Number) as [number, number];
  if ((typeof api === 'number' && api > major) || (typeof needs === 'string' && new RegExp(`^${major}\\.\\d+$`).test(needs) && Number(needs.split('.')[1]) > minor)) {
    fault('plugin.json', `This plugin is for a newer ${PRODUCT}. Update ${PRODUCT} first.`);
    return null;
  }
  const checked = Manifest.safeParse(data);
  if (checked.success) return checked.data;
  for (const issue of checked.error.issues.slice(0, 20)) for (const [where, message] of inWords(issue)) fault(`plugin.json${where && `: ${where}`}`, message);
  return null;
}

/** In a form that says where to look and what to do. */
function inWords(issue: z.core.$ZodIssue): [string, string][] {
  const where = visible(issue.path.join('.')).slice(0, 200);
  if (issue.code === 'unrecognized_keys') return issue.keys.slice(0, 5).map((key) => [where, `Puffin does not know “${visible(key).slice(0, 60)}” here.`]);
  if (issue.code === 'invalid_type' && issue.input === undefined && issue.message.endsWith('received undefined')) return [[where, 'This is missing.']];
  if (issue.code === 'invalid_value') return [[where, `This has to be ${issue.values.length > 1 ? 'one of ' : ''}${issue.values.slice(0, 40).join(', ')}.`]];
  if (issue.code === 'too_small' || issue.code === 'too_big') {
    const what = issue.origin === 'string' ? ' characters' : issue.origin === 'array' ? ' of them' : '';
    return [[where, issue.code === 'too_small' ? `This has to be ${String(issue.minimum)}${what} or more.` : `This can be ${String(issue.maximum)}${what} at most.`]];
  }
  if (issue.code === 'invalid_union') {
    // Of a right with exactly which, say what is wrong in it and not that it could have been another one.
    const meant = issue.errors.find((all) => all.length > 0 && all.every((one) => one.path.length > 0 && one.path[0] !== 'right'));
    if (meant) return meant.flatMap((one) => inWords({ ...one, path: [...issue.path, ...one.path] }));
    return [[where, 'Puffin does not know this right. docs/plugins.md has the list.']];
  }
  if (issue.code === 'invalid_format' || issue.code === 'custom') return [[where, `This has to be ${issue.message.startsWith('Invalid') ? 'written in another way' : issue.message}.`]];
  return [[where, issue.message]];
}

/** Letters of other alphabets that look like ours. */
const LOOK: Record<string, string> = Object.fromEntries([...'аaеeоoрpсcуyхxіiјjѕsԁdһhոnυuνvαaοoρpιiκkτtΑaΒbΕeΖzΗhΙiΚkΜmΝnΟoΡpΤtΥyΧxАaВbЕeКkМmНhОoРpСcТtХxІiЈjЅsғfԛqԝwɡgɩiıiӏl'].reduce<[string, string][]>((all, sign, index, signs) => (index % 2 ? all : [...all, [sign, signs[index + 1]!]]), []));

/** What it looks like at a glance: without accents, spaces and signs, and `0` as `o`, `1` and `i` as `l`. */
const glance = (name: string) => [...name.normalize('NFKD')].map((sign) => LOOK[sign] ?? sign).join('').toLowerCase().replace(/[^\p{L}\d]/gu, '').replaceAll('0', 'o').replace(/[1i|]/g, 'l');

function checkName({ id, name, version }: Manifest, reserved: { id: string; name: string }[], fault: Fault) {
  const looksLike = [{ id: PRODUCT.toLowerCase(), name: PRODUCT }, ...reserved];
  if (id.length > 40) fault('plugin.json: id', 'This can be 40 characters at most.');
  if (looksLike.some((one) => glance(one.id) === glance(id)) || glance(id).includes(glance(PRODUCT))) fault('plugin.json: id', `“${id}” is, or looks like, something of ${PRODUCT} itself. Choose another.`);
  if (!isPlain(name) || name.trim() !== name || name.length > 40) fault('plugin.json: name', 'This has to be one line of 40 characters at most, without characters that cannot be seen.');
  else if (looksLike.some((one) => glance(one.name) === glance(name)) || glance(name).includes(glance(PRODUCT))) fault('plugin.json: name', `“${name}” is, or looks like, the name of something of ${PRODUCT} itself. Choose another.`);
  else if (/\p{sc=Latin}[\p{sc=Cyrillic}\p{sc=Greek}\p{sc=Cherokee}\p{sc=Armenian}]|[\p{sc=Cyrillic}\p{sc=Greek}\p{sc=Cherokee}\p{sc=Armenian}]\p{sc=Latin}/u.test(name)) fault('plugin.json: name', 'A word in this mixes letters of two alphabets, so it can look like another word.');
  if (!/^\d{1,5}(\.\d{1,5}){0,2}$/.test(version)) fault('plugin.json: version', 'This has to be a version such as 1.0 or 2.1.3.');
}

/** What is drawn of it in the window: names that can be read, and screens that are there. */
function checkAdds({ description, categories, tabs, commands, settings, hasSettings, replaces, blocks, code, slots }: Manifest, files: Map<string, Buffer>, say: (level: Finding['level'], where: string, message: string) => void) {
  const fault = (where: string, message: string) => say('error', `plugin.json: ${where}`, message);
  const name = (where: string, text: string, most = 60) => {
    if (!isPlain(text) || text.trim() !== text || text.length > most) fault(where, `This has to be one line of ${most} characters at most, without characters that cannot be seen.`);
  };
  const panel = (where: string, file: string | undefined) => {
    if (file === undefined) fault(where, 'Say which page it shows, such as "panel": "main.html".');
    else if (!files.has(file)) fault(where, `There is no file ${file}.`);
  };
  const opens = (where: string, tab: string) => {
    if (!tabs.some(({ id }) => id === tab)) fault(where, `There is no tab “${shown(tab)}” in this plugin.`);
  };
  name('description', description, 300);
  for (const [kind, all, most] of [['categories', categories, 3], ['tabs', tabs, 10], ['commands', commands, 30], ['settings', settings, 30]] as const) {
    if (all.length > most) fault(kind, `This can be ${most} of them at most.`);
    for (const [index, one] of all.entries()) {
      name(`${kind}.${index}.name`, one.name);
      if (!/^[a-zA-Z][\w-]{0,39}$/.test(one.id)) fault(`${kind}.${index}.id`, 'This has to be a name of letters, digits and - only, 40 at most.');
      if (all.findIndex(({ id }) => id === one.id) !== index) fault(`${kind}.${index}.id`, `There are two with the name “${shown(one.id)}”.`);
    }
  }
  for (const [index, one] of categories.entries()) panel(`categories.${index}`, one.panel);
  for (const [index, one] of tabs.entries()) panel(`tabs.${index}`, one.panel);
  for (const [index, one] of replaces.entries()) {
    panel(`replaces.${index}`, one.panel);
    if (replaces.findIndex(({ screen }) => screen === one.screen) !== index) fault(`replaces.${index}`, 'There are two for this screen.');
  }
  const needsCode = (where: string) => {
    if (code === undefined) fault(where, 'Only code can do this. Name it: "code": "main.js".');
  };
  if (code !== undefined && !files.has(code)) fault('code', `There is no file ${code}.`);
  for (const [index, one] of slots.entries()) {
    needsCode(`slots.${index}`);
    if (!/^[a-zA-Z][\w-]{0,39}$/.test(one.id)) fault(`slots.${index}.id`, 'This has to be a name of letters, digits and - only, 40 at most.');
    if (slots.findIndex(({ id }) => id === one.id) !== index) fault(`slots.${index}.id`, `There are two with the name “${shown(one.id)}”.`);
    if (one.where === 'category') {
      if (!categories.some(({ id }) => id === one.category)) fault(`slots.${index}.category`, `There is no category “${shown(one.category)}” in this plugin.`);
      if (slots.findIndex((other) => other.where === 'category' && other.category === one.category) !== index) fault(`slots.${index}`, 'There are two for this category.');
    } else {
      if (one.opens !== undefined) opens(`slots.${index}.opens`, one.opens);
      if (slots.slice(0, index).filter(({ where }) => where === one.where).length >= MOST_LINES) fault(`slots.${index}`, `A plugin can have ${MOST_LINES} lines there at most.`);
    }
  }
  for (const [index, one] of blocks.entries()) opens(`blocks.${index}.opens`, one.opens);
  for (const [index, one] of commands.entries()) {
    if (one.opens !== undefined) opens(`commands.${index}.opens`, one.opens);
    else if (one.runs) needsCode(`commands.${index}.runs`);
    else say('warning', `plugin.json: commands.${index}`, 'This command does nothing. Say which tab it opens: "opens": "main". Or let its code do it: "runs": true.');
  }
  if (hasSettings) say('warning', 'plugin.json: hasSettings', 'This is only for what comes with Puffin. Name what the user can choose in “settings”.');
  for (const [index, field] of settings.entries()) {
    if (field.about !== undefined) name(`settings.${index}.about`, field.about, 200);
    if (field.type === 'choice') for (const [at, choice] of field.choices.entries()) name(`settings.${index}.choices.${at}.name`, choice.name);
    if (!fitsField(field, field.default)) fault(`settings.${index}.default`, 'This is no value that the user could choose here.');
  }
  for (const path of files.keys()) if (path.toLowerCase().startsWith('puffin/')) return say('error', shown(path), `The folder “puffin” is for what ${PRODUCT} adds. Choose another name.`);
}

/** What agents get of it. Also fills in what is in the files with instructions, so that everyone who has the manifest has all words. */
function checkAgent({ agent, code, commands, permissions, needs, id }: Manifest, files: Map<string, Buffer>, say: (level: Finding['level'], where: string, message: string) => void) {
  const { tools, skills, prompts, specialists } = agent ?? { tools: [], skills: [], prompts: [], specialists: [] };
  const fault = (where: string, message: string) => say('error', `plugin.json: agent.${where}`, message);
  const line = (where: string, text: string, most: number) => {
    if (!isPlain(text) || text.trim() !== text || text.length > most) fault(where, `This has to be one line of ${most} characters at most, without characters that cannot be seen.`);
  };
  const words = (where: string, text: string, most: number) => {
    if (!text.trim() || text.length > most || visible(text) !== text) fault(where, `This has to be a text of ${most.toLocaleString('en')} characters at most, without characters that cannot be seen.`);
  };
  if (tools.length && !permissions.includes('agents:tools')) fault('tools', 'Tools for agents need the right “agents:tools” in permissions.');
  if ((skills.length || prompts.length || specialists.length) && !permissions.includes('agents:words')) fault(skills.length ? 'skills' : prompts.length ? 'prompts' : 'specialists', 'Words for agents need the right “agents:words” in permissions.');
  if (tools.length && code === undefined) fault('tools', 'Only code can do this. Name it: "code": "main.js".');
  for (const [index, one] of tools.entries()) {
    const where = `tools.${index}`;
    if (!/^[a-z][a-zA-Z0-9]*$/.test(one.name)) fault(`${where}.name`, 'This has to be a name such as findNote, of letters and digits only.');
    else if (toolName(id, one.name).length > MOST_TOOL_NAME) fault(`${where}.name`, `This name is too long. In this plugin it can be ${MOST_TOOL_NAME - toolName(id, '').length} characters at most.`);
    if (tools.findIndex(({ name }) => name === one.name) !== index || commands.some((other) => other.runs && other.id === one.name)) fault(`${where}.name`, `Its code would have two things with the name “${shown(one.name)}”.`);
    line(`${where}.title`, one.title, 60);
    words(`${where}.description`, one.description, 1000);
    for (const [at, field] of one.input.entries()) {
      if (!/^[a-z][a-zA-Z0-9_]{0,39}$/.test(field.name)) fault(`${where}.input.${at}.name`, 'This has to be a name of letters, digits and _ only, 40 at most.');
      if (one.input.findIndex(({ name }) => name === field.name) !== at) fault(`${where}.input.${at}.name`, `There are two with the name “${shown(field.name)}”.`);
      line(`${where}.input.${at}.about`, field.about, 300);
      if (field.type === 'choice') for (const [index, choice] of field.choices.entries()) line(`${where}.input.${at}.choices.${index}`, choice, 100);
    }
  }
  for (const [kind, all] of [['skills', skills], ['prompts', prompts], ['specialists', specialists]] as const) {
    for (const [index, one] of all.entries()) {
      line(`${kind}.${index}.name`, one.name, kind === 'specialists' ? SPECIALIST_SIZES.name : 60);
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(one.id)) fault(`${kind}.${index}.id`, 'This has to be a name of small letters, digits and - only, 40 at most.');
      if (all.findIndex((other) => other.id === one.id) !== index) fault(`${kind}.${index}.id`, `There are two with the name “${shown(one.id)}”.`);
    }
  }
  const fill = (where: string, one: { file: string; text: string }, most: number) => {
    if (one.text) fault(`${where}.text`, `Write this in ${one.file}. ${PRODUCT} reads it there.`);
    const file = files.get(one.file);
    one.text = file?.toString().replaceAll('\r\n', '\n') ?? '';
    if (!file) fault(`${where}.file`, `There is no file ${one.file}.`);
    else words(`${where}.file`, one.text, most);
  };
  for (const [index, one] of skills.entries()) {
    line(`skills.${index}.when`, one.when, 300);
    fill(`skills.${index}`, one, 20_000);
  }
  for (const [index, one] of specialists.entries()) {
    line(`specialists.${index}.line`, one.line, SPECIALIST_SIZES.line);
    fill(`specialists.${index}`, one, SPECIALIST_SIZES.text);
  }
  if (specialists.length && !/^1\.([3-9]|\d\d)/.test(needs ?? '')) say('warning', 'plugin.json: needs', `Say "needs": "1.3", because specialists came with that. An older ${PRODUCT} then says so.`);
  for (const [index, one] of prompts.entries()) words(`prompts.${index}.text`, one.text, 20_000);
  if ([...tools.map((one) => one.description), ...skills.map((one) => one.text), ...prompts.map((one) => one.text), ...specialists.map((one) => one.text)].join('').length > MOST_WORDS) fault('skills', `All words for agents together can be ${MOST_WORDS.toLocaleString('en')} characters at most. A person has to read them too.`);
}

function checkRights({ permissions }: Manifest, fault: Fault) {
  for (const [index, right] of permissions.entries()) {
    if (typeof right !== 'string') continue;
    const which = NEED_WHICH[right];
    if (which) fault(`plugin.json: permissions.${index}`, `“${right}” has to say which: { "right": "${right}", "${which}": [ … ] }.`);
  }
}

/** Those that say where a request goes and how, or that Puffin fills in itself. */
const NOT_FOR_KEYS = /^(host|connection|keep-alive|content-.*|transfer-encoding|te|trailer|upgrade|expect|cookie2?|set-cookie|origin|referer|user-agent|accept.*|via|forwarded|range|if-.*|date|sec-.*|proxy-.*|x-(forwarded|real|original|http-method|rewrite|host).*)$/;
/** A field for a key that the plugin itself would read. */
const ASKS_KEY = /\b(api[\s_-]?key|access[\s_-]?key|token|secret|password|passphrase|credentials?)\b/i;

/** The rights that came later. The older ones have no number. */
function checkNeeds({ permissions, needs }: Manifest, say: (level: Finding['level'], where: string, message: string) => void) {
  if (askedBy(permissions).has('agents:ask') && !/^1\.([4-9]|\d\d)/.test(needs ?? '')) say('warning', 'plugin.json: needs', `Say "needs": "1.4", because asking an agent came with that. An older ${PRODUCT} then says so.`);
}

function checkKeys({ keys, permissions, settings, needs }: Manifest, say: (level: Finding['level'], where: string, message: string) => void) {
  const fault = (where: string, message: string) => say('error', `plugin.json: keys.${where}`, message);
  const sites = askedBy(permissions).get('network') ?? new Set();
  for (const [index, { id, host, header, prefix, query }] of keys.entries()) {
    if (keys.findIndex((one) => one.id === id) !== index) fault(`${index}.id`, `There are two with the name “${shown(id)}”.`);
    if (!sites.has(host)) fault(`${index}.host`, `Ask for this site too: { "right": "network", "hosts": ["${host}"] } in permissions.`);
    if ((header === undefined) === (query === undefined)) {
      fault(String(index), 'Say how it goes along: "header", such as "Authorization", or "query" when the service takes nothing else.');
      continue;
    }
    if (header !== undefined && NOT_FOR_KEYS.test(header.toLowerCase())) fault(`${index}.header`, `No key can go in the header “${header}”.`);
    if (query !== undefined && prefix) fault(`${index}.prefix`, 'Only a header can have something before the key.');
    if (query !== undefined) say('warning', `plugin.json: keys.${index}.query`, 'Services often write addresses in their logs. Use "header" when this one takes a key there.');
  }
  if (keys.length && needs === undefined) say('warning', 'plugin.json: needs', `Say "needs": "1.1", because keys came with that. An older ${PRODUCT} then says so.`);
  for (const [index, { type, name, about }] of settings.entries()) if (type === 'text' && ASKS_KEY.test(`${name} ${about ?? ''}`)) say('warning', `plugin.json: settings.${index}`, 'When this is for a key or password: name it in “keys”. The plugin reads all settings, and what it reads can end up anywhere.');
}

function checkAccounts({ accounts, keys, permissions, agent, needs }: Manifest, say: (level: Finding['level'], where: string, message: string) => void) {
  const fault = (where: string, message: string) => say('error', `plugin.json: ${where}`, message);
  const sites = askedBy(permissions).get('network') ?? new Set();
  for (const [index, account] of accounts.entries()) {
    const at = `accounts.${index}`;
    const { id, name, hosts, fill, scopes } = account;
    if (accounts.findIndex((one) => one.id === id) !== index || keys.some((one) => one.id === id)) fault(`${at}.id`, `There are two accounts or keys with the name “${shown(id)}”.`);
    for (const [where, text] of [['name', name], ...fill.flatMap((one, part) => [[`fill.${part}.name`, one.name], [`fill.${part}.hint`, one.hint]])] as [string, string][]) if (!isPlain(text) || text.trim() !== text) fault(`${at}.${where}`, 'This has to be one line, without characters that cannot be seen.');
    for (const [where, message] of accountFaults(account)) fault(`${at}.${where}`, message);
    for (const [part, host] of hosts.entries()) {
      if (!sites.has(host)) fault(`${at}.hosts.${part}`, `Ask for this site too: { "right": "network", "hosts": ["${host}"] } in permissions.`);
      if (!goesWith(account, host)) say('warning', `plugin.json: ${at}.hosts.${part}`, `${PRODUCT} does not know that ${host} belongs to ${signInHost(account)}. The user sees that too, marked, before installing.`);
    }
    if (signInHost(account) === MICROSOFT && !scopes.includes('offline_access')) say('warning', `plugin.json: ${at}.scopes`, 'Without “offline_access” the user has to sign in again about every hour.');
  }
  if (accounts.length && !/^1\.([2-9]|\d\d)/.test(needs ?? '')) say('warning', 'plugin.json: needs', `Say "needs": "1.2", because accounts came with that. An older ${PRODUCT} then says so.`);
  for (const [index, { fetches, onlyReads }] of (agent?.tools ?? []).entries()) {
    if (fetches === undefined) continue;
    if (![...accounts, ...keys].some(({ id }) => id === fetches)) fault(`agent.tools.${index}.fetches`, `There is no account or key “${shown(fetches)}” in this plugin.`);
    if (onlyReads) fault(`agent.tools.${index}`, 'Say “fetches” or “onlyReads”. A tool that only reads has no network at all.');
  }
}

function checkTheme({ theme }: Manifest, files: Map<string, Buffer>, say: (level: Finding['level'], where: string, message: string) => void) {
  if (!theme) return;
  for (const [index, { name, file }] of (theme.fonts ?? []).entries()) {
    const where = `plugin.json: theme.fonts.${index}`;
    const font = files.get(file);
    if (!font) say('error', where, `There is no file ${file}.`);
    else if (font.subarray(0, 4).toString('latin1') !== 'wOF2') say('error', where, `${file} is no font in the form .woff2.`);
    else if (font.length > MOST_FONT) say('error', where, `A font can be ${fileSize(MOST_FONT)} at most.`);
    if (OWN_FONTS.some((own) => own.toLowerCase() === name.toLowerCase())) say('error', where, `“${name}” is a font of ${PRODUCT}. Give this one another name.`);
    if (!(['font', 'font-display', 'font-code'] as const).some((token) => theme.sizes[token]?.includes(name))) say('warning', where, `No size uses “${name}”. Name it in theme.sizes.font, font-display or font-code.`);
  }
  for (const mode of ['light', 'dark'] as const) {
    const own = theme.colours?.[mode] ?? {};
    const wrong = surfacesOfOther(own, mode === 'dark');
    if (wrong.length) say('warning', `plugin.json: theme.colours.${mode}`, `The backgrounds in ${mode} are not ${mode} enough (${wrong.join(', ')}). ${PRODUCT} makes them ${mode}er, and then nothing looks as it was meant. ${mode === 'light' ? 'A dark look belongs in "dark". Give "light" pale backgrounds in the same spirit, with dark text.' : 'Give "dark" deep backgrounds, with pale text.'}`);
    const left = plainOf(theme, mode === 'dark') ? [] : surfacesLeft(own);
    if (left.length) say('warning', `plugin.json: theme.colours.${mode}`, `Set "background" in theme.${mode}, because the backgrounds that you did not name are nearly grey: ${left.join(', ')}.`);
    // Of each text only where it is worst.
    const worst = new Map<string, ReturnType<typeof unreadable>[number]>();
    for (const one of unreadable(own)) if (one.contrast < (worst.get(one.text)?.contrast ?? Infinity)) worst.set(one.text, one);
    for (const { text, on, contrast, least } of [...worst.values()].slice(0, 10)) say('warning', `plugin.json: theme.colours.${mode}.${text}`, `This has a contrast of ${contrast} to 1 on ${on}, and needs ${least}. ${PRODUCT} will use another tone.`);
  }
}
