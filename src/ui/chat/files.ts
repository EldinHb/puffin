import { useEffect, useState } from 'react';
import { Attachment, MOST_FILES, fileSize, ProblemError, toProblem } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import { isRecord, isTextList } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { listed } from '../lib/text.ts';
import { showSnack } from '../shell/state.ts';

// Files that the user gives to an agent with a message. The engine has them; here are what belongs to a draft, and how they look.

/** By draft key, as the text of a draft. */
export const files = sharedStore<Record<string, Attachment[]>>('files', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).flatMap(([key, one]) => { const { data } = Attachment.array().safeParse(one); return data?.length ? [[key, data]] : []; })) : null,
);

export const filesOf = (key: string): Attachment[] => files.get()[key] ?? [];

export const setFiles = (key: string, own: Attachment[]) =>
  files.set((now) => {
    if (!own.length && !(key in now)) return now;
    const others = Object.fromEntries(Object.entries(now).filter(([one]) => one !== key));
    return own.length ? { ...others, [key]: own } : others;
  });

/** What went out of a draft, until the engine knows: without that the agent of the chat could still read it. */
const out = sharedStore<string[]>('files-out', [], (saved) => (isTextList(saved) ? saved : null));

/** The engine deletes them, unless a message still has them or an undo can bring one back that has. */
export function letGo(ids: string[]) {
  out.set((now) => [...new Set([...now, ...ids])]);
  tellOut();
}

/** Again at every connection, for what was taken out while there was none. */
export function tellOut() {
  for (const fileId of out.get()) {
    const done = () => out.set((now) => now.filter((one) => one !== fileId));
    request('removeFile', { fileId }).then(done, (error: unknown) => toProblem(error).code !== 'offline' && done());
  }
}

/** Puts files back at a draft, before what was added since. */
export function returnFiles(key: string, back: Attachment[] = []) {
  const all = [...back, ...filesOf(key).filter(({ id }) => !back.some((one) => one.id === id))];
  if (back.length) setFiles(key, all.slice(0, MOST_FILES));
  if (!back.length || all.length <= MOST_FILES) return;
  const left = all.slice(MOST_FILES);
  letGo(left.map(({ id }) => id));
  showSnack(tooMany(left.map(({ name }) => name)));
}

export const tooMany = (names: string[]) => `A message can have ${MOST_FILES} files, so ${names.length > 3 ? `${names.length} files were` : `${listed(names)} ${names.length === 1 ? 'was' : 'were'}`} left out.`;

/** On its way into Puffin, or a video that is still being looked at. The message waits for these. */
export interface Coming {
  id: string;
  key: string;
  name: string;
  /** Its full path, or what is in it. Null for what had no path, once Puffin started again. */
  file: string | File | null;
  /** What is there already of a video. */
  fileId: string | null;
}

const isComing = (one: unknown): one is Coming =>
  isRecord(one) && [one.id, one.key, one.name, one.file ?? '', one.fileId ?? ''].every((part) => typeof part === 'string');

export const coming = sharedStore<Coming[]>('coming', [], (saved) => (Array.isArray(saved) ? saved.filter(isComing) : null), (all) =>
  all.map((one) => (typeof one.file === 'string' ? one : { ...one, file: null })),
);

/** By draft key: the user chose Send, and the message goes as soon as its files are in, also when its tab is closed. */
export const leaving = sharedStore<string[]>('leaving', [], (saved) => (isTextList(saved) ? saved : null));

export const FILE_ICONS: Record<Attachment['kind'], IconName> = { image: 'image', video: 'movie', file: 'description' };

/** "1:05" */
export const clock = (seconds: number) => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;

export const sizeOf = ({ bytes, seconds }: Attachment) => [seconds !== undefined && clock(seconds), fileSize(bytes)].filter(Boolean).join(', ');

export const namesOf = (all: Pick<Attachment, 'name'>[]) => listed(all.map(({ name }) => name));

// ---- What they look like ----

interface Look {
  /** A `data:` address, or null when there is nothing to see. */
  picture: string | null;
  isGone: boolean;
}

const MOST_LOOKS = 200;
const LOOK_AGAIN = 300;
const looks = new Map<string, Promise<Look>>();

function lookAt(id: string, kind: Attachment['kind'], key: string): Promise<Look> {
  const known = looks.get(key);
  if (known) return known;
  const load = () => request('loadFile', { fileId: id }).then(({ picture, path }) => ({ picture, isGone: path === null }));
  // While its message is sent it moves to its chat, and then there can be nothing to read for a moment.
  const look = load().then((first) => (first.picture || kind === 'file' ? first : new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN)).then(load)));
  looks.set(key, look);
  look.catch(() => looks.delete(key)); // Without a connection. It is asked again when it is drawn again.
  if (looks.size > MOST_LOOKS) looks.delete(looks.keys().next().value!);
  return look;
}

const forgetLook = ({ id }: Attachment) => [...looks.keys()].filter((key) => key.startsWith(`${id}/`)).forEach((key) => looks.delete(key));

/** Why a message with these was refused, when it is because the copy of one is gone. */
export async function whyGone(all: Attachment[]): Promise<ProblemError | null> {
  all.forEach(forgetLook);
  const areGone = await Promise.all(all.map(({ id }) => request('loadFile', { fileId: id }).then(({ path }) => path === null, () => false)));
  const gone = all.filter((_, index) => areGone[index]);
  if (!gone.length) return null;
  const [is, it] = gone.length === 1 ? ['is', 'it'] : ['are', 'them'];
  return new ProblemError('not-found', `${namesOf(gone)} ${is} not in Puffin any more, so this message was not sent.`, `Leave ${it} out. If you still have ${it}, add ${it} again.`);
}

/** Undefined until the engine answered. */
export function useLook({ id, kind, stills }: Attachment): Look | undefined {
  const [look, setLook] = useState<Look>();
  useEffect(() => {
    let isOld = false;
    lookAt(id, kind, `${id}/${stills ?? ''}`).then(
      (now) => !isOld && setLook(now),
      () => !isOld && setLook({ picture: null, isGone: false }),
    );
    return () => {
      isOld = true;
    };
  }, [id, kind, stills]);
  return look;
}

const cannotShow = () => showSnack(engineState().connection === 'online' ? 'This file is not there any more.' : 'There is no connection to the engine. Try again in a moment.');

/** The one that a page from another device looks at, in a dialog of its own. */
export const viewing = createStore<Attachment | null>(null);

/** Keeps it on this device. The engine gives it as a download whatever it is. */
export function download({ id, name }: Attachment) {
  const link = document.createElement('a');
  link.href = window.puffin.afar!.fileAddress(id);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

/** The system shows it: a page or a picture can come from others, so the window never opens the file itself. */
export async function previewFile(file: Attachment) {
  if (window.puffin.afar) return viewing.set(file);
  if (!(await window.puffin.previewFile(file.id))) cannotShow();
}

/** Where the Finder of that computer is not at hand, it is kept here. */
export async function showFileInFinder(file: Attachment) {
  const { id } = file;
  if (!window.puffin.here.finder) return download(file);
  const { path } = await request('loadFile', { fileId: id }).catch(() => ({ path: null }));
  if (path) await window.puffin.showInFinder(path);
  else cannotShow();
}
