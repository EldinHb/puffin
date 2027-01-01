import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PROTOCOL_VERSION, type BridgeEvent, type Problem, type Reply } from '../src/protocol/index.ts';
import { makeLink, TIMES, type LinkOptions, type Socket } from '../src/web/link.ts';

// The connection of a page from another device, against a played socket and a clock that the test moves.

class Played implements Socket {
  sent: Record<string, unknown>[] = [];
  isClosed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(text: string) {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close() {
    this.isClosed = true;
  }
  open = () => this.onopen?.();
  say = (message: unknown) => this.onmessage?.({ data: JSON.stringify(message) });
  welcome = (seq = 7) => this.say({ type: 'welcome', seq, snapshot: null });
  refuse = (code: Problem['code']) => this.say({ type: 'refused', problem: { code, message: `Refused: ${code}.`, fix: null } });
  /** The other side, or the network, ends it. */
  end = () => this.onclose?.();
}

function start({ isPaired = true, reloads = 'loading' }: { isPaired?: boolean | null; reloads?: ReturnType<LinkOptions['reload']> } = {}) {
  const sockets: Played[] = [];
  const events: BridgeEvent[] = [];
  const removed = vi.fn();
  const reload = vi.fn(() => reloads);
  const isSame = vi.fn(() => true);
  const link = makeLink({
    build: 'this-build',
    mac: 'Studio Mac',
    open: () => sockets[sockets.push(new Played()) - 1]!,
    isSame,
    isPaired: () => Promise.resolve(isPaired),
    removed,
    reload,
  });
  link.listen((event) => events.push(event));
  const socket = () => sockets.at(-1)!;
  const connect = () => {
    socket().open();
    socket().welcome();
  };
  const offline = () => events.flatMap((event) => (event.type === 'offline' ? [event.problem?.code ?? null] : []));
  return { link, sockets, socket, connect, events, offline, removed, reload, isSame };
}

const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
const problemOf = (reply: Reply<'loadChat'>) => (reply.ok ? null : reply.problem.code);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the connection of a page', () => {
  test('says hello with the build and no number, and passes the welcome on', () => {
    const { socket, connect, events } = start();
    connect();
    expect(socket().sent).toEqual([{ type: 'hello', protocol: PROTOCOL_VERSION, build: 'this-build', since: null }]);
    expect(events).toEqual([{ type: 'welcome', seq: 7, snapshot: null }]);
  });

  test('is not made again once the browser became another device in another tab, and nothing that waits is sent', async () => {
    const { link, sockets, socket, connect, isSame, removed } = start();
    connect();
    socket().end();
    isSame.mockReturnValue(false);
    await pass(TIMES.later);
    expect(sockets).toHaveLength(1);
    expect(removed).toHaveBeenCalledOnce();
    expect(problemOf(await link.request('loadChat', { chatId: 'a' }))).not.toBeNull();
  });

  test('sends a request and gives the reply to who asked', async () => {
    const { link, socket, connect } = start();
    connect();
    const first = link.request('loadChat', { chatId: 'a' });
    const second = link.request('loadChat', { chatId: 'b' });
    const [, one, two] = socket().sent;
    socket().say({ type: 'reply', id: two!.id, reply: { ok: false, problem: { code: 'invalid', message: 'No.', fix: null } } });
    socket().say({ type: 'reply', id: one!.id, reply: { ok: true, value: {} } });
    expect(await first).toMatchObject({ ok: true });
    expect(problemOf(await second)).toBe('invalid');
  });

  test('answers what waits when the connection goes, and what is asked without one, and sends neither again', async () => {
    const { link, sockets, socket, connect } = start();
    connect();
    const waiting = link.request('loadChat', { chatId: 'a' });
    socket().end();
    expect(problemOf(await waiting)).toBe('offline');
    expect(problemOf(await link.request('loadChat', { chatId: 'b' }))).toBe('offline');
    await pass(TIMES.again[0]!);
    socket().open();
    expect(sockets).toHaveLength(2);
    expect(socket().sent.map(({ type }) => type)).toEqual(['hello']);
  });

  test('comes back with growing pauses, and asks for what came since', async () => {
    const { sockets, socket, connect } = start();
    connect();
    socket().say({ type: 'change', seq: 12, change: { type: 'chat-removed', chatId: 'a' } });
    socket().end();
    for (const [tries, wait] of [...TIMES.again, TIMES.again.at(-1)!].entries()) {
      await pass(wait - 1);
      expect(sockets).toHaveLength(tries + 1);
      await pass(1);
      expect(sockets).toHaveLength(tries + 2);
      socket().open();
      expect(socket().sent[0]).toMatchObject({ since: 12 });
      socket().end();
    }
  });

  test('gives up on a connection that says nothing any more', async () => {
    const { sockets, socket, connect, offline } = start();
    connect();
    const first = socket();
    await pass(TIMES.ping);
    expect(first.sent.at(-1)).toEqual({ type: 'ping' });
    first.say({ type: 'pong' });
    await pass(TIMES.silence);
    expect(first.isClosed).toBe(false); // It answered, and the next question is not overdue yet.
    await pass(TIMES.ping + TIMES.silence);
    expect(first.isClosed).toBe(true);
    expect(offline()).toEqual([null]);
    await pass(TIMES.again[0]!);
    expect(sockets).toHaveLength(2);
  });

  test('gives up on a try that never gets a welcome', async () => {
    const { socket } = start();
    const first = socket();
    first.open();
    await pass(TIMES.welcome);
    expect(first.isClosed).toBe(true);
  });

  test('does not wait when the page is back in view or the network returned', async () => {
    const { link, sockets, socket, connect } = start();
    connect();
    link.retry();
    expect(socket().sent.at(-1)).toEqual({ type: 'ping' });
    await pass(TIMES.soon);
    expect(socket().isClosed).toBe(true); // No answer: it was dead.
    link.retry(); // In the pause before the next try.
    expect(sockets).toHaveLength(2);
    link.retry(); // That try is young.
    expect(sockets).toHaveLength(2);
    await pass(TIMES.stale);
    link.retry(); // It hangs on the network that is gone.
    expect(sockets).toHaveLength(3);
  });

  test('tells once that the device was removed, and tries no more', async () => {
    const { sockets, socket, connect, removed } = start();
    connect();
    socket().refuse('not-paired');
    await pass(TIMES.welcome);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
  });

  test('asks whether it is still paired when it is turned away before a welcome', async () => {
    for (const [isPaired, isGone] of [[false, true], [true, false], [null, false]] as const) {
      const { socket, removed } = start({ isPaired });
      socket().end();
      await pass(0);
      expect(removed).toHaveBeenCalledTimes(isGone ? 1 : 0);
    }
  });

  test('loads the page again for another build, and says so when that would not help', async () => {
    const loads = start();
    loads.socket().refuse('page-outdated');
    await pass(TIMES.welcome);
    expect(loads.reload).toHaveBeenCalledTimes(1);
    expect(loads.offline()).toEqual([]);
    expect(loads.sockets).toHaveLength(1);

    for (const [reloads, code] of [['waits', 'page-outdated'], ['tried', 'other-version']] as const) {
      const stays = start({ reloads });
      stays.socket().refuse('page-outdated');
      await pass(TIMES.welcome);
      stays.link.retry();
      expect(stays.offline()).toEqual([code]);
      expect(stays.sockets).toHaveLength(1);
    }
  });

  test('keeps saying that remote use is off while nobody answers, and looks now and then', async () => {
    const { sockets, socket, connect, offline } = start();
    connect();
    socket().refuse('remote-off');
    await pass(TIMES.later);
    socket().end();
    expect(offline()).toEqual(['remote-off', 'remote-off']);
    await pass(TIMES.later - 1);
    expect(sockets).toHaveLength(2);
    await pass(1);
    connect(); // On again.
    socket().end();
    expect(offline().at(-1)).toBe(null);
  });

  test('asks for everything again after a message that it cannot read', async () => {
    const { socket, connect } = start();
    connect();
    socket().say({ type: 'change', seq: 12, change: { type: 'chat-removed', chatId: 'a' } });
    socket().say({ type: 'something new' });
    await pass(TIMES.again[0]!);
    socket().open();
    expect(socket().sent[0]).toMatchObject({ since: null });
  });
});
