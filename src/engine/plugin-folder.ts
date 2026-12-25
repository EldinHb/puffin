import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';
import { Manifest, PLUGIN_API, PRODUCT, unreadable, visible, type Finding } from '../protocol/index.ts';

const MOST_FILES = 2000;
const MOST_BYTES = 20 * 1024 * 1024;
const MOST_DEEP = 20;
const MOST_MANIFEST = 256 * 1024;
const MOST_FONT = 2 * 1024 * 1024;
/** Of git and of the Finder. They are no part of a plugin. */
const LEFT_OUT = new Set(['.git', '.DS_Store']);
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
export async function readPlugin(folder: string, reserved: { id: string; name: string }[]): Promise<PluginFolder> {
  const findings: Finding[] = [];
  const say = (level: Finding['level'], where: string, message: string) => void findings.push({ level, where, message });
  const files = new Map<string, Buffer>();
  const isWhole = await readAll(folder, files, (where, message) => say('error', where, message));
  const hash = isWhole ? hashOf(files) : '';
  const manifest = manifestOf(files.get('plugin.json'), (where, message) => say('error', where, message));
  if (manifest) {
    checkName(manifest, reserved, (where, message) => say('error', where, message));
    checkTheme(manifest, files, say);
  }
  return { manifest, findings, files, hash };
}

export const mayLoad = ({ manifest, findings, hash }: Pick<PluginFolder, 'manifest' | 'findings' | 'hash'>) => manifest !== null && hash !== '' && !findings.some(({ level }) => level === 'error');

type Fault = (where: string, message: string) => void;

/** False when it stopped. */
async function readAll(top: string, files: Map<string, Buffer>, fault: Fault): Promise<boolean> {
  let bytes = 0;
  let isWhole = true;
  /** A Mac sees "A" and "a" as one file, and an accent in two ways. */
  const names = new Set<string>();
  const stop = (where: string, message: string) => {
    fault(where, message);
    return (isWhole = false);
  };
  const read = async (path: string): Promise<boolean> => {
    if (path.split('/').length > MOST_DEEP) return stop(shown(path), `Folders can be ${MOST_DEEP} deep at most.`);
    for (const name of (await readdir(join(top, path))).sort()) {
      if (LEFT_OUT.has(name)) continue;
      const at = path ? `${path}/${name}` : name;
      if (!isPlain(name) || name.includes('\\')) return stop(shown(at), 'This name has characters in it that cannot be seen or that cause trouble.');
      const key = at.normalize('NFC').toLowerCase();
      if (names.has(key)) return stop(shown(at), 'Another file has the same name, but for its capitals or accents.');
      names.add(key);
      const about = await lstat(join(top, at));
      if (about.isDirectory()) {
        if (!(await read(at))) return false;
        continue;
      }
      if (!about.isFile()) return stop(shown(at), about.isSymbolicLink() ? 'This is a link. A plugin can only have files of its own.' : 'This is no ordinary file.');
      if (files.size >= MOST_FILES) return stop(shown(at), `A plugin can have ${MOST_FILES} files at most.`);
      // Not a link that took its place just now, and not more than is allowed when it grows.
      const file = await open(join(top, at), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const now = await file.stat();
        if (!now.isFile()) return stop(shown(at), 'This is no ordinary file.');
        if (bytes + now.size > MOST_BYTES) return stop(shown(at), `A plugin can be ${MOST_BYTES / 1024 / 1024} MB at most.`);
        const text = Buffer.alloc(now.size);
        let length = 0;
        while (length < now.size) {
          const { bytesRead } = await file.read(text, length, now.size - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        bytes += length;
        files.set(at, text.subarray(0, length));
      } finally {
        await file.close();
      }
    }
    return true;
  };
  try {
    await read('');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return stop('', code === 'ENOENT' || code === 'ENOTDIR' ? 'There is no such folder.' : `Puffin could not read all of this folder (${code ?? 'unknown'}).`);
  }
  return isWhole;
}

/** On one line, and nothing in it that cannot be seen. */
const isPlain = (name: string) => visible(name) === name && !/[\n\t]/.test(name);

const shown = (path: string) => visible(path).slice(0, 200);

export function hashOf(files: Map<string, Buffer>): string {
  const all = createHash('sha256');
  for (const path of [...files.keys()].sort()) all.update(JSON.stringify([path, createHash('sha256').update(files.get(path)!).digest('hex')]));
  return all.digest('hex');
}

function manifestOf(text: Buffer | undefined, fault: Fault): Manifest | null {
  if (!text) {
    fault('plugin.json', 'This file is missing. It says what the plugin is.');
    return null;
  }
  if (text.length > MOST_MANIFEST) {
    fault('plugin.json', `This can be ${MOST_MANIFEST / 1024} kB at most.`);
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(text));
  } catch (error) {
    fault('plugin.json', `This is not JSON: ${visible((error as Error).message).slice(0, 200)}`);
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

function checkTheme({ theme }: Manifest, files: Map<string, Buffer>, say: (level: Finding['level'], where: string, message: string) => void) {
  if (!theme) return;
  for (const [index, { name, file }] of (theme.fonts ?? []).entries()) {
    const where = `plugin.json: theme.fonts.${index}`;
    const font = files.get(file);
    if (!font) say('error', where, `There is no file ${file}.`);
    else if (font.subarray(0, 4).toString('latin1') !== 'wOF2') say('error', where, `${file} is no font in the form .woff2.`);
    else if (font.length > MOST_FONT) say('error', where, `A font can be ${MOST_FONT / 1024 / 1024} MB at most.`);
    if (OWN_FONTS.some((own) => own.toLowerCase() === name.toLowerCase())) say('error', where, `“${name}” is a font of ${PRODUCT}. Give this one another name.`);
    if (!(['font', 'font-display', 'font-code'] as const).some((token) => theme.sizes[token]?.includes(name))) say('warning', where, `No size uses “${name}”. Name it in theme.sizes.font, font-display or font-code.`);
  }
  for (const mode of ['light', 'dark'] as const) {
    const all = unreadable(theme.colours?.[mode] ?? {});
    for (const { text, on, contrast, least } of all.slice(0, 10)) say('warning', `plugin.json: theme.colours.${mode}.${text}`, `This has a contrast of ${contrast} to 1 on ${on}, and needs ${least}. ${PRODUCT} will use another tone.`);
    if (all.length > 10) say('warning', `plugin.json: theme.colours.${mode}`, `${all.length - 10} more texts have too little contrast.`);
  }
}
