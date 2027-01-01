import { BrowserWindow, dialog, nativeTheme, Notification, shell, type IpcMainEvent, type IpcMainInvokeEvent, type Session } from 'electron';
import { join } from 'node:path';
import { Me, PAIR_FRAGMENT, PRODUCT, Problem, REMOTE_PATHS, SignedOff, type AwayState, type Other } from '../../protocol/index.ts';
import { fileName } from '../browser/file-name.ts';
import { Downloads } from '../browser/save.ts';
import { recoverPage } from '../recover.ts';
import { Route, sessionOf } from './route.ts';

// The window of a Puffin on another Mac. It shows the page which that Puffin serves, and that page is a stranger on this Mac: it
// stays at its own address, and reaches nothing here but what `preload.ts` gives it.

/** Between the tries while nobody answers, in milliseconds. The last one for all that follow. */
const AGAIN = [1000, 2000, 4000, 8000, 15_000];
/** How long one try can take. */
const ANSWER = 15_000;
/** Before the window says that it waits. Mostly the page is there sooner. */
const SOON = 800;
/** So long after a click or key the page can ask for something that only the user may want. */
const FRESH = 5000;
const LONGEST_LINK = 10_000;

export interface OtherWindowOptions {
  /** The data folder. */
  folder: string;
  /** The address of our own page, without what it says. */
  awayPage: string;
  /** What the user calls this Mac. */
  computer: string;
  /** In a test run no window ever shows. */
  isHidden: boolean;
  /** How it comes: in front, behind what is there, or not on the screen until `show`, such as when Puffin opens at login. */
  comes: 'front' | 'behind' | 'quiet';
  front(window: BrowserWindow): void;
  /** What the other Mac is called there, each time that its page is loaded and this Mac is signed in. */
  onSignedIn(name: string): void;
  /** Its page added this Mac there just now. */
  onPaired(): void;
  /** Whether its page asked for that without a clear answer so far. */
  onAsking(isAsking: boolean): void;
  onClosed(): void;
}

/** What a Puffin answers, and null for anything else: something else can be at its address by now. */
function replyIn(text: string): { value?: unknown; isNotPaired: boolean } | null {
  try {
    const reply = JSON.parse(text) as { ok?: unknown; value?: unknown; problem?: unknown } | null;
    if (reply?.ok === true) return { value: reply.value, isNotPaired: false };
    return reply?.ok === false ? { isNotPaired: Problem.safeParse(reply.problem).data?.code === 'not-paired' } : null;
  } catch {
    return null;
  }
}

/** Takes this Mac from the devices there. Whether it is certain that it is none any more. */
export async function signOff({ id, address, usedAt, isAsking }: Pick<Other, 'id' | 'address' | 'usedAt'> & { isAsking: boolean }, longest: number): Promise<boolean> {
  let route: Route | null = null;
  try {
    // Without the cookie that Mac would say that it does not know this one, also when it is still in the list there.
    const hasCookie = (await sessionOf(id).cookies.get({})).some(({ name }) => name.startsWith('__Host-puffin-'));
    if (!hasCookie) return usedAt === null && !isAsking;
    route = await Route.open(id, address);
    const { status, text } = await route.askMe('DELETE', longest);
    // The cookie is of before what its page asked last, so the answer says nothing of that.
    if (isAsking) return false;
    const reply = replyIn(text);
    return status === 200 ? SignedOff.safeParse(reply?.value).success : status === 401 && reply?.isNotPaired === true; // It was removed there before.
  } catch {
    return false;
  } finally {
    route?.close();
  }
}

/** All that its page kept on this Mac. The folder goes at the next start, because Chromium still has it open. */
export async function clear(id: string) {
  const own = sessionOf(id);
  await Promise.all([own.clearStorageData(), own.clearCache(), own.clearAuthCache()]);
  await own.cookies.flushStore();
}

type Found = 'there' | Exclude<AwayState, 'looking' | 'failing'>;

export class OtherWindow {
  readonly window: BrowserWindow;
  private readonly session: Session;
  private readonly origin: string;
  private readonly route: Promise<Route>;
  /** Of a pairing link, until the page has it. */
  private code: string | null;
  /** This Mac is paired there, as far as the last answer said. */
  isSignedIn = false;
  private isClosing = false;
  /** Of the app itself, or null while the page of the other Mac is there. */
  private away: AwayState | null = null;
  private round = 0;
  private tries = 0;
  private again: NodeJS.Timeout | undefined;
  private soon: NodeJS.Timeout | undefined;
  private inputAt = 0;
  private notice: Notification | null = null;
  private isReady = false;
  /** The requests of its page to add this Mac there that had no clear answer. One of before this start has no number. */
  private readonly asking: Set<number>;
  private mayShow: boolean;

  constructor(
    private other: Pick<Other, 'id' | 'name' | 'address'> & { isAsking: boolean },
    code: string | null,
    private readonly options: OtherWindowOptions,
  ) {
    this.origin = other.address;
    this.code = code;
    this.asking = new Set(other.isAsking ? [-1] : []);
    this.mayShow = !options.isHidden && options.comes !== 'quiet';
    this.session = sessionOf(other.id);
    this.route = Route.open(other.id, other.address);
    this.window = new BrowserWindow({
      title: this.title,
      width: 1440,
      height: 900,
      minWidth: 480,
      minHeight: 400,
      show: false,
      // The bar of the system, and not one that the page draws: it always says truly which Mac this is.
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#171d1e' : '#e4eff1',
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/other.cjs'),
        additionalArguments: [`--puffin-name=${encodeURIComponent(options.computer)}`, `--puffin-away=${encodeURIComponent(options.awayPage)}`],
        session: this.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        disableDialogs: true, // Of the page, which could go on with them for ever.
        backgroundThrottling: !options.isHidden,
      },
    });
    this.guardSession();
    this.guardPage();
    this.followWindow();
    recoverPage(this.window, () => void this.look(), () => void this.showAway('failing'));
    this.soon = setTimeout(() => this.away === null && void this.showAway('looking'), SOON);
    void this.look();
  }

  /** The address comes first: nobody else can have that, and the name is what the other side says, until the user gives one. */
  private get title() {
    return [...new Set([this.host, this.other.name, PRODUCT])].join(' – ');
  }

  private get host() {
    return new URL(this.origin).host;
  }

  rename(name: string) {
    this.other = { ...this.other, name };
    this.window.setTitle(this.title);
    if (this.away) void this.showAway(this.away);
  }

  /** To the front, or for the first time on the screen. */
  show() {
    this.mayShow = !this.options.isHidden;
    if (this.mayShow && this.isReady) this.options.front(this.window);
  }

  /** With a new link, for when this Mac is not signed in there (any more). */
  pairWith(code: string | null) {
    if (this.isSignedIn || code === null) return;
    this.code = code;
    void this.look();
  }

  close() {
    if (!this.window.isDestroyed()) this.window.close();
  }

  menu(commandId: string) {
    if (!this.away) this.window.webContents.send('other:menu', commandId);
  }

  awake() {
    if (this.away) void this.look();
    else this.window.webContents.send('other:awake');
  }

  // ---- Who asks ----

  /** Only the page of the other Mac, in this window. Not a frame in it, and not another window. */
  isPage = (event: IpcMainEvent | IpcMainInvokeEvent) => this.isMine(event) && URL.canParse(event.senderFrame!.url) && new URL(event.senderFrame!.url).origin === this.origin;
  /** Only the page of the app itself, in this window. */
  isAway = (event: IpcMainEvent | IpcMainInvokeEvent) => this.isMine(event) && event.senderFrame!.url.split('?')[0] === this.options.awayPage;
  private isMine = (event: IpcMainEvent | IpcMainInvokeEvent) => !this.window.isDestroyed() && event.senderFrame !== null && event.senderFrame === this.window.webContents.mainFrame;

  /** Whether the user just did something in it. One click is for one thing. */
  private takeInput(): boolean {
    const isFresh = Date.now() - this.inputAt < FRESH;
    this.inputAt = 0;
    return isFresh;
  }

  async openLink(address: unknown) {
    if (typeof address !== 'string' || address.length > LONGEST_LINK || !URL.canParse(address)) return;
    const { protocol, href } = new URL(address);
    if (['http:', 'https:', 'mailto:'].includes(protocol) && this.takeInput()) await shell.openExternal(href);
  }

  notify(next: unknown) {
    this.notice?.close();
    this.notice = null;
    if (typeof next !== 'object' || next === null) return;
    const { title, text } = next as { title?: unknown; text?: unknown };
    if (typeof title !== 'string' || typeof text !== 'string') return;
    const mine = new Notification({ title: `${this.other.name}: ${title.slice(0, 200)}`, subtitle: this.host, body: text.slice(0, 500), silent: true });
    const tell = (what: 'shown' | 'failed' | 'clicked') => !this.window.isDestroyed() && this.window.webContents.send('other:notice', what);
    mine.on('show', () => tell('shown'));
    mine.on('failed', () => tell('failed'));
    mine.on('click', () => {
      this.show();
      tell('clicked');
    });
    this.notice = mine; // The system forgets the click of one that nothing holds.
    mine.show();
  }

  // ---- Finding the other Mac ----

  /** Looks who answers there, and goes to the page or says why not. */
  async look() {
    clearTimeout(this.again);
    const round = ++this.round;
    const found = await this.find();
    if (round !== this.round || this.window.isDestroyed()) return;
    if (found !== 'there') return this.lost(found);
    clearTimeout(this.soon);
    this.away = null;
    // When it fails after all, `did-fail-load` says so.
    await this.window.loadURL(`${this.origin}/${this.code === null ? '' : `#${PAIR_FRAGMENT}${this.code}`}`).catch(() => {});
  }

  private lost(why: Exclude<Found, 'there'>) {
    if (this.away !== why) void this.showAway(why);
    clearTimeout(this.again);
    if (why !== 'stranger') this.again = setTimeout(() => void this.look(), AGAIN[Math.min(this.tries++, AGAIN.length - 1)]);
  }

  private async showAway(state: AwayState) {
    clearTimeout(this.soon);
    this.away = state;
    await this.window.loadURL(`${this.options.awayPage}?${new URLSearchParams({ state, name: this.other.name }).toString()}`).catch(() => {});
  }

  private async find(): Promise<Found> {
    try {
      const { status, text } = await (await this.route).askMe('GET', ANSWER);
      if (status >= 500) return 'away'; // Tailscale or our own door answers, but no Puffin behind it.
      const reply = replyIn(text);
      // Exactly what a Puffin says to one that is paired, or is not. Any other service gets no code.
      const me = status === 200 ? Me.safeParse(reply?.value).data : undefined;
      if (!me && !(status === 401 && reply?.isNotPaired)) return 'stranger';
      this.isSignedIn = me !== undefined;
      if (me) this.options.onSignedIn(me.computer);
      return 'there';
    } catch (error) {
      return /ERR_(CERT|SSL|BAD_SSL)/.test((error as Error).message) ? 'certificate' : 'away';
    }
  }

  // ---- What it may not ----

  private isOwn(address: string): boolean {
    if (!URL.canParse(address)) return false;
    const { protocol, host, origin } = new URL(address);
    return origin === this.origin || (host === new URL(this.origin).host && protocol === (this.origin.startsWith('https:') ? 'wss:' : 'ws:'));
  }

  private isPairing = (method: string, url: string) => method === 'POST' && this.isOwn(url) && new URL(url).pathname === REMOTE_PATHS.pair;

  private asks(change: () => void) {
    change();
    this.options.onAsking(this.asking.size > 0);
  }

  private guardSession() {
    const own = this.session;
    const ours = new URL('.', this.options.awayPage).href;
    own.webRequest.onBeforeRequest(({ id, method, url }, answer) => {
      if (this.isPairing(method, url)) this.asks(() => this.asking.add(id));
      answer({ cancel: !(this.isOwn(url) || /^(data|blob):/.test(url) || url.startsWith(ours)) });
    });
    // One without an answer, or with one of Tailscale itself, can have arrived.
    own.webRequest.onCompleted(({ id, method, url, statusCode }) => {
      if (!this.isPairing(method, url) || statusCode >= 500) return;
      if (statusCode === 200) this.options.onPaired();
      this.asks(() => this.asking.delete(id));
    });
    // Copying text, as in our own window, and only for the page itself: not for a plugin in a frame. Notifications go through the app.
    const mayUse = (permission: string, from: string, isMainFrame: boolean) => permission === 'clipboard-sanitized-write' && isMainFrame && this.isOwn(from);
    own.setPermissionRequestHandler((_, permission, answer, { requestingUrl, isMainFrame }) => answer(mayUse(permission, requestingUrl, isMainFrame)));
    own.setPermissionCheckHandler((_, permission, from, { isMainFrame }) => mayUse(permission, from, isMainFrame));
    own.setDevicePermissionHandler(() => false);
    own.setDisplayMediaRequestHandler(null);
    own.removeAllListeners('will-download'); // Of the window before this one.
    const downloads = new Downloads(this.window, this.options.folder);
    own.on('will-download', (event, item) => {
      const from = item.getURL().replace(/^blob:/, '');
      if (!this.isOwn(from) || !this.takeInput()) return event.preventDefault();
      void downloads.save(item, fileName(item.getFilename()), (text) => !this.window.isDestroyed() && void dialog.showMessageBox(this.window, { type: 'warning', message: text }));
    });
  }

  private guardPage() {
    const page = this.window.webContents;
    page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // No way to others beside the requests that are looked at.
    // It can load itself again, and goes nowhere else. Our own page goes nowhere at all.
    page.on('will-navigate', (event) => {
      const isItself = event.isMainFrame && this.away === null && this.isOwn(event.url) && new URL(event.url).pathname === '/';
      if (!isItself) event.preventDefault();
    });
    // A frame only for a panel of a plugin there. The policy of the page and of the panel keep it at that.
    page.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !(this.isOwn(event.url) && new URL(event.url).pathname.startsWith(`${REMOTE_PATHS.panels}/`))) event.preventDefault();
    });
    page.on('will-redirect', (event) => event.preventDefault());
    page.on('will-attach-webview', (event) => event.preventDefault());
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.on('login', (event, _details, about, answer) => {
      event.preventDefault();
      void this.route.then((route) => answer(...(route.keysFor(about) ?? [])));
    });
    // The first one would be taken by itself, and with it the other side would know who the user is.
    page.on('select-client-certificate', (event, _address, _list, choose) => {
      event.preventDefault();
      (choose as () => void)();
    });
    page.on('will-prevent-unload', (event) => event.preventDefault()); // It closes when the user wants, and Puffin can always quit.
    page.on('input-event', (_, { type }) => {
      if (['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'gestureTap'].includes(type)) this.inputAt = Date.now();
    });
    page.on('did-fail-load', (_, code, name, address, isMainFrame) => {
      if (!isMainFrame || code === -3 || !this.isOwn(address)) return; // -3: something else came in its place.
      this.round++;
      this.lost(/^ERR_(CERT|SSL|BAD_SSL)/.test(name) ? 'certificate' : 'away');
    });
    page.on('did-navigate', (_, address, status) => {
      if (!this.isOwn(address)) return;
      if (status < 500) return void (this.away = null);
      this.round++;
      this.lost('away');
    });
    page.on('did-finish-load', () => {
      if (this.away !== null || !this.isOwn(page.getURL())) return;
      this.code = null; // The page has it, and it counts once.
      this.tries = 0;
      void this.find(); // Whether it is signed in now, and what that Mac is called.
    });
  }

  private followWindow() {
    const { window } = this;
    window.on('page-title-updated', (event) => event.preventDefault());
    window.once('ready-to-show', () => {
      this.isReady = true;
      if (!this.mayShow) return;
      if (this.options.comes === 'behind') window.showInactive();
      else window.show();
    });
    window.on('close', () => (this.isClosing = true));
    // A page that hangs does not keep its window.
    window.on('unresponsive', () => this.isClosing && window.destroy());
    window.on('closed', () => {
      this.round++;
      clearTimeout(this.again);
      clearTimeout(this.soon);
      this.notice?.close();
      void this.route.then((route) => route.close(), () => {});
      this.options.onClosed();
    });
  }
}
