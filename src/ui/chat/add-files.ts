import { LARGEST_FILE, LARGEST_PASTED, MOST_FILES, ProblemError, fileSize, toProblem, type Attachment, type Problem } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { createStore } from '../lib/store.ts';
import { tabById } from '../panes/workspace.ts';
import { say } from '../shell/state.ts';
import { bringBack, isLost, setProblem, tellNotSent } from './actions.ts';
import { choices } from './drafts.ts';
import { coming, files, filesOf, leaving, letGo, namesOf, setFiles, tooMany, type Coming } from './files.ts';
import { askAgain, online } from './sending.ts';

// From the user's disk or clipboard to a draft.

type Given = Pick<Coming, 'name' | 'file'>;

export const given = (all: Iterable<File>): Given[] => [...all].map((file) => ({ name: file.name, file: window.puffin.pathOf(file) || file }));

/** Shows the system's dialog. */
export async function chooseFiles(tabId: string) {
  const chosen = await window.puffin.chooseFiles();
  focusInside(tabId);
  const key = tabById(tabId)?.about ?? tabId;
  if (chosen.length) await addFiles(key, chosen.map((one) => (typeof one === 'string' ? { name: one.split('/').at(-1)!, file: one } : { name: one.name, file: one })));
}

/** Adds them in this order. What cannot be added is said at the message box, and the others go on. */
export async function addFiles(key: string, all: Given[], problems: Problem[] = []) {
  const room = MOST_FILES - filesOf(key).length - coming.get().filter((one) => one.key === key && !one.fileId).length;
  const own = all.slice(0, Math.max(0, room));
  if (own.length < all.length) problems.push({ code: 'invalid', message: tooMany(all.slice(own.length).map(({ name }) => name)), fix: null });
  let at = key;
  const tell = () => {
    const [first] = problems;
    if (first) setProblem(at, problems.length === 1 ? first : { code: first.code, message: [...new Set(problems.map(({ message }) => message))].join(' '), fix: null });
  };
  const added: Attachment[] = [];
  const waiting = own.map(({ name, file }): Coming => ({ id: crypto.randomUUID(), key, name, file, fileId: null }));
  coming.set((now) => [...now, ...waiting]);
  setProblem(key, undefined);
  tell();
  /** Undefined once the user left it out, or closed its tab. A chat that started meanwhile has another key than its tab had. */
  const nowOf = ({ id }: Coming) => {
    const now = coming.get().find((one) => one.id === id);
    at = now?.key ?? at;
    return now;
  };
  for (const entry of waiting) {
    if (!nowOf(entry)) continue;
    try {
      const { file, video } = await add(entry);
      if (!nowOf(entry)) {
        letGo([file.id]);
        continue;
      }
      setFiles(at, [...filesOf(at), file]);
      coming.set((now) => now.map((one) => (one.id === entry.id ? { ...one, fileId: file.id } : one)));
      added.push(file);
      if (video) void lookThrough(entry, file.id, video);
      else done(entry);
    } catch (error) {
      if (!nowOf(entry) || uploads.get().get(entry.id)?.state === 'failed') continue; // That one stays, with a way to try again.
      const problem = toProblem(error);
      problems.push(problem.code === 'offline' ? { code: 'internal', message: `“${entry.name}” was not added, because the engine stopped.`, fix: 'Add it again.' } : problem);
      tell(); // Before the last one is done, or a message would go without it.
      done(entry);
    }
  }
  if (added.length) say(`${namesOf(added)} ${added.length === 1 ? 'is' : 'are'} added`);
}

/** How far the files are that go from this device to the computer of the engine, by the id of what is coming. */
export const uploads = createStore<ReadonlyMap<string, { state: 'sending' | 'waiting' | 'failed'; sent: number; bytes: number }>>(new Map());
const stops = new Map<string, AbortController>();
/** How often one is sent before the user is asked, and the rest between two tries. */
const TRIES = 3;
const REST = 1000;

/** Sends it from here. It waits for the connection, and begins again when that was lost. */
async function upload({ id, name }: Coming, file: File) {
  const { afar } = window.puffin;
  if (file.size > LARGEST_FILE) throw new ProblemError('invalid', `“${name}” is larger than ${fileSize(LARGEST_FILE)}, so it cannot go along.`);
  const stop = new AbortController();
  stops.set(id, stop);
  const tell = (state: 'sending' | 'waiting' | 'failed', sent = 0) => uploads.set((now) => new Map(now).set(id, { state, sent, bytes: file.size }));
  for (let tried = 1; ; tried++) {
    if (engineState().connection !== 'online') tell('waiting');
    await online();
    if (stop.signal.aborted) throw new ProblemError('invalid', 'This was stopped.');
    tell('sending');
    const reply = await afar!.upload(file, (sent) => tell('sending', sent), stop.signal);
    if (reply.ok) return reply.value;
    const { code, message, fix } = reply.problem;
    if (stop.signal.aborted || (code !== 'offline' && code !== 'busy')) throw new ProblemError(code, message, fix);
    if (tried >= TRIES) {
      tell('failed');
      throw new ProblemError(code, message, fix);
    }
    await new Promise((resolve) => setTimeout(resolve, REST));
  }
}

/** Sends a file again that did not arrive. */
export function tryAgain({ key, name, file, ...entry }: Coming) {
  done({ key, name, file, ...entry });
  void addFiles(key, [{ name, file: file! }]);
}

async function add(entry: Coming) {
  const { name, file } = entry;
  if (file === null) throw new ProblemError('not-found', `“${name}” was not added, because Puffin closed first.`, 'Add it again.');
  if (typeof file !== 'string' && window.puffin.afar) return upload(entry, file);
  const given = typeof file === 'string' ? { from: file } : { name, data: await inText(file) };
  return askAgain(() => request('addFile', { file: given }));
}

function done({ id }: Coming) {
  stops.get(id)?.abort();
  stops.delete(id);
  uploads.set((now) => (now.has(id) ? new Map([...now].filter(([one]) => one !== id)) : now));
  coming.set((now) => now.filter((one) => one.id !== id));
}

/** Goes on with files that were on their way when their tab or the window closed. Those with a `fileId` are videos that are in already. */
export function addRest(key: string, rest: Coming[], problems: Problem[] = []) {
  const videos = rest.filter(({ fileId }) => fileId !== null).map((one) => ({ ...one, key }));
  coming.set((now) => [...now, ...videos]);
  for (const one of videos) void lookAgain(one, one.fileId!);
  void addFiles(key, rest.filter(({ fileId }) => fileId === null), problems);
}

async function lookAgain(entry: Coming, fileId: string) {
  const { path } = await askAgain(() => request('loadFile', { fileId })).catch(() => ({ path: null }));
  if (path) await lookThrough(entry, fileId, path);
  else done(entry);
}

const NOT_SENT: Problem = { code: 'invalid', message: 'This message was not sent, because Puffin closed first.', fix: 'Send it again.' };

/**
 * After a start: files that were on their way are added again. A message that waited for them stays in its box and says so,
 * because the user may think of it differently by now. One whose tab was closed gets that back.
 */
export function resumeAdding() {
  const [rest, sent] = [coming.get(), leaving.get()];
  for (const key of Object.keys(choices.get())) if (isLost(key)) bringBack(key);
  coming.set([]);
  leaving.set([]);
  for (const key of new Set([...rest.map((one) => one.key), ...sent])) {
    if (!tabById(key) && !engineState().chats.has(key)) continue;
    addRest(key, rest.filter((one) => one.key === key), sent.includes(key) ? [NOT_SENT] : []);
    if (sent.includes(key)) tellNotSent(key);
  }
}

/** An agent sees a video as a row of pictures. Without them it still has the file. */
async function lookThrough(entry: Coming, fileId: string, video: string) {
  try {
    const { file } = await askAgain(async () => request('addStills', { fileId, stills: await window.puffin.stillsOf(video, fileId) }));
    files.set((now) => Object.fromEntries(Object.entries(now).map(([key, own]) => [key, own.map((one) => (one.id === fileId ? file : one))])));
  } catch {
    // The user took it out, or the engine stopped again.
  }
  done(entry);
}

export function leaveOut(key: string, { id, name }: Attachment) {
  setFiles(key, filesOf(key).filter((one) => one.id !== id));
  coming.get().filter(({ fileId }) => fileId === id).forEach(done);
  letGo([id]);
  say(`${name} is left out`);
}

/** The user does not want it any more. Without a `fileId` nothing of it is there yet. */
export function stopAdding(entry: Coming) {
  done(entry);
  say(`${entry.name} is left out`);
}

function inText(file: File): Promise<string> {
  if (file.size > LARGEST_PASTED) throw new ProblemError('invalid', `“${file.name}” is more than ${fileSize(LARGEST_PASTED)}.`, 'Save it as a file first, then add that.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '');
    reader.onerror = () => reject(new ProblemError('invalid', `“${file.name}” could not be read.`));
    reader.readAsDataURL(file);
  });
}

/** The files in what is pasted or dropped. A table that is copied has a picture of it too, and then the text counts. */
export function filesIn(data: DataTransfer): Given[] {
  const all = given(data.files);
  const text = data.getData('text/plain');
  // From afar no file has a path, so there a file that was copied is known by its name, which is then the text.
  if (window.puffin.afar && text === all.map(({ name }) => name).join('\n')) return all;
  return text && all.every(({ file }) => typeof file !== 'string') ? [] : all;
}
