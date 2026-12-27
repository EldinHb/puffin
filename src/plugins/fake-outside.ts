import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError } from '../protocol/index.ts';
import { code, page, script } from './app-size/files.ts';
import * as notes from './garden-notes/files.ts';
import { licence, slab } from './moss/files.ts';

// Plays the git addresses of plugins with the fake agent. A folder on this computer is real there too.

const moss = {
  id: 'moss', name: 'Moss', description: 'Green and calm.', version: '1.0', api: 1,
  theme: { seed: '#5f8a3a', sizes: { 'r-l': 10, 'font-display': ['Moss Slab', 'Roboto Slab'] }, fonts: [{ name: 'Moss Slab', file: 'fonts/slab.woff2' }] },
};
/** Of moss. */
const FONT: [string, Buffer][] = [['fonts/slab.woff2', Buffer.from(slab, 'base64')], ['fonts/LICENSE.txt', Buffer.from(licence)]];
const size = {
  id: 'app-size', name: 'App size', description: 'Shows how large your app is, and what grew.', version: '1.0', api: 1,
  permissions: [{ right: 'files:read', paths: ['dist/stats.json'] }],
  tabs: [{ id: 'size', name: 'App size', icon: 'bar_chart', panel: 'size.html' }],
  commands: [{ id: 'show', name: 'Show the app size', icon: 'bar_chart', opens: 'size' }],
};
/** Of app-size. */
const SCREEN: [string, Buffer][] = [['size.html', Buffer.from(page)], ['size.js', Buffer.from(script)], ['main.js', Buffer.from(code)]];
/** Of garden-notes. */
const WORDS: [string, Buffer][] = [['main.js', Buffer.from(notes.code)], ['skills/planting.md', Buffer.from(notes.planting)]];
/** By address, one after another. An update wants nothing more, the one after it does, and then there is no newer one. */
const PLACES: Record<string, object[]> = {
  'https://example.com/moss': [moss, { ...moss, version: '1.1', theme: { ...moss.theme, seed: '#4c7a2a' } }],
  'https://example.com/app-size': [
    size,
    { ...size, version: '1.1', description: 'Shows how large your app is, and what grew since last week.' },
    { ...size, version: '2.0', code: 'main.js', slots: [{ id: 'total', where: 'reply', opens: 'size' }], commands: [...size.commands, { id: 'toggle', name: 'Show or hide the total size', icon: 'bar_chart', runs: true }], permissions: [{ right: 'files:read', paths: ['dist/stats.json', 'dist/**'] }, { right: 'network', hosts: ['api.example.com'] }, { right: 'commands', commands: ['npm run size'] }, 'notify'], settings: [{ id: 'unit', name: 'Show sizes in', type: 'choice', default: 'kB', choices: [{ value: 'kB', name: 'Kilobytes' }, { value: 'MB', name: 'Megabytes' }] }, { id: 'small', name: 'Show small files too', about: 'Those under 1 kB.', type: 'switch', default: false }] },
  ],
  'https://example.com/garden-notes': [notes.about],
  'https://example.com/broken': [{ ...moss, id: 'broken', name: 'Puffin Updates', theme: { seed: 'green', sizes: { lh: 9 } } }],
};

/** `slow` takes a while, and `private` wants a sign-in. */
export const fakeFetch = (pace = 15) => async ({ address, commit }: { address: string; commit: string | null }) => {
  await sleep(pace * (address.endsWith('/slow') ? 200 : 10));
  if (address.endsWith('/private')) throw new ProblemError('no-access', 'There is no plugin at this address, or it is private and git is not signed in there.', 'Try `git ls-remote` with this address in a terminal. When that works, look again. Puffin uses the same sign-in and never sees it.');
  const all = PLACES[address.replace(/\/slow$/, '/moss').replace(/\.git$/, '')];
  if (!all) throw new ProblemError('command-failed', 'Puffin could not get this. The remote could not be reached.', 'Look whether you are online, and whether the address is right.');
  const next = Math.min(commit === null ? 0 : Number(commit[0]), all.length - 1);
  return { commit: String(next + 1).repeat(40), files: new Map([['plugin.json', Buffer.from(JSON.stringify(all[next], null, 2))], ...(all === PLACES['https://example.com/moss'] ? FONT : all === PLACES['https://example.com/app-size'] ? SCREEN : all === PLACES['https://example.com/garden-notes'] ? WORDS : [])]), fault: null };
};

/** Plays every site that gives tokens. The code "refused" does not get one. */
export const fakeTokens = (_address: string, form: Record<string, string>) =>
  Promise.resolve(form.code === 'refused' ? { status: 400, body: '{"error":"invalid_grant","error_description":"AADSTS54005: a played refusal"}' } : { status: 200, body: JSON.stringify({ token_type: 'Bearer', access_token: 'played-access-token', refresh_token: 'played-refresh-token', expires_in: 3600, scope: form.scope }) });
