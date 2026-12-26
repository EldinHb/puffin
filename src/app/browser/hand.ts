import type { WebContents } from 'electron';
import { setTimeout as sleep } from 'node:timers/promises';
import { visible, type BrowserJob, type Did, type May, type Page as Shown, type Reach, type Wanted } from '../../protocol/index.ts';
import { shownAddress, typedAddress } from './addresses.ts';
import { newIn, outlineOf, partOf, type AxNode } from './outline.ts';
import { besideFrames, drawn, FRAMES, pictureForAgent, pictureOf, readIn, SECRET, within, type Ask } from './point.ts';
import { PageRecord } from './record.ts';
import { runIn } from './script.ts';
import { stylesOf, type Sheet } from './styles.ts';

// The hand of an agent on a page: it does what the engine sent, and only where the user said yes. The user has
// the same page, and to Electron both look the same. So what comes while the hand moves is counted, and what is
// more than the hand did was the user. When that is not certain, nobody gets what only a click of the user gives.

/** So long what a page does can still come from the last thing that the hand did, in milliseconds. */
const AFTER = 2000;
/** A page may use a click for five seconds, for example to ask for a file. */
const FILE_AFTER = 6000;
const LOADS_AT_MOST = 15_000;
const HANGS = 'The page does not respond: its own code keeps it busy, for example in a loop that never ends. Nothing on it works until it is opened again with browser_open. If that is your code, repair it first.';
const GONE = 'There is no page any more: it crashed, or the user stopped it because it did not respond. Open it again with browser_open.';
const LONGEST_PART = 20_000;
const LONGEST_NEWS = 4000;
const MOST_NOTES = 50;
const WIDEST_SMALL = 480;
const WIDEST = 1280;

/** What a hand needs of its page. */
export interface Body {
  readonly contents: WebContents;
  readonly ask: Ask;
  state(): Promise<Shown>;
  /** Once it answers, or once it is known that it does not. */
  heard(): Promise<void>;
  /** Why it can do nothing: its code never stops, or its process ended. */
  stuck(): 'hangs' | 'gone' | null;
  /** Gives a page that is stuck an empty document. */
  revive(): Promise<void>;
  go(address: string): void;
  isSignedIn(address: string): Promise<boolean>;
  reachOf(url: URL): Promise<Reach>;
  /** Whether this document may ask nothing of other computers without a yes. */
  confine(isConfined: boolean): void;
  /** Ends what goes on without a page, of these servers too. With `isNew` the page becomes a new document. */
  sweep(origins: string[], isNew: boolean): void;
  /** Forgets that the user clicked a moment ago. */
  forgetInput(): void;
  changed(): void;
}

/** Stops a job with what the agent hears. */
class Refusal extends Error {}
class Taken extends Error {}

const endOf = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));

export class Hand {
  /** From the first job of a turn until the turn is over. */
  private isOn = false;
  private isTaken = false;
  private round = '';
  private may: May = { look: [], act: [], others: 'none', debug: [], script: [], isInSandbox: false };
  private isBusy = false;
  private isMoving = false;
  /** Inputs of the hand that Electron still has to tell of. */
  private left = 0;
  private movedAt = 0;
  private numbers = new Map<number, number>();
  private nodes = new Map<number, number>();
  private count = 0;
  private notes: string[] = [];
  private readonly record: PageRecord;
  private readonly sheets = new Map<string, Sheet>();
  /** A script of the agent ran in this document, so something of it can go on there. */
  private isScripted = false;
  /** Where the scripts of this turn ran. */
  private readonly scripted = new Set<string>();
  private script: AbortController | null = null;
  /** Of the job of now. A script has its own end. */
  private hang: AbortController | null = null;
  /** What the agent heard in this turn of how it can look further: the last failed request in an answer and in the errors, and whether it knows the tools. */
  private hinted = { failed: 0, inErrors: 0, tools: false };
  private leads: Wanted | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private files?: NodeJS.Timeout;

  constructor(private readonly body: Body) {
    const { contents } = body;
    this.record = new PageRecord(body.ask, () => {
      const { mainFrame } = contents;
      return { site: hostIn(contents.getURL()), isAlone: mainFrame.framesInSubtree.length === 1 };
    });
    contents.debugger.on('message', (_, name, params: object, session?: string) => {
      if (!session) this.hear(name, params);
    });
    contents.on('did-navigate', () => {
      this.numbers.clear();
      this.nodes.clear();
      this.isScripted = false;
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
    this.script?.abort();
    this.body.changed();
  }

  /** The page stopped to respond, so the agent need not wait for the rest. */
  hangs() {
    if (!this.script) this.hang?.abort(new Refusal(HANGS));
  }

  giveBack() {
    if (!this.isTaken) return;
    this.isTaken = false;
    this.body.changed();
  }

  /** For the agent to hear with its next answer. */
  note(text: string) {
    if (this.holds && this.notes.length < MOST_NOTES) this.notes.push(text);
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

  /** Without a question. */
  isAllowed = async (url: URL) => !(await this.wants('look', url));

  /** The same for what a frame in the page wants to show, but only where the user is signed in: the agent would be there with their name. */
  async mayFrame(url: URL): Promise<boolean> {
    if (!this.holds || !(await this.body.isSignedIn(url.href)) || !(await this.wants('look', url)) || !this.holds) return true;
    this.note(`The page wanted to show ${url.host} in a frame. It stays empty, because the user is signed in there and did not allow it.`);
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
    // What the user goes on with is theirs, with all that they typed in it.
    if (this.may.isInSandbox || this.scripted.size) this.body.sweep([...this.scripted], this.isScripted && !this.isTaken);
    this.scripted.clear();
    this.isOn = this.isTaken = this.isScripted = false;
    this.notes = [];
    this.record.end();
    this.leads = null;
    clearTimeout(this.files);
    this.files = setTimeout(() => void this.quiet('Page.setInterceptFileChooserDialog', { enabled: false }), Math.max(0, this.movedAt + FILE_AFTER - Date.now()));
    for (const name of ['Runtime.disable', 'Log.disable']) void this.quiet(name);
    this.body.changed();
  }

  private async start(job: BrowserJob, may: May, round: string, stop: AbortSignal): Promise<Did> {
    const { body } = this;
    const hang = new AbortController();
    const signal = AbortSignal.any([stop, hang.signal]);
    try {
      signal.throwIfAborted();
      if (round !== this.round) this.isTaken = false; // The user wrote since then.
      this.round = round;
      this.may = may;
      this.body.confine(may.isInSandbox && may.others !== 'act');
      if (this.isOn) this.check(signal);
      const address = job.do === 'open' ? typedAddress(job.address) : body.contents.getURL();
      await body.heard();
      const stuck = body.stuck();
      if (stuck && job.do !== 'open') throw new Refusal(stuck === 'hangs' ? HANGS : GONE);
      if (stuck && /^https?:/.test(address)) {
        const wanted = await this.wants('look', new URL(address));
        if (wanted) return { type: 'wants', wanted };
        await body.revive();
      }
      if (!this.isOn || stuck) await this.begin();
      this.check(signal);
      if (!/^https?:/.test(address)) throw new Refusal(job.do === 'open' ? 'The browser only opens web pages.' : 'No page is open. Use browser_open first.');
      const what = whatOf(job);
      const wanted = await this.wants(what, new URL(address));
      if (wanted) return { type: 'wants', wanted };
      this.check(signal);
      this.leads = null;
      this.hang = hang; // Only from here, because an address first ends what hung before it.
      const done = await Promise.race([this.do(job, address, signal), endOf(hang.signal)]).finally(() => (this.hang = null));
      // It can have gone elsewhere meanwhile, where the agent may not look.
      const now = body.contents.getURL();
      if ((what === 'debug' || what === 'script') && hostIn(now) !== hostIn(address)) Object.assign(done, { page: '', small: null, about: null, said: ['The page went to another site meanwhile, so nothing of it comes back.'] });
      else if (/^https?:/.test(now) && (await this.wants('look', new URL(now)))) Object.assign(done, { page: '', picture: null, small: null, about: null, leads: this.leads ?? (await this.wants('look', new URL(now))) });
      return { type: 'done', page: '', about: null, small: null, picture: null, leads: this.leads, ...done, said: [...this.notes.splice(0), ...(done.said ?? [])] };
    } catch (error) {
      if (error instanceof Taken) return { type: 'taken' };
      if (error instanceof Refusal) return { type: 'failed', message: [...this.notes.splice(0), error.message].join(' ') };
      if (stop.aborted) return { type: 'failed', message: 'It was stopped.' };
      return { type: 'failed', message: `This did not work on this page: ${visible((error as Error).message).slice(0, 300)}` };
    }
  }

  private async begin() {
    this.isOn = true;
    this.isTaken = false;
    this.hinted = { failed: 0, inErrors: 0, tools: false };
    clearTimeout(this.files);
    this.body.changed();
    // Off first. A page that crashed meanwhile never heard that it had to stop, and then it does not tell what is there already.
    await this.quiet('Runtime.disable');
    for (const name of ['DOM.enable', 'Runtime.enable', 'Log.enable', 'Page.enable']) await within(this.body.ask(name));
    await this.record.begin();
    await within(this.body.ask('Page.setInterceptFileChooserDialog', { enabled: true }));
  }

  private check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.isTaken || !this.isOn) throw new Taken();
  }

  private async wants(what: Wanted['what'], url: URL): Promise<Wanted | null> {
    const site = url.host;
    const isSignedIn = await this.body.isSignedIn(url.href);
    if (what === 'debug' || what === 'script') return this.may[what].includes(site) ? null : { what, address: shownAddress(url.href), site, reach: await this.body.reachOf(url), isSignedIn };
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
        const picture = await pictureForAgent(body.contents, box, WIDEST);
        if (!picture) throw new Refusal('There is nothing to see there now.');
        return { page: await this.where(), picture, small: await this.small() };
      }
      case 'errors': {
        const { lines, left, lost } = this.record.taken(job.all && job.all.filter, LONGEST_PART);
        const said = [...(lost ? [`There were ${lost} older messages, which are gone.`] : []), ...(left ? [`There are ${left} more: ask again.`] : [])];
        if (lines.length && (await this.isNear())) said.push(...this.failed('inErrors'), 'To look at a value in the page, use browser_script.');
        return lines.length ? { page: lines.join('\n'), said } : { said: [...said, job.all ? 'No such messages since the last look.' : 'No errors since the last look.'] };
      }
      case 'requests': {
        if (job.number !== null) {
          const details = await this.record.details(job.number);
          if (details === null) throw new Refusal(`There is no request ${job.number} of this page. Look at the list first.`);
          return { page: details };
        }
        const all = this.record.list(job.filter);
        let room = LONGEST_PART;
        const last = all.slice(all.findLastIndex((line) => (room -= line.length + 1) < 0) + 1);
        const said = last.length < all.length ? [`These are the last ${last.length} of ${all.length}. Use a filter for older ones.`] : [];
        return last.length ? { page: last.join('\n'), said } : { said: ['No such requests since you began to use the page in this turn. Open it again to see how it loads.'] };
      }
      case 'styles': {
        const { objectId, about } = await this.element(job.number ?? (await this.found(job.selector!)));
        await within(body.ask('CSS.enable'));
        try {
          const contextId = await this.world();
          const own = new URL(address).origin;
          const read = (one: string) => {
            if (new URL(one).origin !== own) return Promise.resolve('');
            this.record.ours.add(one);
            return readIn(body.ask, contextId, one);
          };
          return { about, page: await stylesOf(body.ask, objectId, about || job.selector || '', this.sheets, read, address) };
        } finally {
          await this.quiet('CSS.disable');
          this.sheets.clear();
        }
      }
      case 'script':
        return this.runs(job.code, job.seconds * 1000, address, signal);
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
    const more = [...(next === null ? [] : ['There is more: use browser_read.']), ...(await this.hints())];
    return { page: [await this.where(), text && `${isNew ? '' : 'New on it:\n'}${text}`].filter(Boolean).join('\n\n'), said: [...(text || isNew ? [] : ['Nothing new is on the page.']), ...more], small: await this.small() };
  }

  private isNear = async () => (await this.body.reachOf(new URL(this.body.contents.getURL()))) === 'computer';

  /** Agents do not think of the other tools by themselves. In the words of Puffin, with nothing of the page in it. */
  private async hints(): Promise<string[]> {
    if (!/^https?:/.test(this.body.contents.getURL()) || !(await this.isNear())) return [];
    const { errors } = this.record;
    const hints = [...(errors ? [`The console has ${errors === 1 ? 'an error' : `${errors} errors`}: look with browser_errors.`] : []), ...this.failed('failed')];
    if (!this.hinted.tools) hints.push('When something is wrong on your own server, look in the page before you search the code: browser_requests for data that is missing or wrong, browser_styles for how an element looks or why it cannot be seen, browser_script for a value.');
    this.hinted.tools = true;
    return hints;
  }

  private failed(where: 'failed' | 'inErrors'): string[] {
    const failed = this.record.failedAfter(this.hinted[where]);
    if (!failed.length) return [];
    this.hinted[where] = failed.at(-1)!;
    return [`${failed.length === 1 ? 'Request' : 'Requests'} ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ' and more' : ''} of the page failed: browser_requests with that number shows what was asked and answered.`];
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
    if (await this.on<boolean>(objectId, OPENS_MENU)) throw new Refusal('A list like this opens a menu of the system, where agents cannot click. Nothing was chosen. Use browser_type with the number of the list (the combobox, not the option) and the text of the option.');
    const { x, y, width, height } = await this.boxOf(objectId);
    const at = { x: x + width / 2, y: y + height / 2 };
    await this.isFree(objectId, at);
    // The user sees what is about to be clicked.
    const line = { r: 224, g: 120, b: 40 };
    await this.quiet('Overlay.enable');
    await this.quiet('Overlay.highlightNode', { objectId, highlightConfig: { contentColor: { ...line, a: 0.15 }, borderColor: { ...line, a: 0.9 } } });
    await sleep(200);
    await this.quiet('Overlay.hideHighlight');
    await this.quiet('Overlay.disable');
    await this.isFree(objectId, at); // The page had that time to put something else there.
    const mouse = { ...at, button: 'left', clickCount: 1 };
    await besideFrames(this.body.contents, async () => {
      await this.move(0, signal, () => ask('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at }));
      await drawn(this.body.contents);
      await this.isFree(objectId, at); // It notices the mouse too.
      await this.move(1, signal, () => Promise.all([ask('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse }), ask('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse })]));
    });
    return about;
  }

  /** Nothing else is where the click would land. */
  private async isFree(objectId: string, { x, y }: { x: number; y: number }) {
    const covered = await this.on<{ what: string; isFrame: boolean } | null>(objectId, COVERED, x, y);
    if (!covered) return;
    const what = covered.what && ` (${visible(covered.what).slice(0, 80)})`;
    if (covered.isFrame) throw new Refusal(`A frame that shows another page is there${what}, and a click would go to that page. Agents cannot click in frames: open that page by itself, or ask the user to do it.`);
    throw new Refusal(`Something else is on top of this element${what}. Close that first, or look again with browser_read.`);
  }

  /** Without the keyboard: a key goes to what has the focus, and a page can give that to a frame of another site just before. */
  private async type(number: number, text: string, enter: boolean, signal: AbortSignal): Promise<string> {
    const { objectId, about } = await this.element(number);
    let how = '';
    await this.move(0, signal, async () => (how = await this.on<string>(objectId, WRITE, text)));
    if (how === 'none') throw new Refusal('There is no such option in this list. Look at it with browser_read.');
    if (how === 'moved') throw new Refusal('The page moved the focus away from this field, so nothing was typed.');
    if (how === 'other') throw new Refusal('This is not a field that takes text, or it is turned off.');
    if (enter && how === 'field') await this.move(0, signal, () => this.on(objectId, ENTER));
    return about;
  }

  /** The number of the first element that fits. */
  private async found(selector: string): Promise<number> {
    const { result, exceptionDetails } = (await within(this.body.ask('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})`, contextId: await this.world() }))) as { result: { objectId?: string }; exceptionDetails?: unknown };
    if (exceptionDetails) throw new Refusal('This is not a CSS selector.');
    if (!result.objectId) throw new Refusal('Nothing on the page fits this selector.');
    const { node } = (await within(this.body.ask('DOM.describeNode', { objectId: result.objectId }))) as { node: { backendNodeId: number } };
    return this.numberOf(node.backendNodeId);
  }

  /** In the document that is there now and in no other, not even when the page goes elsewhere this very moment. */
  private async runs(code: string, time: number, address: string, signal: AbortSignal) {
    const { body } = this;
    const { frameTree } = (await within(body.ask('Page.getFrameTree'))) as { frameTree: { frame: { id: string } } };
    const world = this.record.worldOf(frameTree.frame.id, hostIn(address));
    if (!world) throw new Refusal('The page is not ready for a script. Try it again.');
    this.check(signal);
    const stop = (this.script = new AbortController());
    body.forgetInput();
    this.isMoving = this.isScripted = true; // What it does is not a click of the user.
    this.scripted.add(new URL(address).origin);
    let ran: Awaited<ReturnType<typeof runIn>> | null = null;
    try {
      ran = await runIn(body.ask, world, code, time, AbortSignal.any([signal, stop.signal]));
    } catch (error) {
      this.check(signal);
      if (!/context|navigated|closed|find/i.test((error as Error).message)) throw error; // Otherwise the document is gone.
    } finally {
      this.script = null;
      this.isMoving = false;
      this.movedAt = Date.now();
      body.forgetInput();
    }
    await this.settle(signal);
    this.check(signal);
    this.wasElsewhere = false;
    const small = await this.small();
    if (!ran) return { said: ['The page went to another address before the script gave an answer.'], small };
    if (ran.isLate) return { said: [`The script was not ready after ${time / 1000} seconds. Puffin stopped it, but what it waits for can still come. Open the page again to be rid of it.`], small };
    return { page: ran.text, said: [...this.failed('failed'), ...(body.stuck() === 'hangs' ? [HANGS] : [])], small };
  }

  private hear(name: string, params: object) {
    if (!this.isOn) return;
    if (name === 'CSS.styleSheetAdded') {
      const { header } = params as { header: Sheet };
      return void this.sheets.set(header.styleSheetId, header);
    }
    if (name === 'Page.fileChooserOpened') return this.note('The page asked for a file from the computer of the user. Agents cannot give one: ask the user to do it.');
    this.record.hear(name, params);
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

/** What is there instead of the element, or null. A frame counts also inside the element. */
const COVERED = `function (x, y) {
  const said = (one) => one ? one.tagName.toLowerCase() + (one.id ? '#' + one.id : '') : '';
  let top = document.elementFromPoint(x, y);
  while (top && top.shadowRoot) {
    const inner = top.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === top) break;
    top = inner;
  }
  const frame = [top, this].find((one) => one && one.matches('${FRAMES}'));
  if (frame) return { what: said(frame), isFrame: true };
  const hit = this.getRootNode().elementFromPoint(x, y);
  if (hit && (hit === this || this.contains(hit) || hit.contains(this) || this.control === hit)) return null;
  return { what: said(hit), isFrame: false };
}`;

/** A list that shows one option, or an option in it. A list that shows several can be clicked. */
const OPENS_MENU = `function () {
  const list = this.closest('select');
  return !!list && !list.multiple && list.size <= 1;
}`;

/** In one go, so that the page cannot come in between. What it does when the field gets the focus has happened then. */
const WRITE = `function (text) {
  if (this.disabled || this.readOnly) return 'other';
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
  const active = this.getRootNode().activeElement;
  if (!active || (active !== this && !active.contains(this))) return 'moved';
  document.execCommand(text ? 'insertText' : 'delete', false, text);
  return 'field';
}`;

/** What the key Enter does in a field, for the page and by itself. */
const ENTER = `function () {
  const key = (name) => this.dispatchEvent(new KeyboardEvent(name, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, charCode: name === 'keypress' ? 13 : 0, bubbles: true, cancelable: true, composed: true }));
  if (key('keydown') && key('keypress')) {
    const { form } = this;
    if (this.matches('textarea')) document.execCommand('insertLineBreak');
    else if (!this.matches('input')) document.execCommand('insertParagraph');
    else {
      this.dispatchEvent(new Event('change', { bubbles: true }));
      if (form) {
        const button = [...form.elements].find((one) => one.matches('button, input') && ['submit', 'image'].includes(one.type));
        const fields = [...form.elements].filter((one) => one.matches('input') && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(one.type));
        if (button) button.click();
        else if (fields.length === 1) form.requestSubmit();
      }
    }
  }
  key('keyup');
}`;

export const whatOf = (job: BrowserJob): Wanted['what'] => (job.do === 'click' || job.do === 'type' ? 'act' : job.do === 'script' ? 'script' : job.do === 'requests' || job.do === 'styles' || (job.do === 'errors' && job.all) ? 'debug' : 'look');
const hostIn = (address: string) => (URL.canParse(address) ? new URL(address).host : '');
