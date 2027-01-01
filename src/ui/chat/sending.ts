import { Attachment, Pointed, Source, toProblem, type ProjectRepository, type WithSpecialists, type WorkerMode } from '../../protocol/index.ts';
import { engineState, request, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';

// Messages on their way to the engine. A message is always somewhere the user can see it: in the box,
// here, or in the chat. That also holds when the engine hangs, stops, or the app quits meanwhile.

/** What a new chat starts with. */
export interface ChatStart {
  projectId: string;
  agentId: string;
  modelId: string;
  effortId: string | null;
  modeId: string | null;
  /** Null for what the project has. */
  repositories: ProjectRepository[] | null;
  limit: number | null;
  /** Null, or not there in one of an earlier version, for what the settings say. */
  withSpecialists?: WithSpecialists | null;
  /** Only when chosen for this chat. Null is not chosen, whatever the settings say. Full access only after its yes. */
  workersMode?: WorkerMode | null;
}

export interface Sending {
  /** The engine carries out one id only once, so a message can safely go again. */
  id: string;
  /** The chat, or the tab of a chat that is starting. */
  key: string;
  text: string;
  /** Null for a message in a chat that exists. */
  start: ChatStart | null;
  /** What it points at in the browser. */
  pointed: Pointed | null;
  files: Attachment[];
  /** The issues and pull requests that it is about. */
  sources: Source[];
  /** What it replies to: of what the user keeps in view, or the question that the box asked for. */
  repliesTo?: string | undefined;
}

const isStart = (one: unknown): one is ChatStart =>
  isRecord(one) && [one.projectId, one.agentId, one.modelId, one.effortId ?? '', one.modeId ?? ''].every((part) => typeof part === 'string');

const isSending = (one: unknown): one is Sending =>
  isRecord(one) && [one.id, one.key, one.text, one.repliesTo ?? ''].every((part) => typeof part === 'string') && (one.start === null || isStart(one.start));

function linksIn({ start, sources }: Sending): Pick<Sending, 'start' | 'sources'> {
  const all = Source.array().safeParse(sources).data;
  if (!start) return { start, sources: all ?? [] };
  const { source, ...rest } = start as ChatStart & { source?: unknown };
  const { data } = Source.safeParse(source);
  return { start: rest, sources: all ?? (data ? [data] : []) };
}

export const sending = sharedStore<Sending[]>('sending', [], (saved) =>
  // One of an older version points at nothing and has no files. What it was about was one, with what the chat starts with.
  Array.isArray(saved) ? saved.filter(isSending).map((one) => ({ ...one, ...linksIn(one), pointed: Pointed.safeParse(one.pointed).data ?? null, files: Attachment.array().safeParse(one.files).data ?? [] })) : null,
  // The agent does not get the picture, so without it nothing is lost when the app quits just then.
  (all) => all.map((one) => (one.pointed?.picture?.startsWith('data:') ? { ...one, pointed: { ...one.pointed, picture: null } } : one)),
);

export const isStarting = (tabId: string) => sending.get().some(({ key }) => key === tabId);

export function putOnItsWay(key: string, text: string, start: ChatStart | null, { pointed = null, files = [], sources = [], repliesTo }: { pointed?: Pointed | null | undefined; files?: Attachment[]; sources?: Source[]; repliesTo?: string | undefined } = {}): Sending {
  const message = { id: crypto.randomUUID(), key, text, start, pointed, files, sources, repliesTo };
  sending.set((now) => [...now, message]);
  return message;
}

const until = (isSo: () => boolean) =>
  new Promise<void>((resolve) => {
    const stop = subscribe(() => {
      if (!isSo()) return;
      stop();
      resolve();
    });
  });

const isOnline = () => engineState().connection === 'online';
/** Waits until there is a connection. */
export const online = async () => void (isOnline() || (await until(isOnline)));

/** After a request that lost its connection. The answer can be here just before the news that it is gone. */
async function backOnline() {
  if (isOnline()) await until(() => !isOnline());
  await until(isOnline);
}

/** Asks for something that may be done twice. It waits for a connection, and asks once more when that goes meanwhile: nobody knows what came of it. */
export async function askAgain<T>(ask: () => Promise<T>): Promise<T> {
  await online();
  try {
    return await ask();
  } catch (error) {
    if (toProblem(error).code !== 'offline') throw error;
    await backOnline();
    return ask();
  }
}

/**
 * Sends a message until the engine answers, and returns the chat it is in. Throws when it is refused.
 * After a lost connection nobody knows whether it arrived, so it goes again when the engine is back.
 * They wait in the order in which they were written, and so they go.
 */
export async function carryOut({ id, key, text, start, pointed, files, sources, repliesTo }: Sending): Promise<string> {
  const words = { text, messageId: id, ...(pointed && { pointed }), ...(files.length && { files: files.map((file) => file.id) }), ...(sources.length && { sources }) };
  try {
    for (;;) {
      try {
        if (start) {
          const { modeId, repositories, withSpecialists, workersMode, ...rest } = start;
          return (await request('startChat', { ...rest, ...(modeId && { modeId }), ...(repositories && { repositories }), ...(withSpecialists && { withSpecialists }), ...(workersMode !== undefined && { workersMode }), ...(workersMode === 'full' && { agreesToFull: true as const }), ...words })).chatId;
        }
        await request('sendMessage', { chatId: key, ...words, ...(repliesTo && { repliesTo }) });
        return key;
      } catch (error) {
        if (toProblem(error).code !== 'offline') throw error;
        await backOnline();
      }
    }
  } finally {
    sending.set((now) => now.filter((one) => one.id !== id));
  }
}
