import { app, WebContentsView, type Input, type Rectangle, type Session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PRODUCT, type Problem } from '../../protocol/index.ts';

/** How often it is asked whether it is still there, in milliseconds, and how many times without an answer it gets. */
const ASK = 1000;
const MISSES = 5;
/** The same before its first answer, while the system starts its process. */
const FIRST_MISSES = 20;
/** Of its process, in kB. */
const MOST_MEMORY = 500 * 1024;
/** After it got the keyboard, for the click that brought it there to come in, in milliseconds. */
const SOON = 150;
const STILL_QUALITY = 85;

export interface AroundPanel {
  /** Whether the window takes this key, and then the panel does not see it. */
  takes(input: Input): boolean;
  /** The user clicked in it. */
  focused(): void;
  /** It has the keyboard, and the user did not bring it there. */
  giveBack(): void;
  ended(problem: Problem): void;
}

/**
 * One screen of a plugin. It is a view of its own and not a frame in the page of the window: a frame can take
 * the keyboard whenever it likes, and a page in a view has no way to ask for it. The guard here is the second
 * lock: until the user clicked in it or went there with a key, no key gets in.
 */
export class Panel {
  readonly id = randomUUID();
  readonly view: WebContentsView;
  private readonly page: WebContents;
  /** The user brought the keyboard here, and did not take it elsewhere since. */
  private isOfUser = false;
  private asked = 0;
  private answered = 0;
  private readonly asking: NodeJS.Timeout;
  private hasEnded = false;

  constructor(session: Session, address: string, private readonly around: AroundPanel) {
    this.view = new WebContentsView({
      webPreferences: {
        session, preload: join(import.meta.dirname, '../preload/panel.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false, plugins: false, spellcheck: false, enableWebSQL: false,
        focusOnNavigation: false, disableDialogs: true, navigateOnDragDrop: false, disableHtmlFullscreenWindowResize: true, autoplayPolicy: 'document-user-activation-required',
      },
    });
    this.view.setVisible(false);
    this.page = this.view.webContents;
    this.page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    this.follow();
    this.asking = setInterval(() => this.ask(), ASK);
    void this.page.loadURL(address).catch(() => {}); // `did-fail-load` says it too.
  }

  place(at: (Rectangle & { radius: number }) | null) {
    if (at) {
      const { radius, ...bounds } = at;
      this.view.setBounds(bounds);
      this.view.setBorderRadius(radius);
    }
    this.view.setVisible(at !== null);
    if (at || !this.isOfUser) return;
    // One that nobody sees would go on getting the keys.
    this.left();
    this.around.giveBack();
  }

  /** The user went there. */
  focus() {
    this.isOfUser = true;
    this.page.focus();
  }

  /** The user went elsewhere. */
  left() {
    this.isOfUser = false;
  }

  async still(): Promise<string | null> {
    const picture = await this.page.capturePage().catch(() => null);
    return !picture || picture.isEmpty() ? null : `data:image/jpeg;base64,${picture.toJPEG(STILL_QUALITY).toString('base64')}`;
  }

  close() {
    if (this.hasEnded) return;
    this.hasEnded = true;
    clearInterval(this.asking);
    if (this.page.isDestroyed()) return;
    // One that is busy without end would go on for seconds.
    this.page.forcefullyCrashRenderer();
    this.page.close();
  }

  private end(message: string) {
    if (this.hasEnded) return;
    this.close();
    this.around.ended({ code: 'command-failed', message, fix: 'Open it again, or turn the plugin off.' });
  }

  /** Counted in questions and not in time, so that a Mac that slept does not end it. */
  private ask() {
    if (this.asked - this.answered >= (this.answered ? MISSES : FIRST_MISSES)) return this.end(`This panel did not answer any more, so ${PRODUCT} ended it.`);
    this.page.send('there', ++this.asked);
    const pid = this.page.getOSProcessId();
    const memory = app.getAppMetrics().find((one) => one.pid === pid)?.memory.workingSetSize ?? 0;
    if (memory > MOST_MEMORY) this.end(`This panel used more than ${MOST_MEMORY / 1024} MB of memory, so ${PRODUCT} ended it.`);
  }

  private follow() {
    const { page } = this;
    page.ipc.on('here', (_, count: unknown) => {
      if (typeof count === 'number' && count <= this.asked) this.answered = Math.max(this.answered, count);
    });
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const name of ['will-frame-navigate', 'will-redirect', 'will-attach-webview'] as const) page.on(name as 'will-redirect', (event) => event.preventDefault());
    page.on('will-prevent-unload', (event) => event.preventDefault()); // It has no say in that.
    page.on('before-mouse-event', (_, { type }) => {
      if (type !== 'mouseDown') return;
      this.isOfUser = true;
      this.around.focused();
    });
    page.on('before-input-event', (event, input) => {
      if (!this.isOfUser || this.around.takes(input)) event.preventDefault();
    });
    // The system can say that it has the keyboard before the click comes in that brought it there.
    page.on('focus', () => {
      if (!this.isOfUser) setTimeout(() => !this.isOfUser && !this.hasEnded && this.around.giveBack(), SOON);
    });
    page.on('did-fail-load', (_, code, name, _address, isMainFrame) => {
      if (isMainFrame && code !== -3) this.end(`This panel could not be opened (${name}).`);
    });
    page.on('render-process-gone', () => this.end('This panel crashed.'));
  }
}
