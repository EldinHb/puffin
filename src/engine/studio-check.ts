import { posix } from 'node:path';
import type { Contract } from '../plugin-api/index.ts';
import { askedBy, CORE, type Finding, type Manifest } from '../protocol/index.ts';
import { shown } from '../system/plugin-files.ts';
import { EXAMPLE } from './previews.ts';
import { offered } from './studio-docs.ts';

// What can be seen in the code of a plugin without running it. It can be wrong, because code can hide what it does, so
// these are only warnings. What a plugin may do is decided at each call and not here.

const CALLED = /\bpuffin\s*\.\s*(call|watch)\s*\(\s*(['"`])([\w-]+)\2\s*,\s*(['"`])([\w-]+)\4/g;
const IMPORTED = /\b(?:from|import)\s*\(?\s*(['"])([^'"\n]+)\1/g;
const ELSEWHERE = /\b(?:src|href)\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)|\bfetch\s*\(\s*['"`](https?:\/\/[^'"`\s]+)/g;
const RUNS = /\.(m?js|html)$/;

/** What a preview knows without example.json. */
const ANSWERED = ['about', 'kept', 'keep', 'settings', 'copy', 'draft', 'notify', 'show'].map((name) => `${CORE}.${name}`);

/** For what it has an answer. What is wrong with it is said elsewhere. */
function answersOf(files: Map<string, Buffer>): unknown[] {
  try {
    return (JSON.parse(files.get(EXAMPLE)?.toString() ?? '{}') as { answers: { ask: unknown }[] }).answers.map(({ ask }) => ask);
  } catch {
    return [];
  }
}

export function lookAtCode(manifest: Manifest, files: Map<string, Buffer>, contracts: Record<string, Contract>): Finding[] {
  const findings = new Map<string, Finding>();
  const warn = (where: string, message: string) => void findings.set(`${where} ${message}`, { level: 'warning', where, message });
  const all = new Map(offered(contracts).map((one) => [one.key, one]));
  const has = askedBy(manifest.permissions);
  const used = new Set<string>();
  const asked = new Set<string>();
  for (const [path, bytes] of files) {
    if (!RUNS.test(path)) continue;
    const text = bytes.toString();
    const where = shown(path);
    for (const [, way, , id, , name] of text.matchAll(CALLED)) {
      if (id === manifest.id) continue;
      const key = `${id}.${name}`;
      const one = all.get(key);
      if (!one) warn(where, `There is no “${key}” for plugins. ${id === CORE || !all.has(`${CORE}.${name}`) ? 'studio_docs has the list, under “calls”.' : `Do you mean “${CORE}.${name}”?`}`);
      else if (one.way !== way) warn(where, `“${key}” goes with puffin.${one.way} and not with puffin.${way}.`);
      if (key === `${CORE}.ask` && path === manifest.code) warn(where, `“${key}” only works in a panel, while the user is in it. Code without a screen and tools are refused.`);
      if (one?.way === way && !ANSWERED.includes(key)) asked.add(key);
      if (!one?.permission) continue;
      used.add(one.permission);
      if (!has.has(one.permission as never)) warn(where, `“${key}” needs the right “${one.permission}”, which is not in "permissions" of plugin.json.`);
    }
    for (const [, , name] of text.matchAll(IMPORTED)) {
      if (!/^\.{0,2}\//.test(name!)) {
        if (path !== manifest.code) warn(where, `“${shown(name!)}” cannot be loaded. A library has to be a file in this folder, imported by its path, such as ./lib/chart.js.`);
        continue;
      }
      const at = posix.normalize(name!.startsWith('/') ? name!.slice(1) : posix.join(posix.dirname(path), name!));
      if (!at.startsWith('puffin/') && !files.has(at)) warn(where, `It imports ${shown(name!)}, and there is no such file.`);
    }
    for (const [, loaded, fetched] of text.matchAll(ELSEWHERE)) {
      // A link that the user reads is no fault, but nothing opens it either.
      warn(where, fetched ? `The fetch of the browser reaches nothing. Use puffin.call('${CORE}', 'fetch', { url }) and name the site in plugin.json.` : `Nothing can be loaded or opened from ${shown(loaded!)}. What a panel needs has to be in this folder.`);
    }
  }
  const answers = answersOf(files);
  const missing = [...asked].filter((key) => !answers.includes(key));
  if (missing.length) warn(EXAMPLE, `It has no made-up answer for ${missing.join(', ')}, so nobody can see in the preview whether that works and how it looks.`);
  for (const right of has.keys()) if (!['agents:tools', 'agents:words'].includes(right) && !used.has(right)) warn('plugin.json: permissions', `No code here seems to use “${right}”. Leave it out when you do not need it: the user reads each right before installing.`);
  return [...findings.values()];
}
