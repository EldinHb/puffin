import { CORE, MOST_ASKED, MOST_CALLS, MOST_FOLLOWED, PRODUCT, ProblemError, sendsAsUser, toProblem, type BridgeEvent, type Key, type Method, type PanelAnswer, type PanelEvent, type PanelLook, type PanelMethod, type PanelParams, type PanelReply, type PanelResult, type Params, type Problem, type Reply } from '../protocol/index.ts';
import type { FrameStart, FromPanel, ToPanel } from './panel-messages.ts';

// The panels of plugins in a page from another device: what the app does with views on the computer of the engine
// (`src/app/panels`), this does with a sandboxed frame in the page. The frame runs the code of the plugin, so nothing
// that it says is trusted. The script in it (`panel.ts`) is the only one with its port, and shares its world with the
// plugin all the same. The design is in docs/remote.md.

/** How often it is asked whether it is still there, in milliseconds, and how many times without an answer it gets. */
const ASK = 1000;
const MISSES = 5;
/** The same before its first answer, while its files come over the network. */
const FIRST_MISSES = 20;
/** After a click or key in it, in milliseconds. As on the computer. */
const USED = 5000;
/** How often it can take the keyboard while the user types elsewhere, before it is taken away. */
const STEALS = 3;

const FIELD = 'textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button], [type=submit], [type=reset], [type=color]), [contenteditable]:not([contenteditable=false])';
const isField = (element: EventTarget | Element | null): element is HTMLElement => element instanceof HTMLElement && element.matches(FIELD);

const NO_ANSWER = `This panel did not answer any more, so ${PRODUCT} ended it.`;
const AGAIN = `This panel loaded itself again, so ${PRODUCT} ended it.`;
const STOLE = `This panel kept taking the keyboard while you typed, so ${PRODUCT} took it away.`;

interface One {
  id: string;
  pluginId: string;
  frame: HTMLIFrameElement;
  /** Where it is in the page. Null until the interface says. */
  element: HTMLElement | null;
  port: MessagePort | null;
  about: string | null;
  text: string | null;
  loads: number;
  /** The user went to it with the mouse or a finger, so a field that has the focus does not keep it shut. */
  isReached: boolean;
  isDressed: boolean;
  steals: number;
  asked: number;
  answered: number;
  /** Clicks and keys that its script reported, and when the last one was. */
  used: number;
  usedAt: number;
  /** The one for which it sent something already. */
  sentFor: number;
  calls: number;
  /** The `watchId` of each thing that it follows, by the number that its script gave. */
  followed: Map<number, string>;
  stop(): void;
}

type Request = <M extends Method>(method: M, params: Params<M>) => Promise<Reply<M>>;

export function makePanels(request: Request) {
  const panels = new Map<string, One>();
  let tell: (event: PanelEvent) => void = () => {};
  let look: PanelLook | null = null;
  let taken: Key[] = [];
  let asking: ReturnType<typeof setInterval> | undefined;
  /** The field of Puffin that had the focus last. */
  let field: HTMLElement | null = null;
  /**
   * The panel that the user brought the keyboard to, with a click, a finger or Enter, with nothing done elsewhere since.
   * Only it can do what needs the user: a panel can also take the focus for itself, right after they clicked something else.
   */
  let current: One | null = null;
  /**
   * The browser says that the user just did something, not where. So a click that was made in a panel counts no more
   * once the user did something elsewhere.
   */
  const goTo = (one: One | null) => {
    if (current && current !== one) current.usedAt = -Infinity;
    current = one;
  };

  const post = (one: One, message: ToPanel) => one.port?.postMessage(message);
  const hasFocus = (one: One) => document.activeElement === one.frame;

  const lookOf = (one: One): PanelLook | null => {
    if (!look || !one.isDressed || !look.other) return look;
    return { ...look, isDark: !look.isDark, tokens: { ...look.tokens, ...look.other } };
  };
  const dress = (one: One) => {
    const now = lookOf(one);
    if (!now) return;
    // Otherwise the browser paints a canvas of its own behind a frame whose mode is not that of the page.
    one.frame.style.colorScheme = now.isDark ? 'dark' : 'light';
    post(one, { type: 'look', look: now });
  };

  /** While the user types in Puffin, a panel gets no keys and no click, unless the user goes to it. */
  const guard = () => {
    const isTyping = isField(document.activeElement);
    for (const one of panels.values()) one.frame.inert = isTyping && !one.isReached;
  };

  /**
   * `inert` keeps the pointer and the Tab key out, but not a script in the frame that asks for the focus: Chromium lets
   * it after the user was in the frame once, and WebKit always. Both say that the field lost it, and it gets it back.
   */
  function moved(from: HTMLElement | null) {
    const thief = [...panels.values()].find((one) => one.frame.inert && hasFocus(one));
    if (!thief || !from?.isConnected) return guard();
    from.focus({ preventScroll: true });
    if (++thief.steals >= STEALS) end(thief, STOLE);
  }

  // A click or key in our own page. What happens in a frame stays there, and its script reports it.
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, (event) => event.isTrusted && goTo(null), true);
  document.addEventListener('focusin', ({ target }) => {
    if (!isField(target)) return;
    goTo(null);
    if (target !== field) for (const one of panels.values()) one.isReached = false;
    field = target;
    guard();
  }, true);
  document.addEventListener('focusout', ({ target }) => {
    const from = isField(target) ? target : null;
    setTimeout(() => moved(from)); // Once the focus is where it went.
  }, true);
  document.addEventListener('visibilitychange', () => {
    // A page that was not in view asked and heard late. It begins to count again.
    if (document.visibilityState === 'visible') for (const one of panels.values()) one.asked = one.answered;
  });

  function ask() {
    if (document.visibilityState !== 'visible') return;
    for (const one of panels.values()) {
      if (!one.element) continue;
      if (one.asked - one.answered >= (one.answered ? MISSES : FIRST_MISSES)) end(one, NO_ANSWER);
      else {
        one.asked++;
        post(one, { type: 'there', count: one.asked });
      }
    }
  }

  function close(panelId: string) {
    const one = panels.get(panelId);
    if (!one) return;
    panels.delete(panelId);
    if (current === one) current = null;
    one.stop();
    one.port?.close();
    one.frame.remove();
    if (!panels.size) {
      clearInterval(asking);
      asking = undefined;
    }
    void request('closeFarPanel', { panelId }); // Without a connection it is gone there already.
  }

  function end(one: One, message: string) {
    close(one.id);
    const problem: Problem = { code: 'command-failed', message, fix: 'Open it again, or turn the plugin off.' };
    tell({ type: 'ended', panelId: one.id, problem });
  }

  async function copy(one: One, text: string) {
    const about = { panelId: one.id, pluginId: one.pluginId };
    try {
      await navigator.clipboard.writeText(text);
      tell({ type: 'copied', ...about });
    } catch {
      // The click was in the frame, and some browsers only take one in our own page.
      if (panels.get(one.id) === one) tell({ type: 'to-copy', ...about, text });
    }
  }

  async function call(one: One, pluginId: string, name: string, params: unknown): Promise<unknown> {
    const core = pluginId === CORE ? name : null;
    // The last two are the browser's own word: where the focus is, and that the user just did something.
    const isThere = () => current === one && hasFocus(one) && (navigator.userActivation?.isActive ?? false);
    const isFresh = () => one.used > 0 && performance.now() - one.usedAt <= USED;
    // Before it is asked, and again when the answer is there: the user can have gone elsewhere meanwhile.
    const check = () => {
      if (core === 'draft' && !isThere()) throw new ProblemError('no-access', 'A plugin can only put text in your reply box while you use its panel.');
      if (core === 'copy' && !(isThere() && isFresh())) throw new ProblemError('no-access', 'A plugin can only copy something right after you clicked or typed in its panel.');
    };
    check();
    if (core === 'ask' && !isThere()) throw new ProblemError('no-access', 'A plugin can only ask an agent while you use its panel.');
    const byUser = (core === 'ask' || (core === 'fetch' && sendsAsUser((params ?? {})))) && isThere() && isFresh() && one.sentFor !== one.used;
    if (byUser) one.sentFor = one.used;
    const reply = await request('callPlugin', { pluginId, name, params, panelId: one.id, ...(byUser && { byUser }) });
    if (!reply.ok) throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
    const { value } = reply.value;
    // A panel that was closed meanwhile does nothing on the screen any more.
    if ((core === 'copy' || core === 'draft' || core === 'notify') && panels.get(one.id) !== one) throw new ProblemError('not-found', 'This panel was closed.');
    check();
    if (core === 'copy') await copy(one, (params as { text: string }).text);
    if (core === 'draft') tell({ type: 'draft', panelId: one.id, pluginId: one.pluginId, ...(params as { chatId: string | null; text: string }) });
    if (core === 'notify') tell({ type: 'notice', panelId: one.id, pluginId: one.pluginId, ...(params as { text: string }) });
    return core === 'about' ? { ...(value as object), about: one.about, text: one.text } : value;
  }

  async function follow(one: One, number: number, pluginId: string, topic: string, params: unknown) {
    if (one.followed.size >= MOST_FOLLOWED || one.followed.has(number)) throw new ProblemError('busy', 'This plugin follows too much at once.', 'Its author has to repair this.');
    const watchId = crypto.randomUUID();
    one.followed.set(number, watchId);
    const reply = await request('watchPlugin', { watchId, pluginId, topic, params, panelId: one.id });
    if (!reply.ok) {
      one.followed.delete(number);
      throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
    }
    if (one.followed.get(number) !== watchId) void request('unwatchPlugin', { watchId }); // It ended while it was starting.
    return null;
  }

  async function answer(one: One, id: number, question: unknown[], work: () => Promise<unknown>) {
    let reply: PanelAnswer;
    const isTooMany = ++one.calls > MOST_CALLS;
    try {
      if (isTooMany) throw new ProblemError('busy', 'This plugin asks too much at once.', 'Its author has to repair this.');
      if (JSON.stringify(question).length > MOST_ASKED) throw new ProblemError('invalid', 'This is too much for one question.');
      reply = { ok: true, value: await work() };
    } catch (error) {
      reply = { ok: false, problem: toProblem(error) };
    } finally {
      one.calls--;
    }
    post(one, { type: 'answer', id, reply });
  }

  /** One message of the script in the frame, which can be anything that the plugin made up. */
  function hear(one: One, message: FromPanel) {
    if (panels.get(one.id) !== one || typeof message !== 'object' || !message) return;
    switch (message.type) {
      case 'here':
        if (typeof message.count === 'number' && message.count <= one.asked) one.answered = Math.max(one.answered, message.count);
        return;
      case 'used':
        if (one.frame.inert) return; // The user is typing in Puffin.
        one.used++;
        one.usedAt = performance.now();
        return;
      case 'pointer':
        if (one.frame.inert) return;
        goTo(one);
        tell({ type: 'focused', panelId: one.id });
        return;
      case 'key': {
        const { key, code, shift, control, option, command } = message;
        // Only the keys of the window, and only from where the user is.
        const isOurs = hasFocus(one) && taken.some((own) => own.shift === shift && own.control === control && own.option === option && own.command === command && (own.key.toLowerCase() === String(key).toLowerCase() || (option && own.code === code)));
        if (!isOurs) return;
        goTo(null); // It goes to the window, as on the computer.
        tell({ type: 'key', panelId: one.id, key, code, shift, control, option, command });
        return;
      }
      case 'call': {
        const { id, pluginId, name, params } = message;
        if (typeof pluginId !== 'string' || typeof name !== 'string') return;
        void answer(one, id, [pluginId, name, params], () => call(one, pluginId, name, params));
        return;
      }
      case 'watch': {
        const { id, number, pluginId, topic, params } = message;
        if (typeof number !== 'number' || typeof pluginId !== 'string' || typeof topic !== 'string') return;
        void answer(one, id, [pluginId, topic, params], () => follow(one, number, pluginId, topic, params));
        return;
      }
      case 'unwatch': {
        const watchId = one.followed.get(message.number);
        one.followed.delete(message.number);
        if (watchId) void request('unwatchPlugin', { watchId });
      }
    }
  }

  // The hello of a frame, with its port. Only the first one of the window of exactly that frame counts.
  addEventListener('message', ({ source, origin, data, ports }) => {
    const one = [...panels.values()].find(({ frame }) => frame.contentWindow === source);
    const port = ports[0];
    if (!one || one.port || origin !== 'null' || !port || (data as { puffin?: unknown } | null)?.puffin !== 'panel') return;
    one.port = port;
    port.onmessage = ({ data }) => hear(one, data as FromPanel);
  });

  /** What the user does over it with a mouse or a finger. An inert frame hears nothing, so this is its place. */
  function reachable(one: One, element: HTMLElement): () => void {
    let at: string | null = null;
    const reach = () => {
      one.isReached = true;
      one.frame.inert = false;
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      // A page that moves under a mouse that rests says so too. Only another place on the screen is a move.
      const now = `${event.screenX} ${event.screenY}`;
      if (at !== null && at !== now) reach();
      at = now;
    };
    const onUp = (event: PointerEvent) => {
      if (event.isTrusted && event.pointerType === 'touch') reach();
    };
    const onLeave = () => {
      at = null;
      one.isReached = false;
      guard();
    };
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onUp);
    element.addEventListener('pointerleave', onLeave);
    return () => {
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', onUp);
      element.removeEventListener('pointerleave', onLeave);
    };
  }

  async function open({ pluginId, hash, file, projectId, chatId, about = null, text = null }: PanelParams<'open'>): Promise<PanelReply<'open'>> {
    const reply = await request('openFarPanel', { pluginId, hash, file, projectId, chatId });
    if (!reply.ok) return reply;
    const { panelId, path } = reply.value;
    const frame = document.createElement('iframe');
    frame.className = 'farpanel';
    // No origin, no storage, and nothing that the browser asks the user about.
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('allow', '');
    frame.referrerPolicy = 'no-referrer';
    frame.tabIndex = -1; // Enter goes into it, from its place, as on the computer.
    frame.src = path;
    const one: One = { id: panelId, pluginId, frame, element: null, port: null, about, text, loads: 0, isReached: false, isDressed: false, steals: 0, asked: 0, answered: 0, used: 0, usedAt: 0, sentFor: 0, calls: 0, followed: new Map(), stop: () => {} };
    frame.addEventListener('load', () => {
      // Its first page said hello. Another one would have no port of ours, and could claim anything.
      if (++one.loads > 1) end(one, AGAIN);
    });
    panels.set(panelId, one);
    asking ??= setInterval(ask, ASK);
    return { ok: true, value: { panelId } };
  }

  const handlers: { [M in PanelMethod]: (params: PanelParams<M>) => PanelResult<M> } = {
    open: () => ({ panelId: '' }), // Asks the engine, so it is on its own.
    // The frame is in its place in the page, so all that is left is whether it shows.
    place: ({ panelId, at }) => (panels.get(panelId)?.frame.classList.toggle('away', at === null), {}),
    focus: ({ panelId }) => {
      const one = panels.get(panelId);
      if (!one) return {};
      one.isReached = true;
      one.frame.inert = false;
      one.frame.focus({ preventScroll: true });
      goTo(one);
      return {};
    },
    keys: (given) => {
      taken = given.taken;
      for (const one of panels.values()) post(one, { type: 'keys', taken });
      return {};
    },
    look: (given) => {
      look = given;
      for (const one of panels.values()) dress(one);
      return {};
    },
    dress: ({ panelId, isOther }) => {
      const one = panels.get(panelId);
      if (!one) return {};
      one.isDressed = isOther;
      dress(one);
      return {};
    },
    // An element of the page needs no picture in its place while something lies over it.
    still: () => ({ picture: null }),
    close: ({ panelId }) => (close(panelId), {}),
  };

  return {
    ask<M extends PanelMethod>(method: M, params: PanelParams<M>): Promise<PanelReply<M>> {
      if (method === 'open') return open(params as PanelParams<'open'>) as Promise<PanelReply<M>>;
      return Promise.resolve({ ok: true, value: (handlers[method] as (params: unknown) => PanelResult<M>)(params) });
    },
    on(listener: (event: PanelEvent) => void) {
      tell = listener;
    },
    /** Puts an opened panel in its place. It stays in that element: a frame that moves in the page loads again. */
    hold: (panelId: string, element: HTMLElement, name: string) => {
      const one = panels.get(panelId);
      if (!one || one.element) return;
      one.element = element;
      one.stop = reachable(one, element);
      const start: FrameStart = { look: lookOf(one), taken };
      one.frame.name = JSON.stringify(start);
      one.frame.title = name;
      if (start.look) one.frame.style.colorScheme = start.look.isDark ? 'dark' : 'light';
      element.append(one.frame);
      guard();
    },
    /** Whether this message of the engine is for a panel, and then the interface does not need it. */
    hear(event: BridgeEvent): boolean {
      if (event.type !== 'plugin' && event.type !== 'plugin-ended') return false;
      for (const one of panels.values()) {
        for (const [number, watchId] of one.followed) {
          if (watchId !== event.watchId) continue;
          if (event.type === 'plugin') post(one, { type: 'value', number, value: event.value });
          else {
            one.followed.delete(number);
            post(one, { type: 'over', number, problem: event.problem });
          }
          return true;
        }
      }
      return false;
    },
  };
}
