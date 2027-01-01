import { WebContentsView, type AuthInfo, type DownloadItem, type Event, type Input, type Rectangle, type WebContents, type WebPreferences } from 'electron';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, visible, type BrowserEvent, type Page as Shown, type PageField, type Reach, type Refused } from '../../protocol/index.ts';
import { hostOf, shownAddress } from './addresses.ts';
import { FarHand } from './far-hand.ts';
import { fileName } from './file-name.ts';
import { Hand } from './hand.ts';
import { drawn, lookAt, within } from './point.ts';
import { ASKED, NO_PASSKEYS, noPasskeys, WITHOUT } from './passkeys.ts';
import type { Owner, Profile } from './profile.ts';
import type { Frame } from './viewers.ts';

/** How long after a click or key of the user a page may open or save something, in milliseconds. */
const FRESH = 2000;
/** How long a page may take to leave after a script of an agent ran in it, in milliseconds. */
const ENDS = 3000;
/** That wait for the user at the same time. */
const MOST_REFUSALS = 5;
const LONGEST_TEXT = 2000;
const STILL_QUALITY = 85;
/** How often a page is asked for a sign of life, in milliseconds. */
const BEAT = 1000;
/** After so many questions without an answer it hangs. Counted and not timed, so that sleep makes no difference. */
const MISSES = 5;
/** For what Chromium has to know before a pop-up loads, in milliseconds. */
const READY = 1000;
/** So many alerts of a page that is being left, and it does not let go. */
const MOST_KEPT = 5;

/** The profile refuses a camera and a microphone too. But on macOS 27 Chromium does not even ask it, and the page waits for ever (measured). */
const NO_CAMERA = `if (window.MediaDevices) MediaDevices.prototype.getUserMedia = { getUserMedia() { return Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); } }.getUserMedia;`;

/** With which the user does what was refused after all. `goes`: the page becomes another document with it. */
interface Allow {
  text: string;
  goes: boolean;
  act: () => void;
  /** It opens there, in the browser of the user on this computer. */
  outside?: string;
}

export interface Around {
  /** Something of this page is different. */
  changed(): void;
  pointed(found: Pick<Extract<BrowserEvent, { type: 'pointed' }>, 'still' | 'box' | 'pointed' | 'written'>): void;
  /** Asks the user where to, or gives it to the device where they clicked, and says what went wrong. */
  saves(item: DownloadItem, name: string, say: (text: string) => void): void;
  /** The user lets it open another page. */
  opens(address: string, from: Reach): void;
  /** It opened one itself, which can talk to it: a sign-in in a pop-up says that way that it is done. */
  popped(contents: WebContents): void;
  /** Whether there can be another page. */
  hasRoom(): boolean;
  /** In the browser of the user. */
  opensOutside(address: string): void;
  closed(): void;
  /** The user clicked in it on this computer. */
  focused(): void;
  /** Whether the window is on the screen. */
  isInSight(): boolean;
  /** For who follows it from afar. */
  frame(frame: Frame): void;
  /** The pictures of before have another size than it has now. */
  resized(): void;
  field(field: PageField | null): void;
  /** It asks the one who did something last, from afar, for a file. */
  asksFile(viewer: string, askId: string, isMany: boolean): void;
  /** Whether the window takes this key, and then the page does not see it. */
  takes(input: Input): boolean;
  /** The user clicked or typed on this host. */
  used(host: string): void;
  isSignedIn(address: string): Promise<boolean>;
}

/** One page: a view on the screen with a document from who knows where. All that it can do to the user passes here. */
export class Page implements Owner {
  readonly id = randomUUID();
  readonly view: WebContentsView;
  private readonly page: WebContents;
  private readonly shown: Pick<Shown, 'dialog' | 'problem'> = { dialog: null, problem: null };
  /** What did not happen and the user did not answer yet, the newest first. */
  private refusals: { refused: Refused; allow: Allow | null }[] = [];
  /** Of the navigation that comes next. */
  private startReach: Reach | null = null;
  /** Where the user or the page wanted to go last. The address of the document only changes once it is there. */
  private wanted: string | null = null;
  private isPointing = false;
  private hand: Hand | null = null;
  private inputAt = 0;
  private farHand: FarHand | null = null;
  /** Of the clicks and keys that Electron tells of next, so many were done from afar. */
  private known = 0;
  private isPlaced = false;
  /** Who wants to answer when the page asks for a file, in place of a dialog. */
  private readonly keepsFiles = new Set<'agent' | 'far'>();
  /** Frames that are in another process, by their id. */
  private readonly sessions = new Map<string, string>();
  private onAnswer: ((isYes: boolean) => void) | null = null;
  /** The navigation of now once more, for when the page first asks whether the user wants to leave. */
  private again: (() => void) | null = null;
  private mayLeave = false;
  /** The sandbox of its chat is on, and what an agent made or ran can be in this document. */
  private isConfined = false;
  /** The document that comes next is one that the user asked for. */
  private isByUser = false;
  private isNew = true;
  /** Questions for a sign of life since the last answer. */
  private missed = 0;
  private isHanging = false;
  /** What the user or the agent wanted last that needs the document of now to let go. A page that hangs then gets no say in it. */
  private wish: (() => void) | null = null;
  /** Dialogs of the page since then. */
  private kept = 0;
  private ending: Promise<void> | null = null;
  /** Its process ended, so there is no document. */
  private isGone = false;
  private beat?: NodeJS.Timeout;
  private isClosed = false;

  constructor(
    readonly projectId: string,
    readonly chatId: string | null,
    private readonly profile: Profile,
    private readonly around: Around,
    /** Of a pop-up: the page that opened it, and what Chromium made for it. */
    private readonly from?: { opener: Page; contents: WebContents },
  ) {
    this.view = new WebContentsView({ webPreferences: this.preferences(), ...(from && { webContents: from.contents }) });
    if (from) {
      // The opener can write in it and send it anywhere, so it is as far away and as closed.
      this.reach = from.opener.reach;
      this.isConfined = from.opener.isConfined;
    }
    this.view.setBackgroundColor('#ffffff');
    this.view.setVisible(false);
    this.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    this.page = this.view.webContents;
    this.page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    this.follow();
  }

  private preferences = (): WebPreferences => ({
    session: this.profile.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false, plugins: false, spellcheck: false,
    navigateOnDragDrop: false, disableHtmlFullscreenWindowResize: true, autoplayPolicy: 'document-user-activation-required', backgroundThrottling: false, enableWebSQL: false, disableBlinkFeatures: WITHOUT,
  });

  /** Where the user did the last thing in it: the connection from afar, or null for this computer. */
  by: string | null = null;

  /** The document that it has now, or that comes, was sent for with a form. */
  isForm = false;

  /** Of the document that is there now. The empty page is of the user. */
  reach: Reach = 'computer';

  /** Until then a pop-up loads nothing, because its first document would do what Puffin takes from pages. */
  ready: Promise<unknown> = Promise.resolve();

  /** Before anything is opened in it. The debugger only answers when there is a document, which a pop-up has. */
  async prepare() {
    const { page } = this;
    if (!this.from) await page.loadURL('about:blank');
    page.debugger.attach('1.3');
    page.debugger.on('message', (_, name, { sessionId, targetInfo }: { sessionId?: string; targetInfo?: { targetId: string } }) => {
      if (name === 'Target.detachedFromTarget') for (const [frame, session] of this.sessions) if (session === sessionId) this.sessions.delete(frame);
      if (name !== 'Target.attachedToTarget' || !sessionId) return;
      if (targetInfo) this.sessions.set(targetInfo.targetId, sessionId); // Of a frame it is the id of that.
      void this.trim(sessionId).catch(() => {}); // The frame can be gone.
    });
    page.debugger.on('message', (_, name, about: { backendNodeId?: number; mode: string }, session?: string) => name === 'Page.fileChooserOpened' && this.askedFile(about, session || undefined));
    page.debugger.on('message', (_, name, { backendNodeId }: { backendNodeId: number }) => {
      if (name === 'Overlay.inspectNodeRequested') void this.chosen(backendNodeId);
      if (name === 'Overlay.inspectModeCanceled') void this.point(false);
    });
    const trimmed = this.trim();
    this.ready = Promise.race([trimmed.catch(() => {}), sleep(READY)]);
    this.beat = setInterval(this.askForLife, BEAT);
    await trimmed;
  }

  // A page whose own code never stops does not leave, stop or answer. Chromium only notices that when the user clicks in it.

  private readonly askForLife = () => {
    // One that waits for the user in a dialog is not busy.
    if (this.isGone || this.ending || (this.shown.dialog && this.shown.dialog.kind !== 'leave')) return void (this.missed = 0);
    const { wish, kept } = this;
    const answered = (isFree: boolean) => {
      if (this.ending) return;
      this.missed = 0;
      if (isFree) this.wish = null; // It does that by itself.
      this.hangs(false);
    };
    // An error is an answer too, but it also comes when the page only starts to leave. And an alert after the question can keep it once more.
    void this.ask('Runtime.evaluate', { expression: '1' }).then(() => answered(this.wish === wish && this.kept === kept), () => answered(false));
    if (++this.missed > MISSES) this.hangs(true);
  };

  private hangs(isHanging: boolean) {
    if (this.isHanging === isHanging) return;
    this.isHanging = isHanging;
    if (isHanging && this.wish) return this.leave(this.wish);
    if (isHanging) this.hand?.hangs();
    this.around.changed();
  }

  /** Does what the document of now can hold up. When that hangs, its process ends first. */
  private leave(how: () => void) {
    this.wish = how;
    this.kept = 0;
    if (!this.isHanging && !this.ending) return how();
    void this.end().then(() => !this.isClosed && this.wish === how && how());
  }

  private end(): Promise<void> {
    const { page } = this;
    return (this.ending ??= (async () => {
      const gone = new Promise<void>((go) => page.once('render-process-gone', () => setImmediate(go)));
      page.forcefullyCrashRenderer();
      await Promise.race([gone, sleep(ENDS)]); // Only once it is gone, Electron can load again.
      this.ending = null;
      this.missed = 0;
      this.isHanging = false;
    })());
  }

  /** The user is done with a page that hangs. */
  private readonly halt = () => {
    this.wish = null;
    this.wanted ??= this.page.getURL();
    this.shown.problem = { code: 'offline', message: 'You stopped this page.', fix: 'It did not respond. Load it again to try once more.' };
    this.around.changed();
  };

  /** Waits until the page answers, or until it is certain that it does not. */
  private async heard() {
    let hasAnswered = false;
    void this.ask('Runtime.evaluate', { expression: '1' }).catch(() => {}).then(() => (hasAnswered = true));
    await sleep(5);
    while (!hasAnswered && !this.isHanging && !this.isGone && !this.shown.dialog && !this.isClosed) await sleep(50);
  }

  /** For an agent that opens an address: without a document there is nothing to follow. The empty one leaves the history again. */
  private async revive() {
    if (this.isHanging) await this.end();
    this.isBlank = true;
    await this.page.loadURL('about:blank');
  }

  private isBlank = false;

  isOf = (contents: WebContents | undefined) => contents === this.page;

  async state(): Promise<Shown> {
    const { page } = this;
    const address = this.shown.problem && this.wanted ? this.wanted : page.getURL();
    return {
      id: this.id, projectId: this.projectId, chatId: this.chatId,
      address: shownAddress(address), title: visible(page.getTitle()).slice(0, 300), reach: this.reach,
      isLoading: page.isLoadingMainFrame(), canGoBack: page.navigationHistory.canGoBack(), canGoForward: page.navigationHistory.canGoForward(),
      ...this.shown, isHanging: this.isHanging, refused: this.refusals[0]?.refused ?? null, alsoRefused: this.refusals.slice(1).map(({ refused }) => refused), agent: this.hand?.state ?? null, isPointing: this.isPointing, isSignedIn: await this.around.isSignedIn(address),
    };
  }

  /** The user goes there, or a page that is this far away sends them. */
  go(address: string, from: Reach = 'computer') {
    this.answer(false);
    this.again = () => this.go(address, from);
    this.startReach = from;
    this.begin(address);
    this.leave(() => void this.page.loadURL(address).catch(() => {})); // `did-fail-load` says it too.
  }

  step(to: 'back' | 'forward' | 'reload' | 'stop') {
    const { page } = this;
    if (to === 'stop') {
      if (this.isHanging) return this.leave(this.halt);
      page.stop();
      this.wish = this.halt; // It may be too busy to hear that.
      this.kept = 0;
      this.answer(false);
      return;
    }
    this.answer(false); // It waits for an answer that nobody will give.
    if (to === 'reload' && this.wanted && this.shown.problem) return this.go(this.wanted);
    // Chromium wants to ask first whether it may send the form once more. Electron cannot ask that, and the page would hang.
    if (to === 'reload' && this.isForm) return this.go(page.getURL().split('#')[0]!);
    this.again = () => this.step(to);
    this.startReach = 'computer';
    this.begin(null);
    this.leave(() => {
      if (to === 'back') page.navigationHistory.goBack();
      else if (to === 'forward') page.navigationHistory.goForward();
      else page.reload();
    });
  }

  place(at: (Rectangle & { radius: number }) | null) {
    const { width, height } = this.view.getBounds();
    if (at) {
      const { radius, ...bounds } = at;
      this.view.setBounds(bounds);
      this.view.setBorderRadius(radius);
    }
    this.isPlaced = at !== null;
    if (this.farHand) this.farHand.here(at !== null && (Math.round(at.width) !== width || Math.round(at.height) !== height));
    else this.show();
  }

  /** The window came on the screen or went from it. */
  seen() {
    this.farHand?.here(false);
  }

  /** Nobody here sees it with the size of another device. */
  private show() {
    this.view.setVisible(this.isPlaced && !this.farHand?.isAway);
  }

  /** For the user on another device. */
  get far(): FarHand {
    return (this.farHand ??= new FarHand({
      contents: this.page,
      ask: this.ask,
      sessions: this.sessions,
      isHere: () => this.isPlaced && this.around.isInSight(),
      show: () => this.isClosed || this.show(),
      isDeaf: () => this.isClosed || this.isGone || this.isHanging || (this.shown.dialog !== null && this.shown.dialog.kind !== 'leave'),
      isPointing: () => this.isPointing,
      expect: (inputs) => (this.known = inputs),
      acted: (viewer) => {
        this.by = viewer;
        if (!this.isPointing && (this.hand?.isUser(true) ?? true)) this.touched();
      },
      keepFiles: (isOn) => this.keepFiles('far', isOn),
      frame: (frame) => this.around.frame(frame),
      resized: () => this.around.resized(),
      field: (field) => this.around.field(field),
    }));
  }

  /** The user clicked or typed, for certain. */
  private touched() {
    this.inputAt = Date.now();
    if (URL.canParse(this.page.getURL())) this.around.used(hostOf(new URL(this.page.getURL())));
  }

  private keepFiles(who: 'agent' | 'far', isOn: boolean) {
    if (isOn === this.keepsFiles.has(who)) return;
    if (isOn) this.keepsFiles.add(who);
    else this.keepsFiles.delete(who);
    for (const session of [undefined, ...this.sessions.values()]) void this.ask('Page.setInterceptFileChooserDialog', { enabled: this.keepsFiles.size > 0 }, session).catch(() => {});
  }

  /** It asks for a file, and no dialog opened for that. */
  private askedFile({ backendNodeId, mode }: { backendNodeId?: number; mode: string }, session?: string) {
    if (this.hand?.holds) return this.hand.note('The page asked for a file from the computer of the user. Agents cannot give one: ask the user to do it.');
    if (this.by === null) return this.refuse('This page asked for a file, just after an agent or another device used it, so Puffin opened nothing. Click there again in a few seconds.');
    if (backendNodeId === undefined) return this.refuse('This page asked for a file in a way that only works on the computer that Puffin is on.');
    this.around.asksFile(this.by, this.far.asksFile(backendNodeId, session), mode !== 'selectSingle');
  }

  focus() {
    this.page.focus();
  }

  async still(): Promise<string | null> {
    const picture = await within(this.page.capturePage()).catch(() => null);
    return !picture || picture.isEmpty() ? null : `data:image/jpeg;base64,${picture.toJPEG(STILL_QUALITY).toString('base64')}`;
  }

  answer(isYes: boolean) {
    const { onAnswer } = this;
    if (!onAnswer) return;
    this.shown.dialog = this.onAnswer = null;
    onAnswer(isYes);
    this.around.changed();
  }

  allow(refusedId: string) {
    const one = this.refusals.find(({ refused }) => refused.id === refusedId);
    if (one?.allow?.outside && this.by !== null) throw new ProblemError('only-there', 'This opens in another browser on the computer that Puffin is on.', `Open ${shownAddress(one.allow.outside)} in the browser of this device yourself, or do it there.`);
    this.dismiss(refusedId);
    if (one?.allow?.goes) this.take(true);
    one?.allow?.act();
  }

  dismiss(refusedId = this.refusals[0]?.refused.id) {
    this.refusals = this.refusals.filter(({ refused }) => refused.id !== refusedId);
    this.around.changed();
  }

  close() {
    if (this.isClosed) return;
    this.isClosed = true;
    this.page.close({ waitForBeforeUnload: false });
  }

  /** For the agent of its chat. */
  handOf(): Hand {
    return (this.hand ??= new Hand({
      contents: this.page,
      ask: this.ask,
      state: () => this.state(),
      stuck: () => (this.isHanging ? 'hangs' : this.isGone ? 'gone' : null),
      heard: () => this.heard(),
      revive: () => this.revive(),
      go: (address) => this.go(address),
      isSignedIn: (address) => this.around.isSignedIn(address),
      reachOf: (url) => (this.isConfined ? Promise.resolve(this.profile.knownOf(hostOf(url))) : this.profile.reachOf(hostOf(url))),
      confine: (isConfined) => {
        this.isConfined = isConfined;
        if (isConfined) for (const { origin } of this.page.mainFrame.framesInSubtree) this.profile.touch(origin);
      },
      sweep: (origins, isNew) => void this.sweep(origins, isNew),
      keepFiles: (isOn) => this.keepFiles('agent', isOn),
      forgetInput: () => (this.inputAt = 0),
      changed: () => this.isClosed || this.around.changed(),
    }));
  }

  /** The agent hears nothing more of it. */
  handOver() {
    this.hand?.over();
  }

  giveBack() {
    this.hand?.giveBack();
  }

  /** What the user does with the bar around the page, and not in it. `isNext`: with it comes another document, which is theirs. */
  take(isNext = false) {
    this.hand?.take();
    this.isByUser = isNext;
  }

  /** After a turn: nothing that an agent began goes on by itself. With `isNew` the page is loaded again too, and then the server answers and no worker. */
  private async sweep(origins: string[], isNew: boolean) {
    await Promise.race([this.profile.sweep(origins).then(() => this.stopWorkers(this.profile.withTouched(origins))), sleep(ENDS)]);
    if (isNew && !this.isClosed) await this.renew();
  }

  /** Whether nothing runs any more of what an agent in the sandbox can have left. */
  isWithoutWorkers(): Promise<boolean> {
    const origins = this.profile.withTouched([]);
    // One that a page of the user holds too goes on, with the code that it began with.
    if (this.page.getAllSharedWorkers().some(({ url }) => !URL.canParse(url) || [...origins, 'null'].includes(new URL(url).origin))) return Promise.resolve(false);
    return Promise.race([this.stopWorkers(origins).then(() => this.stopWorkers(origins)), sleep(ENDS).then(() => false)]);
  }

  /** One that is busy goes on for minutes after it was removed. Says whether there was none. */
  private async stopWorkers(origins: string[]): Promise<boolean> {
    let isNone = true;
    const { debugger: devtools } = this.page;
    const hear = (_: unknown, name: string, { versions = [] }: { versions?: { versionId: string; scriptURL: string; runningStatus: string }[] }) => {
      if (name !== 'ServiceWorker.workerVersionUpdated') return;
      for (const { versionId, scriptURL, runningStatus } of versions) {
        if (runningStatus !== 'stopped' && URL.canParse(scriptURL) && origins.includes(new URL(scriptURL).origin)) {
          isNone = false;
          void this.ask('ServiceWorker.stopWorker', { versionId }).catch(() => {});
        }
      }
    };
    devtools.on('message', hear);
    try {
      await this.ask('ServiceWorker.enable');
      await sleep(200); // It tells of each one by itself, and one that was just starting a moment later.
      await this.ask('ServiceWorker.disable');
      return isNone;
    } catch {
      return false; // The page is gone.
    } finally {
      devtools.off('message', hear);
    }
  }

  /** The same address as a new document, so that nothing of a script goes on. */
  private async renew() {
    const { page } = this;
    const address = page.getURL();
    let isThere = false;
    page.once('did-navigate', () => (isThere = true));
    this.mayLeave = true;
    this.step('reload');
    await sleep(ENDS);
    if (isThere || this.isClosed || page.getURL() !== address) return;
    // It is so busy that it does not even leave.
    await this.end();
    if (!this.isClosed) this.go(address);
  }

  // What the profile asks.

  mayVisit = async (url: URL): Promise<boolean> => {
    if (this.hand && !(await this.hand.mayVisit(url))) return false;
    const { opener } = this.from ?? {};
    if (this.isFresh() || !opener?.hand?.holds || !opener.hand.isWarm || (await opener.hand.isAllowed(url))) return true;
    this.refuse(`The page that opened this one wanted to send it to ${url.host} while an agent used it.`, { text: 'Open it', goes: true, act: () => this.go(url.href) });
    return false;
  };

  mayFrame = (url: URL): Promise<boolean> => this.hand?.mayFrame(url) ?? Promise.resolve(true);

  isBound = async (isPage: boolean) => {
    const address = this.page.getURL();
    return this.isConfined && !(isPage && this.isByUser) && /^https?:/.test(address) && (await this.profile.originOf(hostOf(new URL(address)))) === 'computer';
  };

  get isInSandbox() {
    return this.isConfined;
  }

  isTouched = (isPage: boolean) => this.isConfined && !(isPage && this.isByUser);

  isAt = (origin: string | undefined) => URL.canParse(this.page.getURL()) && new URL(this.page.getURL()).origin === origin;

  /** For a worker, which can belong to several pages. */
  isBoundAt = (origin: string) => this.isConfined && this.isAt(origin);

  mayAsk = async (url: URL, isPage: boolean): Promise<boolean> => {
    if (isPage && this.hand?.holds) return this.hand.mayVisit(url);
    if (await this.hand?.isAllowed(url)) return true;
    if (this.stopped.has(url.host)) return false;
    if (this.refusals.length >= MOST_REFUSALS) return false; // It is said when there is room, and pushes nothing out before it was read.
    this.stopped.add(url.host);
    const text = `This page wanted ${isPage ? 'to open' : 'something from'} ${url.host}. An agent worked on it with the sandbox on, so it did not get there.`;
    const allow = isPage ? { text: 'Open it', goes: true, act: () => this.go(url.href) } : { text: 'Load the page with that', goes: true, act: () => this.step('reload') };
    this.refuse(text, allow, `The page wanted something from ${url.host}, and did not get it: the sandbox is on, and the user did not allow that site. If it matters, open that site with browser_open once, which asks the user, and then load the page again.`);
    return false;
  };

  /** Hosts that it did not reach, each said once. */
  private readonly stopped = new Set<string>();

  startedFrom(): Reach | null {
    const from = this.startReach;
    this.startReach = null;
    return from;
  }

  refusedRequest(url: URL, reach: Reach, isPage: boolean) {
    const where = reach === 'computer' ? 'on this computer' : 'in your own network';
    const who = this.reach === 'internet' || isPage ? 'A page from the internet' : 'This page';
    if (isPage) this.refuse(`${who} wanted to open ${shownAddress(url.href)}, which is ${where}.`, { text: 'Open it', goes: true, act: () => this.go(url.href) });
    else this.refuse(`${who} wanted something from ${url.host}, which is ${where}. It did not get it.`);
  }

  download(event: Event, item: DownloadItem) {
    const name = fileName(item.getFilename());
    if (!this.isFresh()) {
      event.preventDefault();
      return this.refuse(`This page wanted to save “${name}” on your computer without a click of you.`);
    }
    this.inputAt = 0; // One click saves one file.
    this.around.saves(item, name, (text) => this.refuse(text));
  }

  private isFresh = () => Date.now() - this.inputAt < FRESH;

  /** Said once for each document, and again when the user clicks for it again. */
  private saidPasskey = false;

  private askedPasskey() {
    if (this.saidPasskey && !this.isFresh()) return;
    this.saidPasskey = true;
    const address = this.page.getURL();
    const outside = /^https?:/.test(address) ? { text: 'Open in your own browser', goes: false, act: () => this.around.opensOutside(address), outside: address } : undefined;
    this.refuse(noPasskeys(outside ? new URL(address) : null), outside, 'The page asked for a passkey. They do not work in this browser. Use another way to sign in, or ask the user to sign in on the page.');
  }

  private refuse(text: string, allow?: Allow, forAgent = text) {
    if (this.isClosed) return;
    this.hand?.note(forAgent);
    // Several can come at the same moment, and each is said once. The same one again takes the place of the first.
    const others = this.refusals.filter(({ refused }) => refused.text !== text);
    this.refusals = [{ refused: { id: randomUUID(), text, allow: allow?.text ?? null }, allow: allow ?? null }, ...others].slice(0, MOST_REFUSALS);
    this.around.changed();
  }

  /** Something new begins, so what was said of the last one is over. */
  private begin(address: string | null) {
    this.wanted = address;
    this.refusals = [];
    this.shown.problem = null;
    this.around.changed();
  }

  private popped(contents: WebContents) {
    this.around.popped(contents);
    return contents;
  }

  private follow() {
    const { page } = this;
    const changed = () => this.isClosed || this.around.changed();
    for (const event of ['did-start-loading', 'did-stop-loading'] as const) page.on(event as 'did-start-loading', changed);
    page.on('did-navigate-in-page', () => {
      this.startReach = null;
      this.isByUser = false;
      changed();
    });
    page.on('page-title-updated', changed);
    page.on('console-message', ({ message }) => message === ASKED && this.askedPasskey());

    // Whoever navigates, only to a web page. Where to is looked at with the request itself.
    page.on('will-frame-navigate', (event) => {
      const { protocol } = new URL(event.url);
      if (event.isMainFrame) this.isByUser = false;
      if (['http:', 'https:'].includes(protocol) || (!event.isMainFrame && ['about:', 'blob:', 'data:'].includes(protocol))) {
        if (!event.isMainFrame) return;
        this.wanted = event.url;
        this.again = () => this.go(event.url, this.reach);
        return;
      }
      event.preventDefault();
      this.refuse(protocol === 'file:' ? 'This page wanted to open a file of your computer. The browser never does that.' : `This page wanted to open another program, with an address that begins with “${visible(protocol).slice(0, 40)}”.`);
    });
    page.setWindowOpenHandler(({ url }) => {
      const isWeb = /^https?:/i.test(url);
      // Many sites open an empty one first, so that it comes with the click, and send it on to the sign-in later.
      const isEmpty = url === '' || url === 'about:blank';
      if (this.isFresh() && (isEmpty || (isWeb && !(this.isConfined && this.profile.knownOf(hostOf(new URL(url))) !== 'computer')))) {
        this.inputAt = 0;
        if (!this.around.hasRoom()) return { action: 'deny' };
        return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: { webPreferences: this.preferences() }, createWindow: (options) => this.popped((options as { webContents: WebContents }).webContents) }; // Electron gives it, and its types do not say so.
      }
      if (isWeb && this.hand?.holds && this.hand.isWarm) {
        this.hand.note('The page opened a new page. It opens in the place of this one. If it is for signing in, ask the user to do that on the page: for them it opens beside it, and can tell this page that it is done.');
        this.go(url, this.reach);
      } else if (isWeb) this.refuse(`This page wanted to open ${shownAddress(url)} in a new page${this.isFresh() ? '. An agent worked on it with the sandbox on, so Puffin asks you first' : ', without a click of you'}.`, { text: 'Open it', goes: false, act: () => this.around.opens(url, this.reach) });
      else this.refuse('This page wanted to open a new page that is not on the web.');
      return { action: 'deny' };
    });
    page.on('did-navigate', (_, address, code) => {
      this.mayLeave = this.isGone = false;
      this.missed = 0;
      this.isHanging = false;
      if (!this.ending) this.wish = null;
      if (this.isByUser) this.isConfined = this.isByUser = false;
      this.stopped.clear();
      this.saidPasskey = false;
      this.startReach = null; // Going back can need no request.
      void this.point(false);
      const url = URL.canParse(address) ? new URL(address) : null;
      const isWeb = url?.protocol === 'http:' || url?.protocol === 'https:';
      if (this.isNew && isWeb) {
        this.isNew = false;
        page.navigationHistory.clear(); // Nobody goes back to the empty page of the start.
      } else if (this.isBlank && isWeb) page.navigationHistory.removeEntryAtIndex(page.navigationHistory.getActiveIndex() - 1);
      if (isWeb) this.isBlank = false;
      // Until it is certain, it is far away.
      if (isWeb) {
        this.reach = 'internet';
        void this.profile.originOf(hostOf(url)).then((reach) => {
          if (page.getURL() !== address) return;
          this.reach = reach;
          changed();
        });
      }
      const fault = isWeb && (code === 502 || code === 403) ? this.profile.faultOf(url) : null;
      this.shown.problem = fault ? { code: 'offline', message: fault, fix: null } : null;
      this.wanted = address;
      changed();
    });
    page.on('did-fail-load', (_, code, name, address, isMainFrame) => {
      if (!isMainFrame || code === -3 || code === -20) return; // Stopped, or refused and said already.
      const url = URL.canParse(address) ? new URL(address) : null;
      this.wanted = address;
      this.shown.problem = { code: 'offline', message: (url && this.profile.faultOf(url)) ?? `This page could not be opened (${name}).`, fix: null };
      changed();
    });
    page.on('certificate-error', (event, address, error, certificate, answer, isMainFrame) => {
      event.preventDefault();
      const url = new URL(address);
      const isAccepted = this.profile.hasAccepted(url.hostname, certificate.fingerprint);
      setImmediate(() => answer(isAccepted)); // Inside this event, an answer could crash Electron and with it all of Puffin.
      if (isAccepted || !isMainFrame) return;
      // The answer of the page to who may accept it: only what runs on this computer.
      void this.profile.originOf(hostOf(url)).then((reach) => {
        const accept = { text: 'Trust it until Puffin quits', goes: true, act: () => (this.profile.accept(url.hostname, certificate.fingerprint), this.go(address)) };
        this.refuse(`${url.host} does not prove that it is ${url.hostname} (${error.replace('net::', '')}).${reach === 'computer' ? ' For a server of your own on this computer that is normal.' : ''}`, reach === 'computer' ? accept : undefined);
      });
    });
    // The first one would be taken by itself, and with it a page would know who the user is.
    page.on('select-client-certificate', (event, _address, _list, choose) => {
      event.preventDefault();
      (choose as () => void)();
    });
    page.on('login', (event, _request, about: AuthInfo, answer) => {
      event.preventDefault();
      if (this.profile.isDoor(about)) return answer(...this.profile.keys());
      answer();
      this.refuse(`${visible(about.host)} asks for a name and password in a way that this browser does not show.`);
    });
    page.on('before-input-event', (event, input) => this.around.takes(input) && event.preventDefault());
    page.on('input-event', (_, { type }) => {
      if (type !== 'mouseDown' && type !== 'rawKeyDown' && type !== 'keyDown' && type !== 'touchStart' && type !== 'gestureTap') return;
      if (this.known > 0) return void this.known--;
      if (this.isPointing) return; // Chromium keeps that click from the page.
      const isCertain = this.hand?.isUser() ?? true;
      if (this.hand?.state !== 'uses') {
        this.by = null;
        this.farHand?.keepFiles(false);
      }
      if (type === 'mouseDown' && this.hand?.state !== 'uses') this.around.focused();
      if (isCertain) this.touched();
    });
    page.on('render-process-gone', () => {
      if (this.isClosed) return;
      this.shown.dialog = this.onAnswer = null;
      this.isPointing = false;
      this.isGone = true;
      if (this.ending) return; // Puffin did that, and something else comes.
      this.shown.problem = { code: 'offline', message: 'This page crashed.', fix: 'Load it again.' };
      changed();
    });
    page.on('destroyed', () => {
      this.isClosed = true;
      clearInterval(this.beat);
      this.farHand?.close();
      this.around.closed();
    });

    // What Electron does by itself is a dialog of the system, over everything. `prompt` it does not have.
    page.removeAllListeners('-run-dialog');
    page.on('-run-dialog' as 'did-finish-load', ((about: { dialogType: string; messageText: string }, answer: (isYes: boolean, text: string) => void) => {
      if (this.wish) {
        answer(false, ''); // It does not keep who already left, and one that asks over and over does not leave by itself.
        if (++this.kept >= MOST_KEPT) this.hangs(true);
        return;
      }
      if (this.hand?.holds) {
        this.hand.note(`The page ${about.dialogType === 'confirm' ? 'asked, and Puffin answered no' : 'said'}: “${visible(about.messageText).slice(0, LONGEST_TEXT)}”`);
        return answer(false, '');
      }
      this.onAnswer?.(false);
      this.onAnswer = (isYes) => answer(isYes, '');
      this.shown.dialog = { kind: about.dialogType === 'confirm' ? 'confirm' : 'alert', text: visible(about.messageText).slice(0, LONGEST_TEXT) };
      changed();
    }) as never);
    page.on('-cancel-dialogs' as 'did-finish-load', () => {
      this.shown.dialog = this.onAnswer = null;
      changed();
    });
    // Electron wants to hear at once whether it may leave. So it stays, and goes after a yes.
    page.on('will-prevent-unload', (event) => {
      if (this.mayLeave) return event.preventDefault();
      if (this.hand?.holds) return this.hand.note('The page says that something on it is not saved, so it stayed open. Ask the user to leave it.');
      const { again } = this;
      this.onAnswer = (isYes) => {
        if (!isYes) return;
        this.mayLeave = true;
        again?.();
      };
      this.shown.dialog = { kind: 'leave', text: '' };
      changed();
    });
  }

  /** Async, so that a page that is gone is an answer too. Electron throws, and from a timer that would be a crash. */
  private readonly ask = async (name: string, params: object = {}, session?: string) => (await this.page.debugger.sendCommand(name, params, session)) as unknown;

  /** Chromium draws the outline and takes the click, so the page notices nothing of it. */
  async point(isOn: boolean) {
    if (this.isClosed || isOn === this.isPointing) return;
    this.isPointing = isOn;
    this.around.changed();
    try {
      if (isOn) {
        await within(this.ask('DOM.enable'));
        await within(this.ask('Overlay.enable'));
      }
      const line = { r: 60, g: 110, b: 240 };
      await within(this.ask('Overlay.setInspectMode', { mode: isOn ? 'searchForNode' : 'none', highlightConfig: { showInfo: false, contentColor: { ...line, a: 0.25 }, paddingColor: { ...line, a: 0.25 }, borderColor: { ...line, a: 0.9 } } }));
      if (!isOn) {
        await within(this.ask('Overlay.disable'));
        await within(this.ask('DOM.disable'));
      }
    } catch {
      this.isPointing = false; // The page is gone, or does not answer.
      this.around.changed();
    }
  }

  private async chosen(node: number) {
    if (!this.isPointing) return;
    const address = this.page.getURL();
    try {
      await this.ask('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} });
      await this.ask('Overlay.hideHighlight');
      await drawn(this.page); // Otherwise the outline is in both pictures.
      const still = await this.still();
      const { source: written, ...found } = await lookAt(this.page, this.ask, node);
      if (this.isPointing && this.page.getURL() === address) this.around.pointed({ still, ...found, written });
    } catch {
      this.refuse('Puffin could not see what this is. It cannot point inside a frame that shows another page.');
    } finally {
      await this.point(false);
    }
  }

  /** What a page would get from Chromium and not from Puffin, also in a frame. `print` opens a dialog of the system without asking anybody. */
  private async trim(sessionId?: string) {
    const ask = (name: string, params: object) => this.ask(name, params, sessionId);
    await ask('Page.enable', {});
    await ask('Page.addScriptToEvaluateOnNewDocument', { source: `window.print = () => {};\n${NO_CAMERA}\n${NO_PASSKEYS}`, runImmediately: true });
    await ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe' }, { exclude: true }] });
    if (sessionId && this.keepsFiles.size) await ask('Page.setInterceptFileChooserDialog', { enabled: true });
    if (sessionId) await ask('Runtime.runIfWaitingForDebugger', {});
  }
}
