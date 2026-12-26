import { MOST_FILES, ProblemError, toProblem, type Attachment, type Problem } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { tabById } from '../panes/workspace.ts';
import { say } from '../shell/state.ts';
import { setProblem } from './actions.ts';
import { coming, files, filesOf, namesOf, setFiles, tooMany, type Coming } from './files.ts';

// From the user's disk or clipboard to a draft.

/** Of what has no path, because it travels as text. The engine says the same. */
const MOST_PASTED = 20 * 1024 * 1024;

interface Given {
  name: string;
  /** Its full path, or what is in it. */
  file: string | File;
}

export const given = (all: Iterable<File>): Given[] => [...all].map((file) => ({ name: file.name, file: window.puffin.pathOf(file) || file }));

/** Shows the system's dialog. */
export async function chooseFiles(tabId: string) {
  const paths = await window.puffin.chooseFiles();
  focusInside(tabId);
  const key = tabById(tabId)?.about ?? tabId;
  if (paths.length) await addFiles(key, paths.map((path) => ({ name: path.split('/').at(-1)!, file: path })));
}

/** Adds them in this order. What cannot be added is said at the message box, and the others go on. */
export async function addFiles(key: string, all: Given[]) {
  const room = MOST_FILES - filesOf(key).length - coming.get().filter((one) => one.key === key && !one.fileId).length;
  const own = all.slice(0, Math.max(0, room));
  const problems: Problem[] = [];
  if (own.length < all.length) problems.push({ code: 'invalid', message: tooMany(all.slice(own.length).map(({ name }) => name)), fix: null });
  const tell = () => {
    const [first] = problems;
    if (first) setProblem(whereNow(key), problems.length === 1 ? first : { code: first.code, message: [...new Set(problems.map(({ message }) => message))].join(' '), fix: null });
  };
  const added: Attachment[] = [];
  const waiting = own.map(({ name, file }) => ({ file, entry: { id: crypto.randomUUID(), key, name, fileId: null } satisfies Coming }));
  coming.set((now) => [...now, ...waiting.map(({ entry }) => entry)]);
  setProblem(key, undefined);
  tell();
  for (const { file: one, entry } of waiting) {
    try {
      const { file, video } = await request('addFile', { file: typeof one === 'string' ? { from: one } : { name: entry.name, data: await inText(one) } });
      if (!putIn(entry, file)) continue;
      added.push(file);
      if (video) void lookThrough(entry, file.id, video);
      else done(entry);
    } catch (error) {
      problems.push(toProblem(error));
      tell(); // Before the last one is done, or a message would go without it.
      done(entry);
    }
  }
  if (added.length) say(`${namesOf(added)} ${added.length === 1 ? 'is' : 'are'} added`);
}

/** A chat that started meanwhile has another key than its tab had. */
const whereNow = (key: string) => tabById(key)?.about ?? key;
const done = ({ id }: Coming) => coming.set((now) => now.filter((one) => one.id !== id));

/** False when its draft is gone. */
function putIn(entry: Coming, file: Attachment): boolean {
  const key = whereNow(entry.key);
  if (!tabById(key) && !engineState().chats.has(key)) {
    done(entry);
    letGo(file.id);
    return false;
  }
  setFiles(key, [...filesOf(key), file]);
  coming.set((now) => now.map((one) => (one.id === entry.id ? { ...one, key, fileId: file.id } : one)));
  return true;
}

/** An agent sees a video as a row of pictures. Without them it still has the file. */
async function lookThrough(entry: Coming, fileId: string, video: string) {
  try {
    const { file } = await request('addStills', { fileId, stills: await window.puffin.stillsOf(video) });
    files.set((now) => Object.fromEntries(Object.entries(now).map(([key, own]) => [key, own.map((one) => (one.id === fileId ? file : one))])));
  } catch {
    // The user took it out, or the connection is gone.
  }
  done(entry);
}

/** The engine forgets what is never sent, so nothing is lost when this fails. */
const letGo = (fileId: string) => void request('removeFile', { fileId }).catch(() => {});

export function leaveOut(key: string, { id, name }: Attachment) {
  setFiles(key, filesOf(key).filter((one) => one.id !== id));
  coming.get().filter(({ fileId }) => fileId === id).forEach(done);
  letGo(id);
  say(`${name} is left out`);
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
