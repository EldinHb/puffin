import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { KEY_PLACES } from './agents/claude-tools.ts';
import { isInside, realPath } from './paths.ts';

// What a chat that Puffin runs by itself cannot read. It works on texts of others, and what it reads
// could end in a commit or an answer that nobody saw before.

/** Of the Library, only what is personal. Programs need the rest, such as their caches. */
const PERSONAL = new Set([
  'Accounts', 'Application Scripts', 'Application Support', 'Biome', 'Calendars', 'CloudStorage', 'Containers', 'Cookies', 'Group Containers', 'HTTPStorages', 'IdentityServices',
  'Keychains', 'Logs', 'Mail', 'Messages', 'Metadata', 'Mobile Documents', 'Notes', 'Passes', 'PersonalizationPortrait', 'Photos', 'Safari', 'Saved Application State', 'Suggestions', 'WebKit',
]);
const PERSONAL_FILE = /(_|\.)history$|^\.(env|viminfo|lesshst|password-store|config\/op|op|vault-token|terraform\.d|terraformrc|cargo\/credentials.*|gem\/credentials|m2|claude|codex|gemini|cursor|continue|puffin.*)(\.|$)/;

/** The user's own files, but not `open`, nor what holds a program that they can start. */
export function privatePlaces(open: string[], env: Record<string, string | undefined>, home = realPath(homedir())): string[] {
  // What is in `bin` needs what is beside it.
  const around = (folder: string) => (basename(folder) === 'bin' && dirname(folder) !== home ? dirname(folder) : folder);
  const programs = (env.PATH ?? '').split(delimiter).filter(Boolean).map((one) => around(realPath(one))).filter((one) => one !== home && isInside(home, one));
  const needed = [...open.map(realPath), ...programs];
  const closed = new Set(KEY_PLACES);
  const close = (folder: string, isPrivate: (name: string) => boolean) => {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return; // The user cannot read it either, or it is not there.
    }
    for (const name of names) {
      const path = join(folder, name);
      if (needed.includes(path)) continue;
      if (!isPrivate(name)) continue;
      if (needed.some((one) => isInside(path, one))) close(path, () => true);
      else closed.add(path);
    }
  };
  close(home, (name) => (name.startsWith('.') ? PERSONAL_FILE.test(name) : name !== 'Library'));
  close(join(home, 'Library'), (name) => PERSONAL.has(name));
  // One around a place that has to stay open is closed in parts instead.
  return [...closed].filter((path) => !needed.some((one) => isInside(path, one)));
}

const SECRET = /TOKEN|SECRET|PASSW|CREDENTIAL|PRIVATE|(^|_)(API|ACCESS|AUTH|SIGNING|ENCRYPTION)?_?KEY(_|$)|(^|_)PAT$|^SSH_AUTH_SOCK$|COOKIE|_DSN$|CONNECTION_STRING|DATABASE_URL/i;
/** The variables that can hold a key or password. */
export const secretNames = (env: Record<string, string | undefined>) => Object.keys(env).filter((name) => SECRET.test(name));
