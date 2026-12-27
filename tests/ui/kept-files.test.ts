import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Attachment } from '../../src/protocol/index.ts';

const DAY = 24 * 3600_000;
const engine = vi.hoisted(() => ({ connection: 'online', asked: [] as { method: string; windowId?: string; fileIds?: string[]; fileId?: string }[], back: [] as (() => void)[], refuses: false, chats: new Map<string, object>() }));
vi.mock('../../src/ui/client.ts', () => ({
  engineState: () => ({ connection: engine.connection, chats: engine.chats }),
  onBack: (listener: () => void) => engine.back.push(listener),
  request: async (method: string, params: object) => {
    const { connection, refuses } = engine;
    engine.asked.push({ method, ...params });
    // The one that this window knows: each window here loads everything anew.
    const { ProblemError } = await import('../../src/protocol/index.ts');
    if (connection !== 'online') throw new ProblemError('offline', 'There is no connection.');
    if (refuses) throw new ProblemError('internal', 'It did not work.');
    return {};
  },
  subscribe: () => () => {},
}));
vi.mock('../../src/ui/shell/state.ts', async () => ({ showSnack: () => {}, undos: (await import('../../src/ui/lib/store.ts')).createStore<object[]>([]) }));

const file = (id: string) => Attachment.parse({ id, name: `${id}.txt`, kind: 'file', type: 'text/plain', bytes: 1 });
const lists = () => engine.asked.flatMap(({ fileIds }) => (fileIds ? [fileIds] : []));
const windowIds = () => [...new Set(engine.asked.flatMap(({ windowId }) => windowId ?? []))];

/** A window that opens on what is saved here. */
async function opens(saved: Map<string, string>) {
  vi.resetModules();
  vi.clearAllTimers();
  Object.assign(engine, { connection: 'online', asked: [], back: [], refuses: false, chats: new Map([['chat', {}], ['other', {}]]) });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('localStorage', { getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, value: string) => saved.set(name, value), removeItem: (name: string) => saved.delete(name) });
  const drafts = await import('../../src/ui/chat/files.ts');
  (await import('../../src/ui/chat/kept-files.ts')).followFiles();
  return drafts;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test('a window comes back with its id and its drafts, and one with its own drafts has another id', async () => {
  const mine = new Map<string, string>();
  const { setFiles } = await opens(mine);
  const [own] = windowIds();
  // The app can end before anything else is saved, and the engine knows this id already.
  expect(JSON.parse(mine.get('id')!)).toBe(own);
  setFiles('chat', [file('a')]);
  setFiles('other', [file('b'), file('a')]);
  expect(lists()).toEqual([[], ['a'], ['a', 'b']]);
  expect(windowIds()).toEqual([own]);
  await vi.advanceTimersByTimeAsync(1000);

  await opens(mine);
  expect([windowIds(), lists()]).toEqual([[own], [['a', 'b']]]);

  await opens(new Map());
  expect(windowIds()).toHaveLength(1);
  expect(windowIds()).not.toEqual([own]);
});

test('the list goes again at every connection and once a day, and only then when nothing changed', async () => {
  const { setFiles } = await opens(new Map());
  setFiles('chat', [file('a')]);
  engine.asked = [];
  await vi.advanceTimersByTimeAsync(DAY - 1);
  expect(lists()).toEqual([]);
  await vi.advanceTimersByTimeAsync(DAY + 3600_000 + 1000);
  expect(lists()).toEqual([['a'], ['a']]);

  engine.asked = [];
  engine.connection = 'offline';
  setFiles('chat', []);
  expect(lists()).toEqual([]);
  engine.connection = 'online';
  engine.back.forEach((one) => one());
  expect(lists()).toEqual([[]]);

  engine.asked = [];
  engine.refuses = true;
  setFiles('chat', [file('b')]);
  await vi.advanceTimersByTimeAsync(1);
  engine.refuses = false;
  await vi.advanceTimersByTimeAsync(3 * 3600_000);
  expect(lists()).toEqual([['b'], ['b']]);
});

test('a file that is taken out without a connection is said at the next one, also after a restart', async () => {
  const mine = new Map<string, string>();
  const { letGo } = await opens(mine);
  engine.connection = 'offline';
  letGo(['a']);
  await vi.advanceTimersByTimeAsync(1000);

  await opens(mine);
  const removed = () => engine.asked.filter(({ method }) => method === 'removeFile').map(({ fileId }) => fileId);
  expect(removed()).toEqual(['a']);
  await vi.advanceTimersByTimeAsync(1000);
  await opens(mine);
  expect(removed()).toEqual([]);
});

test('files in the draft of a removed chat are kept as long as it can come back, and no longer', async () => {
  const { setFiles } = await opens(new Map());
  setFiles('chat', [file('a')]);
  setFiles('other', [file('b')]);
  engine.asked = [];
  const { undos } = await import('../../src/ui/shell/state.ts');
  undos.set([{ name: 'Bring back “Chat”', run: () => {}, chatIds: ['chat'] }]);
  engine.chats.delete('chat');
  await vi.advanceTimersByTimeAsync(3 * DAY);
  expect(new Set(lists().map(String))).toEqual(new Set(['a,b']));
  undos.set([]);
  expect(lists().at(-1)).toEqual(['b']);
});

test('files in drafts of chats that went with their project are kept for as long as that can come back, also after a restart', async () => {
  const mine = new Map<string, string>();
  const { setFiles } = await opens(mine);
  setFiles('chat', [file('a')]);
  const { awayUntil } = await import('../../src/ui/chat/kept-files.ts');
  awayUntil.set({ chat: Date.now() + 14 * DAY });
  engine.chats.delete('chat');
  await vi.advanceTimersByTimeAsync(1000);
  await opens(mine);
  engine.chats.delete('chat');
  await vi.advanceTimersByTimeAsync(13 * DAY);
  expect(new Set(lists().map(String))).toEqual(new Set(['a']));
  await vi.advanceTimersByTimeAsync(2 * DAY);
  expect(lists().at(-1)).toEqual([]);
});
