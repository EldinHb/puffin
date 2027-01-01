import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Choices, PageField, ProblemError, type PageInput, type PageLine } from '../../protocol/index.ts';
import { isOfClipboard, modifiersOf, pressOf } from './far-keys.ts';
import { IS_MASKED, linesOf, STATES, treeOf } from './outline.ts';
import { drawn, within } from './point.ts';
import type { FarPage, Frame, Pixels } from './viewers.ts';

// A page for somebody far away: what it looks like, and what the user does there. Chromium draws it also when it is on no screen,
// and says so each time that something changed. What a page would show in a window of the system, such as the menu of a list,
// is in no picture and would open on the screen here, so the device shows that itself.

/** Of a JPEG, from 0 to 100. */
const QUALITY = 75;
/** How long the next thing waits for the page to take the one before it, in milliseconds. An alert keeps a page that long. */
const TAKES = 1000;
/** How long the page on the screen here waits to get its own size back, in milliseconds. */
const SHRINKS = 300;
/** How long after something was done there a page can still ask for a file because of it, in milliseconds. */
const ASKS_WITHIN = 6000;
const MOST_LINES = 3000;
const LONGEST_COPY = 1_000_000;

/** With a session it is about a frame that is in another process. */
type Ask = (name: string, params?: object, sessionId?: string) => Promise<unknown>;

/** What it needs of its page. */
export interface FarBody {
  readonly contents: WebContents;
  ask: Ask;
  /** By the id of the frame, those that are in another process. */
  readonly sessions: ReadonlyMap<string, string>;
  /** Somebody here has it on the screen now. */
  isHere(): boolean;
  /** Shows the view or not, as the window wants it. */
  show(): void;
  /** It hears nothing now: it waits for an answer of the user, hangs, or is gone. */
  isDeaf(): boolean;
  isPointing(): boolean;
  /** Of the next so many clicks and keys that Electron tells of, the page knows already. */
  expect(inputs: number): void;
  /** The user does something there now. Said before the page notices it. */
  acted(viewer: string): void;
  /** Whether a question of the page for a file comes here, and opens no dialog. */
  keepFiles(isOn: boolean): void;
  frame(frame: Frame): void;
  /** It gets another size because of something here. */
  resized(): void;
  field(field: PageField | null): void;
}

interface Found {
  objectId: string;
  session: string | undefined;
}

export class FarHand implements FarPage {
  private most: Pixels | null = null;
  private size: (Pixels & { device: string }) | null = null;
  /** That it has now, or gets. Null for its own. */
  private now: (Pixels & { device: string }) | null = null;
  private isCasting = false;
  /** Of these, one at a time: a size and the pictures of it. */
  private casting: Promise<unknown> = Promise.resolve();
  private changes = 0;
  private last: Promise<unknown> = Promise.resolve();
  /** The last one that waits, when another can be added to it. */
  private tail: PageInput | null = null;
  /** The click that goes down showed something to choose, so it does not come up either. */
  private isKept = false;
  private choice: { id: string; found: Found } | null = null;
  private files?: NodeJS.Timeout;
  private readonly asked = new Map<string, { node: number; session: string | undefined }>();
  private readonly numbers = new Map<number, number>();
  private count = 0;

  constructor(private readonly body: FarBody) {
    const { contents } = body;
    contents.debugger.on('message', (_, name, params: object, session?: string) => {
      if (name === 'Page.screencastFrame' && !session) this.came(params as Parameters<FarHand['came']>[0]);
    });
    contents.on('did-navigate', () => {
      this.numbers.clear();
      this.asked.clear();
      this.choice = null;
      if (this.most && !this.isCasting) this.recast(); // There was no document that could be drawn.
      this.look();
    });
  }

  // ---- What it looks like ----

  draw(most: Pixels | null) {
    if (this.most?.width === most?.width && this.most?.height === most?.height) return;
    const isOther = (this.most === null) !== (most === null);
    this.most = most;
    // Without it a page that has no keyboard here shows no caret, and some close what was just opened.
    if (isOther) void this.quiet('Emulation.setFocusEmulationEnabled', { enabled: most !== null });
    if (!most) this.keepFiles(false);
    this.recast();
    if (most) this.look();
  }

  private recast() {
    const mine = ++this.changes;
    this.casting = this.casting.then(async () => {
      if (mine !== this.changes) return; // Another one comes right after.
      if (this.isCasting) await this.quiet('Page.stopScreencast');
      this.isCasting = this.isOld = false;
      if (!this.most) return;
      await within(this.body.ask('Page.startScreencast', { format: 'jpeg', quality: QUALITY, maxWidth: this.most.width, maxHeight: this.most.height })).then(() => (this.isCasting = true), () => {});
    });
  }

  private came({ data, sessionId, metadata: { deviceWidth: width, deviceHeight: height } }: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) {
    void this.quiet('Page.screencastFrameAck', { sessionId }); // At once: what changes while Chromium waits for it can be lost.
    // One of before the page got the size that it has now.
    if (!this.most || this.isOld) return;
    this.body.frame({ picture: `data:image/jpeg;base64,${data}`, width, height, sizedBy: this.now?.device ?? null });
    this.look();
  }

  private isChanging = false;
  /** What is drawn now still has the size of before. */
  private isOld = false;

  /** On the screen here nobody may see it now, because it has the size of another device. */
  get isAway() {
    return this.now !== null || this.isChanging;
  }

  resize(size: (Pixels & { device: string }) | null): boolean {
    this.size = size;
    return this.settle();
  }

  /** Something changed on the screen here. With `isOther` the place of the page there has another size. */
  here(isOther: boolean) {
    const isResized = this.settle();
    if (!this.most || !(isResized || (isOther && this.now === null))) return;
    this.body.resized();
    if (isResized) return;
    this.isOld = true;
    this.recast();
  }

  /** The screen here goes before any other. Says whether it gets another size now. */
  private settle(): boolean {
    const next = this.body.isHere() ? null : this.size;
    const { now } = this;
    if (next?.width === now?.width && next?.height === now?.height && next?.device === now?.device) {
      this.body.show();
      return false;
    }
    this.now = next;
    this.isChanging = this.isOld = true;
    this.body.show();
    this.casting = this.casting.then(async () => {
      if (this.now !== next) return;
      const set = next ? this.quiet('Emulation.setDeviceMetricsOverride', { width: next.width, height: next.height, deviceScaleFactor: 0, mobile: false }) : this.quiet('Emulation.clearDeviceMetricsOverride');
      await Promise.race([set, sleep(SHRINKS)]);
      if (this.now !== next) return;
      this.isChanging = false;
      this.body.show(); // Only now, so that nobody here sees the size of another device.
    });
    // A page that is busy does not keep its own screen waiting.
    if (!next) void sleep(2 * SHRINKS).then(() => {
      if (this.now || !this.isChanging) return;
      this.isChanging = false;
      this.body.show();
    });
    this.recast(); // The first picture of the new size comes by itself only with the next change.
    return true;
  }

  private isLooking = false;
  private isStale = false;

  /** Which field has the focus. Only the page knows, and it can be busy. */
  private look() {
    if (!this.most) return;
    if (this.isLooking) return void (this.isStale = true);
    this.isLooking = true;
    this.isStale = false;
    void within(this.fieldNow())
      .then((field) => this.most && this.body.field(field), () => {}) // The page is gone, or between two.
      .finally(() => {
        this.isLooking = false;
        if (this.isStale) this.look();
      });
  }

  private async fieldNow(): Promise<PageField | null> {
    const found = await this.inFocus(FIELD);
    return PageField.nullable().catch(null).parse(found);
  }

  /** In the document that has the focus, which can be that of a frame. */
  private async inFocus(script: string): Promise<unknown> {
    const { contents } = this.body;
    const found = await contents.executeJavaScriptInIsolatedWorld(999, [{ code: `(${script})()` }]) as unknown;
    const { focusedFrame } = contents;
    // Of another site. Its page could say something else than what is true, and only its own keyboard would be wrong then.
    return found === 'frame' ? (focusedFrame && focusedFrame !== contents.mainFrame ? ((await focusedFrame.executeJavaScript(`(${script})()`))) : null) : found;
  }

  // ---- What the user does there ----

  input(input: PageInput, viewer: string): Promise<Choices | null> {
    if (this.tail && isMore(this.tail, input)) return Promise.resolve(null);
    const one = (this.tail = { ...input });
    const mine = this.last.then(async () => {
      if (this.tail === one) this.tail = null;
      if (this.body.isDeaf()) return null;
      try {
        return await this.does(one, viewer);
      } finally {
        this.look();
      }
    });
    this.last = mine.catch(() => {});
    return mine;
  }

  private async does(input: PageInput, viewer: string): Promise<Choices | null> {
    switch (input.type) {
      case 'click': {
        const { x, y, button, count } = input;
        this.acts(viewer);
        const choices = button === 'left' && !this.body.isPointing() ? await this.choicesAt(x, y) : null;
        if (!choices) await this.click({ x, y, button, modifiers: modifiersOf(input) }, count);
        return choices;
      }
      case 'mouse': {
        const { x, y, button, count, does } = input;
        if (does === 'down') this.acts(viewer);
        const choices = does === 'down' && button === 'left' && !this.body.isPointing() ? await this.choicesAt(x, y) : null;
        if (choices) this.isKept = true;
        else if (does === 'down') {
          this.isKept = false;
          await this.sends(1, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: button ?? 'left', buttons: BUTTONS[button ?? 'left'], clickCount: count, modifiers: modifiersOf(input) });
        } else if (does === 'move') await this.sends(0, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: button && !this.isKept ? button : 'none', buttons: button && !this.isKept ? BUTTONS[button] : 0, modifiers: modifiersOf(input) });
        else if (!this.isKept) await this.sends(0, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: button ?? 'left', buttons: 0, clickCount: count, modifiers: modifiersOf(input) });
        return choices;
      }
      case 'scroll':
        await this.sends(0, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: input.x, y: input.y, deltaX: input.right, deltaY: input.down, modifiers: modifiersOf(input) });
        return null;
      case 'key': {
        if (isOfClipboard(input)) return null;
        this.acts(viewer);
        const choices = [' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(input.key) && !this.body.isPointing() ? await this.choicesInFocus() : null;
        if (!choices) {
          const { down, up } = pressOf(input);
          await this.sends(1, 'Input.dispatchKeyEvent', down);
          await this.sends(0, 'Input.dispatchKeyEvent', up);
        }
        return choices;
      }
      case 'text':
        this.acts(viewer);
        for (let left = input.replaces; left > 0; left--) await this.sends(1, 'Input.dispatchKeyEvent', BACK);
        await this.soon(this.body.ask('Input.insertText', { text: input.text }));
        return null;
      case 'compose': {
        this.acts(viewer);
        const caret = Math.min(input.caret, input.text.length);
        await this.soon(this.body.ask('Input.imeSetComposition', { text: input.text, selectionStart: caret, selectionEnd: caret }));
        return null;
      }
      case 'choose':
        this.acts(viewer);
        await this.choose(input.choicesId, input.chosen);
        return null;
      case 'press':
        this.acts(viewer);
        return this.press(input.number);
    }
  }

  private acts(viewer: string) {
    this.keepFiles(true);
    this.body.acted(viewer);
  }

  /** One press and release. `count` says which click in a row it is: a client sends each as it happens. */
  private async click(at: { x: number; y: number; button: 'left' | 'right' | 'middle'; modifiers: number }, clickCount: number) {
    await this.sends(0, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, modifiers: at.modifiers });
    this.body.expect(1);
    const both = (['mousePressed', 'mouseReleased'] as const).map((type) => this.body.ask('Input.dispatchMouseEvent', { ...at, type, buttons: type === 'mousePressed' ? BUTTONS[at.button] : 0, clickCount }));
    await this.soon(Promise.all(both));
    this.body.expect(0);
  }

  private async sends(inputs: number, name: string, params: object) {
    this.body.expect(inputs);
    await this.soon(this.body.ask(name, params));
    this.body.expect(0);
  }

  /** What the page does not take in time still comes, and it holds up nothing else. */
  private soon = (work: Promise<unknown>) => Promise.race([work, sleep(TAKES)]).catch(() => {});

  private async press(number: number): Promise<Choices | null> {
    const backendNodeId = [...this.numbers].find(([, one]) => one === number)?.[0];
    const gone = new ProblemError('not-found', 'This is not on the page any more.', 'Read the page again.');
    if (backendNodeId === undefined) throw gone;
    const { object } = (await within(this.body.ask('DOM.resolveNode', { backendNodeId })).catch(() => Promise.reject(gone))) as { object: { objectId: string } };
    await this.on(object.objectId, "function () { (this.nodeType === 1 ? this : this.parentElement)?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }");
    await drawn(this.body.contents).catch(() => {});
    const at = (await this.on(object.objectId, 'function () { const one = this.nodeType === 1 ? this : this.parentElement; if (!one?.isConnected) return null; const { x, y, width, height } = one.getBoundingClientRect(); return width && height ? { x: x + width / 2, y: y + height / 2 } : null; }')) as { x: number; y: number } | null;
    if (!at) throw new ProblemError('not-found', 'This cannot be seen on the page now.', 'Read the page again.');
    const choices = await this.choicesAt(at.x, at.y);
    if (!choices) await this.click({ ...at, button: 'left', modifiers: 0 }, 1);
    return choices;
  }

  // ---- What the system would show here ----

  /** What is there, also in a frame. */
  private async at(x: number, y: number, session?: string): Promise<Found> {
    const { ask, sessions } = this.body;
    await within(ask('DOM.enable', {}, session));
    const { cssVisualViewport: { pageX, pageY } } = (await within(ask('Page.getLayoutMetrics', {}, session))) as { cssVisualViewport: { pageX: number; pageY: number } };
    const { backendNodeId } = (await within(ask('DOM.getNodeForLocation', { x: Math.round(x + pageX), y: Math.round(y + pageY) }, session))) as { backendNodeId: number };
    const { node } = (await within(ask('DOM.describeNode', { backendNodeId }, session))) as { node: { frameId?: string } };
    const inside = node.frameId === undefined ? undefined : sessions.get(node.frameId);
    if (inside !== undefined && inside !== session) {
      const { model } = (await within(ask('DOM.getBoxModel', { backendNodeId }, session))) as { model: { content: number[] } };
      return this.at(x - model.content[0]!, y - model.content[1]!, inside);
    }
    const { object } = (await within(ask('DOM.resolveNode', { backendNodeId }, session))) as { object: { objectId: string } };
    return { objectId: object.objectId, session };
  }

  /** Nothing is there, or the page does not answer: then it is an ordinary click. */
  private choicesAt = (x: number, y: number) => this.inTime(async () => this.choicesOf(await this.at(x, y)));

  private inTime = (look: () => Promise<Choices | null>): Promise<Choices | null> => Promise.race([look().catch(() => null), sleep(TAKES, null)]);

  private choicesInFocus = () => this.inTime(async () => {
    const { result } = (await within(this.body.ask('Runtime.evaluate', { expression: `(${ACTIVE})()` }))) as { result: { objectId?: string } };
    return result.objectId === undefined ? null : this.choicesOf({ objectId: result.objectId, session: undefined }, true);
  });

  private async choicesOf(found: Found, isList = false): Promise<Choices | null> {
    const said = await this.on(found.objectId, CHOICES, [isList], found.session);
    const id = randomUUID();
    const choices = said === null ? null : Choices.safeParse({ id, ...(said as object) }).data;
    if (!choices) return null;
    this.choice = { id, found };
    return choices;
  }

  private async choose(id: string, chosen: number | string | null) {
    const { choice } = this;
    if (choice?.id !== id) throw new ProblemError('outdated', 'The page went on meanwhile.', 'Open the list again.');
    this.choice = null;
    if (chosen === null) return;
    if ((await this.on(choice.found.objectId, CHOOSE, [chosen], choice.found.session)) !== true) throw new ProblemError('outdated', 'This is not in the list any more.', 'Open the list again.');
  }

  private async on(objectId: string, functionDeclaration: string, given: unknown[] = [], session?: string): Promise<unknown> {
    const { result } = (await within(this.body.ask('Runtime.callFunctionOn', { objectId, functionDeclaration, arguments: given.map((value) => ({ value })), returnByValue: true }, session))) as { result: { value?: unknown } };
    return result.value ?? null;
  }

  // ---- Files ----

  /** Until it is over, such as when somebody clicks here. */
  keepFiles(isOn: boolean) {
    clearTimeout(this.files);
    this.body.keepFiles(isOn);
    if (isOn) this.files = setTimeout(() => this.body.keepFiles(false), ASKS_WITHIN);
  }

  /** The page asks for one. Gives the id of the question. */
  asksFile(node: number, session: string | undefined): string {
    const id = randomUUID();
    this.asked.clear(); // A page has one such question at a time.
    this.asked.set(id, { node, session });
    return id;
  }

  async giveFiles(askId: string, paths: string[]) {
    const one = this.asked.get(askId);
    if (!one) throw new ProblemError('outdated', 'The page does not ask for this file any more.', 'Click there again.');
    this.asked.delete(askId);
    if (!paths.length) return;
    await within(this.body.ask('DOM.setFileInputFiles', { files: paths, backendNodeId: one.node }, one.session)).catch(() => {
      throw new ProblemError('command-failed', 'The page did not take this file.', 'Click there again.');
    });
  }

  // ---- As text ----

  async copy(isCut: boolean, viewer: string): Promise<string> {
    const text = await within(this.inFocus(SELECTED));
    if (typeof text !== 'string' || !text) return '';
    if (isCut) {
      this.acts(viewer);
      await this.sends(1, 'Input.dispatchKeyEvent', BACK);
    }
    return text.slice(0, LONGEST_COPY);
  }

  async read(): Promise<{ lines: PageLine[]; isCut: boolean }> {
    const { ask } = this.body;
    const { frameTree } = (await within(ask('Page.getFrameTree'))) as { frameTree: { frame: { id: string } } };
    const { executionContextId } = (await within(ask('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'puffin' }))) as { executionContextId: number };
    const { nodes, secret } = await treeOf(ask, executionContextId);
    const numberOf = (node: number) => this.numbers.get(node) ?? (this.numbers.set(node, ++this.count), this.count);
    const lines = linesOf(nodes, numberOf, (node) => secret.has(node), [...STATES, 'level']);
    return { lines: lines.slice(0, MOST_LINES), isCut: lines.length > MOST_LINES };
  }

  close() {
    clearTimeout(this.files);
    this.most = null;
    this.asked.clear();
  }

  /** For what may fail because the page is gone. */
  private quiet = (name: string, params: object = {}) => within(this.body.ask(name, params)).catch(() => {});
}

/** Adds it to the one that still waits, when that makes no difference: the mouse goes on, or the page scrolls further. */
function isMore(last: PageInput, next: PageInput): boolean {
  if (last.type === 'mouse' && next.type === 'mouse' && last.does === 'move' && next.does === 'move' && last.button === next.button) return Boolean(Object.assign(last, next));
  if (last.type !== 'scroll' || next.type !== 'scroll' || modifiersOf(last) !== modifiersOf(next)) return false;
  return Boolean(Object.assign(last, { x: next.x, y: next.y, right: last.right + next.right, down: last.down + next.down }));
}

const BUTTONS = { left: 1, right: 2, middle: 4 };
const BACK = { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, commands: ['deleteBackward'] };

/** The element that has the focus, also inside of others. */
const ACTIVE = `function () {
  let one = document.activeElement;
  for (;;) {
    if (one?.shadowRoot?.activeElement) one = one.shadowRoot.activeElement;
    else if (one?.matches('iframe, frame') && one.contentDocument) one = one.contentDocument.activeElement;
    else return one;
  }
}`;

const FIELD = `function () {
  const isMasked = ${IS_MASKED};
  const one = (${ACTIVE})();
  if (!one) return null;
  if (one.matches('iframe, frame')) return 'frame';
  const ids = (globalThis.puffinFields ??= new WeakMap());
  if (!ids.has(one)) ids.set(one, Math.floor(Math.random() * 1e9));
  const id = ids.get(one);
  const mode = one.inputMode;
  const modes = ['text', 'search', 'email', 'url', 'tel', 'numeric', 'decimal'];
  if (one.isContentEditable || one.matches('textarea')) return one.readOnly || one.disabled ? null : { id, keyboard: isMasked(one) ? 'password' : modes.includes(mode) ? mode : 'text', isLong: true };
  if (!one.matches('input') || one.readOnly || one.disabled || ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(one.type)) return null;
  if (isMasked(one)) return { id, keyboard: 'password', isLong: false };
  return { id, keyboard: modes.includes(mode) ? mode : one.type === 'number' ? 'decimal' : modes.includes(one.type) ? one.type : 'text', isLong: false };
}`;

/** Nothing of what is masked, as in any browser. Outside of fields that is so too, when a part of what is chosen is masked. */
const SELECTED = `function () {
  const isMasked = ${IS_MASKED};
  const one = (${ACTIVE})();
  if (one?.matches('iframe, frame')) return 'frame';
  if (one?.matches('input, textarea')) return isMasked(one) || one.selectionStart === null ? '' : one.value.slice(one.selectionStart, one.selectionEnd);
  const selection = (one?.ownerDocument ?? document).getSelection();
  for (let at = 0; at < (selection?.rangeCount ?? 0); at++) {
    const range = selection.getRangeAt(at);
    const top = range.commonAncestorContainer;
    const from = top.nodeType === 1 ? top : top.parentElement;
    for (const element of from ? [from, ...from.querySelectorAll('*')] : []) {
      // Of a field in it nothing is copied anyway.
      if (element.matches('input, textarea, select') || !isMasked(element)) continue;
      if ([...element.childNodes].some((node) => node.nodeType === 3 && node.data.trim() && range.intersectsNode(node))) return '';
    }
  }
  const text = String(selection ?? '');
  // Of a field in a closed shadow root only this is known, and there Chromium gives the dots themselves.
  return selection?.isCollapsed && /^[•◦■]+$/.test(text) ? '' : text;
}`;

/** What opens a menu or a window of the system when it is clicked. With \`isList\` only a list: in the others a key does something in the field. */
const CHOICES = `function (isList) {
  const from = this.nodeType === 1 ? this : this.parentElement;
  const label = from?.closest('label');
  const one = from?.closest('select, input') ?? (from?.getRootNode().host?.matches?.('input') ? from.getRootNode().host : null) ?? (label && label.control?.matches('input[type=color]') ? label.control : null);
  if (!one || one.disabled || one.readOnly) return null;
  const name = String(one.getAttribute('aria-label') || one.labels?.[0]?.textContent || '').trim().slice(0, 200);
  if (one.matches('select')) {
    if (one.multiple || one.size > 1) return null;
    const isOff = (option) => option.disabled || !!option.closest('optgroup')?.disabled;
    return { name, kind: 'list', options: [...one.options].slice(0, 2000).map((option) => ({ label: String(option.label).slice(0, 300), group: option.closest('optgroup')?.label ?? null, isOff: isOff(option) })), chosen: one.selectedIndex < 0 || one.selectedIndex >= 2000 ? null : one.selectedIndex, value: '', min: '', max: '' };
  }
  if (isList || !['color', 'date', 'datetime-local', 'month', 'week', 'time'].includes(one.type)) return null;
  return { name, kind: one.type, options: [], chosen: null, value: one.value, min: one.min, max: one.max };
}`;

const CHOOSE = `function (chosen) {
  const from = this.nodeType === 1 ? this : this.parentElement;
  const one = from?.closest('select, input') ?? from?.getRootNode().host ?? from?.closest('label')?.control;
  if (!one?.isConnected || one.disabled) return false;
  one.focus();
  if (one.matches('select')) {
    const option = typeof chosen === 'number' ? one.options[chosen] : null;
    if (!option || option.disabled) return false;
    if (one.selectedIndex === chosen) return true;
    option.selected = true;
  } else {
    if (typeof chosen !== 'string' || one.value === chosen) return typeof chosen === 'string';
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    set.call(one, chosen);
  }
  one.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  one.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}`;