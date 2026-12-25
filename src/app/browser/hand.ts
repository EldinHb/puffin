import type { WebContents } from 'electron';
import { setTimeout as sleep } from 'node:timers/promises';
import { visible, type BrowserJob, type Did, type May, type Page as Shown, type Reach, type Wanted } from '../../protocol/index.ts';
import { shownAddress, typedAddress } from './addresses.ts';
import { newIn, outlineOf, partOf, type AxNode } from './outline.ts';
import { drawn, pictureOf, SECRET, within, withoutSecrets, type Ask } from './point.ts';

// The hand of an agent on a page: it does what the engine sent, and only where the user said yes. The user has
// the same page, and to Electron both look the same. So what comes while the hand moves is counted, and what is
// more than the hand did was the user. When that is not certain, nobody gets what only a click of the user gives.

/** So long what a page does can still come from the last thing that the hand did, in milliseconds. */
const AFTER = 2000;
/** A page may use a click for five seconds, for example to ask for a file. */
const FILE_AFTER = 6000;
const LOADS_AT_MOST = 15_000;
const LONGEST_PART = 20_000;
const LONGEST_NEWS = 4000;
const MOST_FAULTS = 50;
const WIDEST_SMALL = 480;
const WIDEST = 1280;

/** What a hand needs of its page. */
export interface Body {
  readonly contents: WebContents;
  readonly ask: Ask;
  state(): Promise<Shown>;
  go(address: string): void;
  isSignedIn(address: string): Promise<boolean>;
  reachOf(url: URL): Promise<Reach>;
  /** Forgets that the user clicked a moment ago. */
  forgetInput(): void;
  changed(): void;
}

/** Stops a job with what the agent hears. */
class Refusal extends Error {}
class Taken extends Error {}

export class Hand {
  /** From the first job of a turn until the turn is over. */
  private isOn = false;
  private isTaken = false;
  private round = '';
  private may: May = { look: [], act: [], others: 'none' };
  private isBusy = false;
  private isMoving = false;
  /** Inputs of the hand that Electron still has to tell of. */
  private left = 0;
  private movedAt = 0;
  private numbers = new Map<number, number>();
  private nodes = new Map<number, number>();
  private count = 0;
  private notes: string[] = [];
  private faults: string[] = [];
  private leads: Wanted | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private files?: NodeJS.Timeout;

  constructor(private readonly body: Body) {
    const { contents } = body;
    contents.debugger.on('message', (_, name, params: object, session?: string) => {
      if (!session) this.hear(name, params);
    });
    contents.on('did-navigate', () => {
      this.numbers.clear();
      this.nodes.clear();
    });
  }

  get state(): Shown['agent'] {
    return this.isOn ? (this.isTaken ? 'taken' : 'uses') : null;
  }

  /** It has the page now, so what the page does is for it to answer. */
  get holds() {
    return this.isOn && !this.isTaken;
  }

  /** What the page does now can come from something that the hand did. */
  get isWarm() {
    return this.isMoving || Date.now() - this.movedAt < AFTER;
  }

  /** A click, touch or key that Electron tells of. True when it certainly was the user, and nothing of the hand is near. */
  isUser(): boolean {
    if (this.isMoving && this.left > 0) {
      this.left--;
      return false;
    }
    const isCertain = !this.isWarm;
    this.take();
    return isCertain;
  }

  /** The user goes on with the page. */
  take() {
    if (!this.holds) return;
    this.isTaken = true;
    this.body.changed();
  }

  giveBack() {
    if (!this.isTaken) return;
    this.isTaken = false;
    this.body.changed();
  }

  /** For the agent to hear with its next answer. */
  note(text: string) {
    if (this.holds && this.notes.length < MOST_FAULTS) this.notes.push(text);
  }

  /** Whether the page may go there. Said for every request for a page, so also for a redirect. */
  async mayVisit(url: URL): Promise<boolean> {
    if (!this.holds) return true;
    const wanted = await this.wants('look', url);
    if (!wanted || !this.holds) return true;
    this.leads = wanted;
    if (!this.isBusy) this.note(`The page wanted to go to ${wanted.site} by itself, and stayed where it was.`);
    return false;
  }

  /** One at a time, also when the agent asks for more. */
  work(job: BrowserJob, may: May, round: string, signal: AbortSignal): Promise<Did> {
    const mine = this.last.then(async () => {
      this.isBusy = true;
      return this.start(job, may, round, signal).finally(() => (this.isBusy = false));
    });
    this.last = mine.catch(() => {});
    return mine;
  }

  over() {
    if (!this.isOn) return;
    this.isOn = this.isTaken = false;
    this.notes = [];
    this.faults = [];
    this.leads = null;
    clearTimeout(this.files);
    this.files = setTimeout(() => void this.quiet('Page.setInterceptFileChooserDialog', { enabled: false }), Math.max(0, this.movedAt + FILE_AFTER - Date.now()));
    for (const name of ['Runtime.disable', 'Log.disable']) void this.quiet(name);
    this.body.changed();
  }

  private async start(job: BrowserJob, may: May, round: string, signal: AbortSignal): Promise<Did> {
    const { body } = this;
    try {
      signal.throwIfAborted();
      if (round !== this.round) this.isTaken = false; // The user wrote since then.
      this.round = round;
      this.may = may;
      if (!this.isOn) await this.begin();
      this.check(signal);
      const address = job.do === 'open' ? typedAddress(job.address) : body.contents.getURL();
      if (!/^https?:/.test(address)) throw new Refusal(job.do === 'open' ? 'The browser only opens web pages.' : 'No page is open. Use browser_open first.');
      const wanted = await this.wants(job.do === 'click' || job.do === 'type' ? 'act' : 'look', new URL(address));
      if (wanted) return { type: 'wants', wanted };
      this.check(signal);
      this.leads = null;
      const done = await this.do(job, address, signal);
      // It can have gone elsewhere meanwhile, where the agent may not look.
      const now = body.contents.getURL();
      if (/^https?:/.test(now) && (await this.wants('look', new URL(now)))) Object.assign(done, { page: '', picture: null, small: null, about: null, leads: this.leads ?? (await this.wants('look', new URL(now))) });
      return { type: 'done', page: '', about: null, small: null, picture: null, leads: this.leads, ...done, said: [...this.notes.splice(0), ...(done.said ?? [])] };
    } catch (error) {
      if (error instanceof Taken) return { type: 'taken' };
      if (error instanceof Refusal) return { type: 'failed', message: [...this.notes.splice(0), error.message].join(' ') };
      if (signal.aborted) return { type: 'failed', message: 'It was stopped.' };
      return { type: 'failed', message: `This did not work on this page: ${visible((error as Error).message).slice(0, 300)}` };
    }
  }

  private async begin() {
    this.isOn = true;
    this.isTaken = false;
    clearTimeout(this.files);
    this.body.changed();
    for (const name of ['DOM.enable', 'Runtime.enable', 'Log.enable', 'Page.enable']) await within(this.body.ask(name));
    await within(this.body.ask('Page.setInterceptFileChooserDialog', { enabled: true }));
  }

  private check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.isTaken || !this.isOn) throw new Taken();
  }

  private async wants(what: Wanted['what'], url: URL): Promise<Wanted | null> {
    const site = url.host;
    const isSignedIn = await this.body.isSignedIn(url.href);
    const list = what === 'act' ? this.may.act : this.may.look;
    const isFree = !isSignedIn && (this.may.others === 'act' || this.may.others === what);
    if (isFree || list.some((one) => one.site === site && (one.signedIn || !isSignedIn))) return null;
    return { what, address: shownAddress(url.href), site, reach: await this.body.reachOf(url), isSignedIn };
  }

  private async do(job: BrowserJob, address: string, signal: AbortSignal): Promise<Partial<Extract<Did, { type: 'done' }>>> {
    const { body } = this;
    switch (job.do) {
      case 'open':
        body.go(address);
        await this.settle(signal);
        return this.now(null, signal);
      case 'read': {
        const { text, next } = partOf(await this.outline(), job.from, LONGEST_PART);
        return { page: `${await this.where()}\n\n${text || '(nothing)'}`, said: next === null ? [] : [`There is more: use browser_read with from ${next}.`] };
      }
      case 'click': {
        const before = await this.outline();
        const about = await this.click(job.number, signal);
        await this.settle(signal);
        return { about, ...(await this.now(before, signal)) };
      }
      case 'type': {
        const before = await this.outline();
        const about = await this.type(job.number, job.text, job.enter, signal);
        await this.settle(signal);
        return { about, ...(await this.now(before, signal)) };
      }
      case 'picture': {
        const box = job.number === null ? null : await this.boxOf((await this.element(job.number)).objectId);
        this.check(signal);
        const picture = await withoutSecrets(body.contents, () => pictureOf(body.contents, { box, widest: WIDEST, room: 8 }));
        if (!picture) throw new Refusal('There is nothing to see there now.');
        return { page: await this.where(), picture, small: await this.small() };
      }
      case 'errors': {
        const faults = this.faults.splice(0);
        return faults.length ? { page: faults.join('\n') } : { said: ['No errors since the last look.'] };
      }
      case 'wait': {
        const until = Date.now() + job.seconds * 1000;
        for (;;) {
          this.check(signal);
          const isThere = await this.run<boolean>(`(document.body?.innerText ?? '').includes(${JSON.stringify(job.text)})`).catch(() => false);
          if (isThere !== job.isGone) return { said: [job.isGone ? 'The text is gone.' : 'The text is there.'], small: await this.small() };
          if (Date.now() > until) return { said: [`After ${job.seconds} seconds the text ${job.isGone ? 'is still there' : 'is not there'}.`], small: await this.small() };
          await sleep(200);
        }
      }
    }
  }

  // What the page is like.

  private async outline(): Promise<string[]> {
    const { nodes } = (await within(this.body.ask('Accessibility.getFullAXTree'))) as { nodes: AxNode[] };
    const { result } = (await within(this.body.ask('Runtime.evaluate', { expression: SECRETS, contextId: await this.world() }))) as { result: { objectId?: string } };
    const secret = new Set<number>();
    if (result.objectId) {
      const { result: fields } = (await within(this.body.ask('Runtime.getProperties', { objectId: result.objectId, ownProperties: true }))) as { result: { name: string; value?: { objectId?: string } }[] };
      for (const { name, value } of fields) {
        if (!/^\d+$/.test(name) || !value?.objectId) continue;
        const { node } = (await within(this.body.ask('DOM.describeNode', { objectId: value.objectId }))) as { node: { backendNodeId: number } };
        secret.add(node.backendNodeId);
      }
    }
    return outlineOf(nodes, (id) => this.numberOf(id), (id) => secret.has(id));
  }

  private numberOf(node: number): number {
    const known = this.numbers.get(node);
    if (known !== undefined) return known;
    const number = ++this.count; // Never one of an earlier page.
    this.numbers.set(node, number);
    this.nodes.set(number, node);
    return number;
  }

  private async where(): Promise<string> {
    const { address, title, problem } = await this.body.state();
    return [`Address: ${address}`, `Title: ${title}`, ...(problem ? [`It did not load: ${problem.message}`] : [])].join('\n');
  }

  private async small() {
    return pictureOf(this.body.contents, { box: null, widest: WIDEST_SMALL, room: 0 }).catch(() => null);
  }

  /** How it is after something was done: all of it on another page, and otherwise what is new. */
  private async now(before: string[] | null, signal: AbortSignal) {
    this.check(signal);
    const after = await this.outline().catch(() => []);
    const isNew = before === null || this.wasElsewhere;
    this.wasElsewhere = false;
    const { text, next } = partOf(isNew ? after : newIn(before, after), 0, LONGEST_NEWS);
    const more = next === null ? [] : ['There is more: use browser_read.'];
    return { page: [await this.where(), text && `${isNew ? '' : 'New on it:\n'}${text}`].filter(Boolean).join('\n\n'), said: [...(text || isNew ? [] : ['Nothing new is on the page.']), ...more], small: await this.small() };
  }

  private wasElsewhere = false;

  /** Until it is there, or takes too long. */
  private async settle(signal: AbortSignal) {
    const { contents } = this.body;
    const until = Date.now() + LOADS_AT_MOST;
    await sleep(150);
    while (contents.isLoadingMainFrame()) {
      this.check(signal);
      this.wasElsewhere = true;
      if (Date.now() > until) {
        this.notes.push('It is still loading.');
        break;
      }
      await sleep(50);
    }
    await sleep(100);
    await drawn(contents).catch(() => {});
  }

  // What it does.

  private async element(number: number): Promise<{ objectId: string; about: string }> {
    const backendNodeId = this.nodes.get(number);
    const gone = new Refusal(`There is no element ${number} on the page now. Look again with browser_read.`);
    if (backendNodeId === undefined) throw gone;
    const executionContextId = await this.world();
    const { object } = (await within(this.body.ask('DOM.resolveNode', { backendNodeId, executionContextId })).catch(() => Promise.reject(gone))) as { object: { objectId: string } };
    const found = (await within(this.body.ask('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { const one = this.nodeType === 1 ? this : this.parentElement; return one && one.isConnected ? one : null; }' }))) as { result: { objectId?: string } };
    if (!found.result.objectId) throw gone;
    const { nodes } = (await within(this.body.ask('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: false })).catch(() => ({ nodes: [] }))) as { nodes: AxNode[] };
    const [role, name] = [nodes[0]?.role?.value, nodes[0]?.name?.value].map((one) => (typeof one === 'string' ? visible(one).slice(0, 80) : ''));
    return { objectId: found.result.objectId, about: [role === 'StaticText' ? 'text' : role, name && `“${name}”`].filter(Boolean).join(' ') };
  }

  /** In a world of our own, so that the page cannot have changed what the functions do. */
  private async on<T>(objectId: string, functionDeclaration: string, ...given: unknown[]): Promise<T> {
    const { result, exceptionDetails } = (await within(this.body.ask('Runtime.callFunctionOn', { objectId, functionDeclaration, arguments: given.map((value) => ({ value })), returnByValue: true }))) as { result: { value?: T }; exceptionDetails?: unknown };
    if (exceptionDetails) throw new Error('the element does not allow it');
    return result.value as T;
  }

  private async world(): Promise<number> {
    const { frameTree } = (await within(this.body.ask('Page.getFrameTree'))) as { frameTree: { frame: { id: string } } };
    return ((await within(this.body.ask('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'puffin' }))) as { executionContextId: number }).executionContextId;
  }

  private async run<T>(expression: string): Promise<T> {
    const { result } = (await within(this.body.ask('Runtime.evaluate', { expression, contextId: await this.world(), returnByValue: true }))) as { result: { value?: T } };
    return result.value as T;
  }

  private async boxOf(objectId: string) {
    await this.on(objectId, "function () { this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }");
    await drawn(this.body.contents);
    const { x, y, width, height } = await this.on<{ x: number; y: number; width: number; height: number }>(objectId, 'function () { const { x, y, width, height } = this.getBoundingClientRect(); return { x, y, width, height }; }');
    if (width <= 0 || height <= 0) throw new Refusal('This element is not visible now.');
    return { x, y, width, height };
  }

  /** Every input of the hand goes through here. `inputs` is how many of them Electron tells of. */
  private async move(inputs: number, signal: AbortSignal, work: () => Promise<unknown>) {
    this.check(signal);
    this.body.forgetInput();
    this.isMoving = true;
    this.left = inputs;
    try {
      await within(work());
    } finally {
      this.isMoving = false;
      this.left = 0;
      this.movedAt = Date.now();
      this.body.forgetInput();
    }
  }

  private async click(number: number, signal: AbortSignal): Promise<string> {
    const { ask } = this.body;
    const { objectId, about } = await this.element(number);
    if (await this.on<boolean>(objectId, IS_FILE)) throw new Refusal('This chooses a file from the computer of the user. Agents cannot do that: ask the user to do it.');
    const { x, y, width, height } = await this.boxOf(objectId);
    const at = { x: x + width / 2, y: y + height / 2 };
    const covered = await this.on<string | null>(objectId, COVERED, at.x, at.y);
    if (covered !== null) throw new Refusal(`Something else is on top of this element${covered ? ` (${visible(covered).slice(0, 80)})` : ''}. Close that first, or scroll by looking at another element.`);
    // The user sees what is about to be clicked.
    const line = { r: 224, g: 120, b: 40 };
    await this.quiet('Overlay.enable');
    await this.quiet('Overlay.highlightNode', { objectId, highlightConfig: { contentColor: { ...line, a: 0.15 }, borderColor: { ...line, a: 0.9 } } });
    await sleep(200);
    await this.quiet('Overlay.hideHighlight');
    await this.quiet('Overlay.disable');
    // The page had that time to put something else there.
    if ((await this.on<string | null>(objectId, COVERED, at.x, at.y)) !== null) throw new Refusal('The page put something else on top of this element. Look again with browser_read.');
    const mouse = { ...at, button: 'left', clickCount: 1 };
    await this.move(1, signal, async () => {
      await ask('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      await Promise.all([ask('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse }), ask('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse })]);
    });
    return about;
  }

  private async type(number: number, text: string, enter: boolean, signal: AbortSignal): Promise<string> {
    const { ask } = this.body;
    const { objectId, about } = await this.element(number);
    this.check(signal);
    this.body.forgetInput();
    this.movedAt = Date.now();
    const how = await this.on<string>(objectId, PREPARE, text);
    if (how === 'option') return about;
    if (how !== 'field') throw new Refusal(how === 'none' ? 'There is no such option in this list. Look at it with browser_read.' : 'This is not a field that takes text, or it is turned off.');
    await this.move(0, signal, () => (text ? ask('Input.insertText', { text }) : this.on(objectId, "function () { document.execCommand('delete'); }")));
    if (enter) {
      const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await this.move(1, signal, async () => {
        await Promise.all([ask('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: '\r', unmodifiedText: '\r' }), ask('Input.dispatchKeyEvent', { type: 'keyUp', ...key })]);
      });
    }
    return about;
  }

  private hear(name: string, params: object) {
    if (!this.isOn) return;
    if (name === 'Page.fileChooserOpened') return this.note('The page asked for a file from the computer of the user. Agents cannot give one: ask the user to do it.');
    const text = faultOf(name, params);
    if (text !== null && this.faults.length < MOST_FAULTS) this.faults.push(visible(text).slice(0, 500));
  }

  /** For what may fail because the page is gone. */
  private quiet = (name: string, params?: object) => within(this.body.ask(name, params)).catch(() => {});
}

/** Fields whose value nobody gets. */
const SECRETS = `(() => {
  const found = [];
  const look = (root) => {
    for (const one of root.querySelectorAll('*')) {
      if (one.matches('${SECRET}') || (one.matches('input') && getComputedStyle(one).webkitTextSecurity !== 'none')) found.push(one);
      if (one.shadowRoot) look(one.shadowRoot);
    }
  };
  look(document);
  return found.slice(0, 200);
})()`;

const IS_FILE = `function () {
  const one = this.closest('label') || this;
  const field = this.matches('input') ? this : one.control;
  return !!field && field.type === 'file';
}`;

/** What is there instead of the element, or null. */
const COVERED = `function (x, y) {
  const hit = this.getRootNode().elementFromPoint(x, y);
  if (hit && (hit === this || this.contains(hit) || hit.contains(this))) return null;
  if (hit && this.control === hit) return null;
  return hit ? hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') : '';
}`;

const PREPARE = `function (text) {
  if (this.disabled || this.readOnly) return 'off';
  if (this.matches('select')) {
    const wanted = text.trim();
    const found = [...this.options].find((one) => one.label.trim() === wanted || one.text.trim() === wanted) || [...this.options].find((one) => one.value === wanted);
    if (!found || found.disabled) return 'none';
    this.value = found.value;
    found.selected = true;
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
    return 'option';
  }
  const isText = this.matches('textarea') || (this.matches('input') && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(this.type));
  if (!isText && !this.isContentEditable) return 'other';
  this.focus();
  if (isText) this.select();
  else getSelection().selectAllChildren(this);
  return 'field';
}`;

function faultOf(name: string, params: object): string | null {
  if (name === 'Runtime.exceptionThrown') {
    const { exceptionDetails: one } = params as { exceptionDetails: { text: string; url?: string; lineNumber: number; exception?: { description?: string } } };
    return `Error: ${one.exception?.description ?? one.text}${one.url ? ` (${withoutQuery(one.url)}:${one.lineNumber + 1})` : ''}`;
  }
  if (name === 'Runtime.consoleAPICalled') {
    const { type, args } = params as { type: string; args: { value?: unknown; description?: string }[] };
    return type === 'error' || type === 'assert' ? `Console: ${args.map(({ value, description }) => (typeof value === 'string' ? value : (description ?? JSON.stringify(value)))).join(' ')}` : null;
  }
  if (name === 'Log.entryAdded') {
    const { entry } = params as { entry: { level: string; text: string; url?: string } };
    return entry.level === 'error' ? `${entry.text}${entry.url ? ` (${withoutQuery(entry.url)})` : ''}` : null;
  }
  return null;
}

const withoutQuery = (address: string) => address.split(/[?#]/)[0]!;
