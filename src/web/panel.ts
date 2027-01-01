import type { PanelAnswer, PanelLook, Problem } from '../protocol/index.ts';
import type { FrameStart, FromPanel, ToPanel } from './panel-messages.ts';

// The first script of a panel of a plugin in the browser of another device: the engine puts it before everything else in
// each of its pages (`src/engine/remote/panels.ts`). It is there what `src/app/panels/preload.ts` is on the computer
// itself: it gives the panel `window.puffin`, and talks with the page around the frame. It is a classic script that
// shares its world with the scripts of the plugin, so all of it stays inside this function, and what it needs later it
// takes hold of now. Only types may be imported: the build makes one file of this that runs by itself.
//
// What it takes away here is a help, not a wall: the sandbox and the policy of the frame are that, and the page around it
// trusts nothing that comes from in here (`panels.ts`).

(() => {
  'use strict';
  const MOST_CALLS = 50;

  // The plugin can put its own in place of anything on a prototype, and would then be handed what is used through it,
  // such as the event of a message, which leads to the port. So each of these is taken hold of before it runs.
  const { apply } = Reflect;
  const getterOf = <T>(type: { prototype: object }, name: string) => {
    const { get } = Object.getOwnPropertyDescriptor(type.prototype, name) as { get: (this: void) => unknown };
    return (of: object) => apply(get, of, []) as T;
  };
  const methodOf = (type: { prototype: object }, name: string) => {
    const method = Object.getOwnPropertyDescriptor(type.prototype, name)!.value as (...given: unknown[]) => unknown;
    return (of: object, ...given: unknown[]) => apply(method, of, given);
  };
  const dataOf = getterOf<unknown>(MessageEvent, 'data');
  const keyOf = getterOf<string>(KeyboardEvent, 'key');
  const codeOf = getterOf<string>(KeyboardEvent, 'code');
  const isRepeat = getterOf<boolean>(KeyboardEvent, 'repeat');
  const [hasShift, hasControl, hasOption, hasCommand] = (['shiftKey', 'ctrlKey', 'altKey', 'metaKey'] as const).map((name) => getterOf<boolean>(KeyboardEvent, name)) as [(event: Event) => boolean, (event: Event) => boolean, (event: Event) => boolean, (event: Event) => boolean];
  const keepFrom = methodOf(Event, 'stopImmediatePropagation');
  const prevent = methodOf(Event, 'preventDefault');
  const { value: toLowerCase } = Object.getOwnPropertyDescriptor(String.prototype, 'toLowerCase') as { value: (this: string) => string };
  const lower = (text: string) => apply<string, [], string>(toLowerCase, text, []);
  const hasFocus = document.hasFocus.bind(document);

  let start: FrameStart = { look: null, taken: [] };
  try {
    start = JSON.parse(window.name) as FrameStart;
  } catch {
    // The frame loaded itself again. The page around it ends it.
  }
  window.name = '';

  const channel = new MessageChannel();
  const port = channel.port1;
  const post = port.postMessage.bind(port);
  const say = (message: FromPanel) => post(message);
  window.parent.postMessage({ puffin: 'panel' }, '*', [channel.port2]);

  // Before anything of the plugin, so that it hears of them first and nothing takes these listeners away.

  let taken = start.taken;
  const isTaken = (event: KeyboardEvent) => {
    const key = lower(keyOf(event));
    return taken.some((one) => (lower(one.key) === key || (hasOption(event) && one.code === codeOf(event))) && one.shift === hasShift(event) && one.control === hasControl(event) && one.option === hasOption(event) && one.command === hasCommand(event));
  };

  addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    if (isTaken(event)) {
      prevent(event);
      keepFrom(event);
      if (!isRepeat(event)) say({ type: 'key', key: keyOf(event), code: codeOf(event), shift: hasShift(event), control: hasControl(event), option: hasOption(event), command: hasCommand(event) });
      return;
    }
    // The browser copies what is chosen. The plugin does not hear of it, so that it cannot choose something else first.
    const key = lower(keyOf(event));
    if ((hasCommand(event) || hasControl(event)) && (key === 'c' || key === 'x')) return void keepFrom(event);
    if (!isRepeat(event)) say({ type: 'used' }); // One that is held down is one key.
  }, true);
  addEventListener('pointerdown', (event) => {
    if (!event.isTrusted) return;
    say({ type: 'used' });
    say({ type: 'pointer' });
  }, true);

  // A script may write to the clipboard after a click, and could swap a command that the user copied. Nothing here can
  // ask for that, so what is left of these events is the user's own copy, which the browser carries out. The plugin
  // does not hear of it, and so puts nothing else there.
  const { value: command } = Object.getOwnPropertyDescriptor(Document.prototype, 'execCommand') as { value: (this: Document, name: string, ui?: boolean, value?: string) => boolean };
  Object.defineProperty(Document.prototype, 'execCommand', {
    value(this: Document, name: string, ui?: boolean, value?: string) {
      const text = `${name}`; // Once: it can be an object that says something else the second time.
      const asked = lower(text);
      return asked === 'copy' || asked === 'cut' ? false : apply(command, this, [text, ui, value]);
    },
  });
  for (const type of ['copy', 'cut', 'beforecopy', 'beforecut']) {
    addEventListener(type, (event) => void keepFrom(event), true);
  }
  for (const name of ['open', 'write', 'writeln']) Reflect.deleteProperty(Document.prototype, name);
  // WebKit does not hold this to the policy of the page, and it is a way out.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport']) Object.defineProperty(window, name, { value: undefined });

  // A frame can ask for the keyboard while the user types in Puffin. The page takes it back, and takes away a panel
  // that goes on with that. So what asks for it without meaning harm does nothing while the user is elsewhere.
  Object.defineProperty(window, 'focus', { value: () => {} });
  for (const [type, name] of [[HTMLElement, 'focus'], [SVGElement, 'focus'], [HTMLInputElement, 'select'], [HTMLTextAreaElement, 'select']] as const) {
    const own = (type.prototype as unknown as Record<string, (...given: unknown[]) => void>)[name]!;
    Object.defineProperty(type.prototype, name, {
      configurable: true,
      writable: true,
      value(this: Element, ...given: unknown[]) {
        if (hasFocus()) apply(own, this, given);
      },
    });
  }

  // A frame in the panel would be a world without this script, with all that was taken away above.
  const FRAMES = 'iframe, frame, object, embed';
  const watcher = new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(FRAMES)) node.remove();
        else for (const one of node.querySelectorAll(FRAMES)) one.remove();
      }
    }
  });
  const observe = methodOf(MutationObserver, 'observe');
  const guard = (root: Node) => void observe(watcher, root, { childList: true, subtree: true });
  guard(document);
  const { value: attach } = Object.getOwnPropertyDescriptor(Element.prototype, 'attachShadow') as { value: (this: Element, init: ShadowRootInit) => ShadowRoot };
  Element.prototype.attachShadow = function (init) {
    const root = apply<Element, [ShadowRootInit], ShadowRoot>(attach, this, [init]);
    guard(root);
    return root;
  };

  // The look of Puffin: on the page before anything of it is drawn, and again at every change.

  let look: PanelLook | null = null;
  let fonts: FontFace[] = [];
  let shown = '';
  function show(next: PanelLook | null) {
    look = next;
    const root = document.documentElement;
    if (!look || !root) return;
    for (const [token, value] of Object.entries(look.tokens)) root.style.setProperty(`--${token}`, value);
    root.style.colorScheme = look.isDark ? 'dark' : 'light';
    const made = JSON.stringify(look.fonts);
    if (made !== shown) {
      shown = made;
      for (const one of fonts) document.fonts.delete(one);
      fonts = look.fonts.map(({ name, data, weight }) => new FontFace(name, Uint8Array.from(atob(data), (one) => one.charCodeAt(0)), { weight }));
      for (const one of fonts) document.fonts.add(one);
    }
    document.dispatchEvent(new Event('puffin-look'));
  }
  show(start.look);

  // Questions, and what it follows.

  let lastId = 0;
  const waiting = new Map<number, (reply: PanelAnswer) => void>();
  const followed = new Map<number, { onValue: (value: unknown) => void; onEnd: (problem: Problem) => void }>();
  const refused = (code: string, message: string): PanelAnswer => ({ ok: false, problem: { code, message, fix: 'Its author has to repair this.' } as Problem });

  const ask = (question: (id: number) => FromPanel): Promise<PanelAnswer> => {
    // Here too, so that a flood stays in the frame.
    if (waiting.size >= MOST_CALLS) return Promise.resolve(refused('busy', 'This plugin asks too much at once.'));
    const id = ++lastId;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      try {
        say(question(id));
      } catch {
        waiting.delete(id);
        resolve(refused('invalid', 'This cannot be sent to Puffin.'));
      }
    });
  };

  port.onmessage = (event) => {
    const message = dataOf(event) as ToPanel;
    switch (message.type) {
      case 'there':
        return say({ type: 'here', count: message.count });
      case 'look':
        return show(message.look);
      case 'keys':
        taken = message.taken;
        return;
      case 'answer':
        waiting.get(message.id)?.(message.reply);
        waiting.delete(message.id);
        return;
      case 'value':
        return followed.get(message.number)?.onValue(message.value);
      case 'over': {
        const one = followed.get(message.number);
        followed.delete(message.number);
        return one?.onEnd(message.problem);
      }
    }
  };

  let count = 0;
  Object.defineProperty(window, 'puffin', {
    enumerable: true,
    value: Object.freeze({
      /** The path of an icon by its name, for an SVG with the box "0 -960 960 960". Null when there is none. */
      icon: (name: string, isFilled = false) => (look && Object.hasOwn(look.icons, name) ? look.icons[name]![isFilled ? 1 : 0] : null),
      /** Never throws: `{ ok: true, value }` or `{ ok: false, problem }`. */
      call: (pluginId: string, name: string, params: unknown = {}) => ask((id) => ({ type: 'call', id, pluginId: String(pluginId), name: String(name), params })),
      /** Returns what ends it. `onEnd` hears why it ended by itself, or could not begin. */
      watch: (pluginId: string, topic: string, params: unknown, onValue: (value: unknown) => void, onEnd: (problem: Problem) => void = () => {}) => {
        const number = ++count;
        followed.set(number, { onValue, onEnd });
        void ask((id) => ({ type: 'watch', id, number, pluginId: String(pluginId), topic: String(topic), params })).then((reply) => {
          if (!reply.ok && followed.delete(number)) onEnd(reply.problem);
        });
        return () => {
          if (followed.delete(number)) say({ type: 'unwatch', number });
        };
      },
    }),
  });
})();
