import { EngineMessage, PROTOCOL_VERSION, type BridgeEvent, type ClientMessage, type Method, type Params, type Problem, type Reply } from '../protocol/index.ts';

// The connection of a page from another device to the engine, over its WebSocket. It comes back by itself. Unlike a
// socket on one computer, this one can die without a word: a phone changes networks, or freezes the page. So the page
// asks whether the other side is still there, and gives up on a connection that stays silent.

/** In milliseconds. */
export const TIMES = {
  /** Between the tries, the last one for all that follow. */
  again: [1000, 2000, 4000, 8000, 15_000],
  /** When something said that it is of no use to hurry, such as that remote use is off. */
  later: 15_000,
  /** From the start of a try to the welcome. A snapshot can be large and the line slow. */
  welcome: 60_000,
  /** How often the page asks, and how long it waits for any sign of life after that. */
  ping: 15_000,
  silence: 20_000,
  /** The same when the page was away, or the network changed: then the answer is wanted now. */
  soon: 5000,
  /** A try that began this long ago gives way to a new one then. It can hang on a network that is gone. */
  stale: 15_000,
};

export interface Socket {
  send(text: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
}

export interface LinkOptions {
  /** What the page was made with. The engine refuses another. */
  build: string;
  /** What the user calls the computer of the engine. */
  mac: string;
  open(): Socket;
  /** False when the browser is another device by now, by another tab. This page would go on under its name, and send what was written as the one before. */
  isSame(): boolean;
  /** A page cannot see why a WebSocket was refused, so it asks over HTTP whether it is still paired. Null when nobody answers. */
  isPaired(): Promise<boolean | null>;
  /** This device was removed. Nothing is tried after it. */
  removed: () => void;
  /** The engine is of another build. The page is loaded again now, or not now because of what would be lost, or not at all because it was tried. */
  reload: () => 'loading' | 'waits' | 'tried';
}

const OFFLINE: Problem = {
  code: 'offline',
  message: 'There is no connection to the engine.',
  fix: 'Puffin reconnects by itself. Check whether this went through, then try again.',
};

const ONLY_READS = /^(load|list|search|read|watchPlugin$)/;

export function makeLink(options: LinkOptions) {
  const waiting = new Map<number, (reply: Reply<never>) => void>();
  let listener: (event: BridgeEvent) => void = () => {};
  let socket: Socket | null = null;
  let online = false;
  /** The number of the last change this page has seen. */
  let seq: number | null = null;
  let lastRequest = 0;
  let tries = 0;
  let began = 0;
  /** Remote use was turned off there. The tries after that hear nothing, and that is still why. */
  let off: Problem | null = null;
  /** Nothing is tried any more. */
  let isOver = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** Ends a connection that says nothing for too long. */
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;

  const write = (message: ClientMessage) => {
    try {
      socket?.send(JSON.stringify(message));
    } catch {
      drop(null);
    }
  };

  /** Lets go of the connection, at once also when it is dead: its own `close` can take minutes then. */
  function leave() {
    clearTimeout(deadline);
    clearInterval(beat);
    deadline = undefined;
    online = false;
    const gone = socket;
    socket = null;
    if (gone) {
      gone.onopen = gone.onmessage = gone.onclose = null;
      gone.close();
    }
    for (const answer of [...waiting.values()]) answer({ ok: false, problem: OFFLINE });
    waiting.clear();
  }

  function drop(problem: Problem | null, wait = TIMES.again[Math.min(tries, TIMES.again.length - 1)]!) {
    leave();
    if (isOver) return;
    tries++;
    if (problem?.code === 'remote-off') off = problem;
    listener({ type: 'offline', problem: problem ?? off });
    clearTimeout(again);
    again = setTimeout(connect, off ? TIMES.later : wait);
  }

  /** Gives up unless something comes from the other side within this time. */
  function expect(wait: number) {
    clearTimeout(deadline);
    deadline = setTimeout(() => drop(null), wait);
  }

  function connect() {
    clearTimeout(again);
    again = undefined;
    if (isOver || socket) return;
    if (!options.isSame()) return end(options.removed);
    let one: Socket;
    try {
      one = options.open();
    } catch {
      return drop(null);
    }
    socket = one;
    began = Date.now();
    expect(TIMES.welcome);
    one.onopen = () => write({ type: 'hello', protocol: PROTOCOL_VERSION, build: options.build, since: seq });
    one.onmessage = ({ data }) => receive(data);
    one.onclose = () => {
      const wasOnline = online;
      drop(null);
      // Refused before it was a WebSocket, so nothing said why. A removed device hears it here.
      if (!wasOnline) void options.isPaired().then((is) => is === false && end(options.removed));
    };
  }

  /** For good. */
  function end(then: () => void) {
    if (isOver) return;
    isOver = true;
    clearTimeout(again);
    leave();
    then();
  }

  function receive(data: unknown) {
    const message = typeof data === 'string' ? EngineMessage.safeParse(json(data)).data : undefined;
    if (!message) {
      seq = null; // What it said cannot be followed, so the next welcome has to bring everything.
      return drop(null);
    }
    if (online) {
      clearTimeout(deadline);
      deadline = undefined;
    }
    switch (message.type) {
      case 'reply':
        waiting.get(message.id)?.(message.reply as Reply<never>);
        waiting.delete(message.id);
        return;
      case 'pong':
        return;
      case 'refused':
        return refused(message.problem);
      case 'welcome':
        online = true;
        off = null;
        tries = 0;
        if (message.snapshot) seq = message.seq;
        clearTimeout(deadline);
        deadline = undefined;
        clearInterval(beat);
        beat = setInterval(() => deadline === undefined && ping(TIMES.silence), TIMES.ping);
        break;
      case 'change':
        seq = message.seq;
        break;
    }
    listener(message);
  }

  function refused(problem: Problem) {
    if (problem.code === 'not-paired') return end(options.removed);
    if (problem.code !== 'page-outdated' && problem.code !== 'other-version') return drop(problem, problem.code === 'data-damaged' ? undefined : TIMES.later);
    const how = options.reload();
    if (how === 'loading') return end(() => {});
    const said: Problem =
      how === 'waits'
        ? { code: 'page-outdated', message: `${options.mac} has a newer Puffin.`, fix: 'Load this page again. What you typed stays.' }
        : { code: 'other-version', message: `This page does not fit the Puffin on ${options.mac}.`, fix: 'Close it and open it again.' };
    end(() => listener({ type: 'offline', problem: said }));
  }

  function ping(wait: number) {
    expect(wait);
    write({ type: 'ping' });
  }

  return {
    listen(onEvent: (event: BridgeEvent) => void) {
      listener = onEvent;
      seq = null; // This listener knows nothing yet, so it needs a snapshot.
      leave();
      connect();
    },
    request<M extends Method>(method: M, params: Params<M>): Promise<Reply<M>> {
      // What was only asked for is not there yet, and comes. What was to be done may have to be done again.
      if (!online) return Promise.resolve({ ok: false, problem: ONLY_READS.test(method) ? { code: 'offline', message: `Comes when ${options.mac} answers.`, fix: null } : OFFLINE });
      return new Promise((resolve) => {
        const id = ++lastRequest;
        waiting.set(id, resolve);
        write({ type: 'request', id, method, params });
      });
    },
    /** The page is in view again, the network is back, or the user asked for it: no time to wait. */
    retry() {
      if (isOver) return;
      if (online) return ping(TIMES.soon);
      tries = 0;
      if (socket && Date.now() - began < TIMES.stale) return; // A try goes on.
      leave();
      connect();
    },
    /** For good, such as when the page goes. */
    close: () => end(() => {}),
  };
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
