import { MOST_FILES, ProblemError, toProblem, type Attachment, type Problem } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { tabById } from '../panes/workspace.ts';
import { say } from '../shell/state.ts';
import { bringBack, isLost, setProblem, tellNotSent } from './actions.ts';
import { choices } from './drafts.ts';
import { coming, files, filesOf, leaving, letGo, namesOf, setFiles, tooMany, type Coming } from './files.ts';
import { askAgain } from './sending.ts';

// From the user's disk or clipboard to a draft.

/** Of what has no path, because it travels as text. The engine says the same. */
const MOST_PASTED = 20 * 1024 * 1024;

type Given = Pick<Coming, 'name' | 'file'>;

export const given = (all: Iterable<File>): Given[] => [...all].map((file) => ({ name: file.name, file: window.puffin.pathOf(file) || file }));

/** Shows the system's dialog. */
export async function chooseFiles(tabId: string) {
  const paths = await window.puffin.chooseFiles();
  focusInside(tabId);
  const key = tabById(tabId)?.about ?? tabId;
  if (paths.length) await addFiles(key, paths.map((path) => ({ name: path.split('/').at(-1)!, file: path })));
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
      if (!nowOf(entry)) continue;
      const problem = toProblem(error);
      problems.push(problem.code === 'offline' ? { code: 'internal', message: `“${entry.name}” was not added, because the engine stopped.`, fix: 'Add it again.' } : problem);
      tell(); // Before the last one is done, or a message would go without it.
      done(entry);
    }
  }
  if (added.length) say(`${namesOf(added)} ${added.length === 1 ? 'is' : 'are'} added`);
}

async function add({ name, file }: Coming) {
  if (file === null) throw new ProblemError('not-found', `“${name}” was not added, because Puffin closed first.`, 'Add it again.');
  const given = typeof file === 'string' ? { from: file } : { name, data: await inText(file) };
  return askAgain(() => request('addFile', { file: given }));
}

const done = ({ id }: Coming) => coming.set((now) => now.filter((one) => one.id !== id));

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
    const { file } = await askAgain(async () => request('addStills', { fileId, stills: await window.puffin.stillsOf(video) }));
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
  if (file.size > MOST_PASTED) throw new ProblemError('invalid', `“${file.name}” is more than 20 MB.`, 'Save it as a file first, then add that.');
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
  return data.getData('text/plain') && all.every(({ file }) => typeof file !== 'string') ? [] : all;
}
