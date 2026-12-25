import { createHash } from 'node:crypto';
import type { EngineHalf } from '../../plugin-api/index.ts';
import { ProblemError, type Place } from '../../protocol/index.ts';
import { isIgnored, type FakeFiles } from '../fake-files.ts';
import { Followers } from '../followers.ts';
import { files as contract, manifest, type Entry, type FileText } from './contract.ts';

const versionOf = (text: string | null) => createHash('sha256').update(text ?? 'binary').digest('hex').slice(0, 12);

/** Plays files in memory. A text with "somebody else" in it is changed on the disk a moment after it was written, one with "read-only" in it is that from then on, and one with "all at once" or "half a character" in it cannot be. */
export const fakeFiles = (all: FakeFiles, pace = 15) => ({
  manifest,
  contract,
  start(): EngineHalf<typeof contract> {
    const removed = new Map<string, { place: Place; files: [string, string | null][] }>();
    const timers = new Set<NodeJS.Timeout>();
    /** Folders without a file in them, which only a name can tell. */
    const empty = new Set<string>();
    const keyOf = (place: Place, path: string) => `${JSON.stringify(place)} ${path}`;

    const folder = new Followers(({ place, path }: { place: Place; path: string }) => {
      const start = path && `${path}/`;
      const entries = new Map<string, Entry>();
      const paths = [...all.in(place).keys(), ...[...empty].filter((key) => key.startsWith(keyOf(place, ''))).map((key) => `${key.slice(keyOf(place, '').length)}/`)];
      for (const one of paths) {
        if (!one.startsWith(start) || one === start) continue;
        const [name, ...rest] = one.slice(start.length).split('/');
        const change = one.endsWith('warning.ts') ? 'changed' as const : one.endsWith('zones.ts') ? 'added' as const : null;
        entries.set(name!, { name: name!, kind: rest.length ? 'folder' : 'file', isIgnored: isIgnored(one), change: entries.get(name!)?.change ?? change });
      }
      return { entries: [...entries.values()].sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name)) };
    });
    const file = new Followers(({ place, path }: { place: Place; path: string }): FileText | null => {
      const text = all.in(place).get(path);
      return text === undefined ? null : { text, omitted: text === null ? 'binary' : null, version: versionOf(text), canWrite: place.kind === 'own' && !text?.includes('read-only') };
    });
    const changed = () => {
      folder.changed();
      file.changed();
    };
    const ownOnly = (place: Place) => {
      if (place.kind === 'copy') throw new ProblemError('no-access', 'These are the files of the chat. Only its agent changes them.', 'Ask it in the chat, or open the file in your own folder.');
      return all.in(place);
    };
    const under = (files: Map<string, string | null>, path: string) => {
      const found = [...files].filter(([one]) => one === path || one.startsWith(`${path}/`));
      if (!found.length) throw new ProblemError('not-found', `${path} is not there any more.`);
      return found;
    };

    return {
      calls: {
        find: ({ place, text }) => ({ paths: [...all.in(place).keys()].filter((path) => !isIgnored(path) && path.toLowerCase().includes(text.toLowerCase())).slice(0, 50) }),
        write: ({ place, path, text, version }) => {
          const files = ownOnly(place);
          const now = files.get(path);
          if (version === null ? now !== undefined : now === undefined || versionOf(now) !== version) throw new ProblemError('file-changed', `${path} changed on the disk while you were working on it.`, 'Choose which of the two stays.');
          // In the words of engine.ts.
          if (text.includes('all at once')) throw new ProblemError('invalid', `${path} has more than one kind of line end, and too much changed in it at once to see which line had which. Nothing was changed.`, 'Change less between two saves, or first give the whole file one kind of line end with another program.');
          if (text.includes('half a character')) throw new ProblemError('invalid', `${path} would not read back as the text you have. Nothing was changed.`, 'Take out the characters you added last, or save the file as UTF-8 with another program.');
          files.set(path, text);
          changed();
          if (text.includes('somebody else')) {
            timers.add(setTimeout(() => {
              files.set(path, `${text}// And a line of somebody else.\n`);
              changed();
            }, pace * 100));
          }
          return { version: versionOf(text) };
        },
        makeFolder: ({ place, path }) => {
          ownOnly(place);
          empty.add(keyOf(place, path));
          changed();
          return {};
        },
        move: ({ place, path, to }) => {
          const files = ownOnly(place);
          if ([...files.keys()].some((one) => one === to || one.startsWith(`${to}/`))) throw new ProblemError('invalid', `${to} is there already.`, 'Choose another name.');
          for (const [one, text] of under(files, path)) {
            files.delete(one);
            files.set(to + one.slice(path.length), text);
          }
          changed();
          return {};
        },
        remove: ({ place, path }) => {
          const files = ownOnly(place);
          const gone = under(files, path);
          for (const [one] of gone) files.delete(one);
          const undo = String(removed.size + 1);
          removed.set(undo, { place, files: gone });
          changed();
          return { undo };
        },
        bringBack: ({ undo }) => {
          const one = removed.get(undo);
          if (!one) throw new ProblemError('too-late', 'Puffin does not have this any more.');
          for (const [path, text] of one.files) all.in(one.place).set(path, text);
          removed.delete(undo);
          changed();
          return {};
        },
      },
      topics: { folder: folder.topic, file: file.topic },
      stop: () => timers.forEach(clearTimeout),
    };
  },
});
