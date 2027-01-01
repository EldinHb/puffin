import { app, clipboard, WebContentsView, type Input, type Rectangle, type Session, type WebContents, type WebFrameMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CALL_BURST, CALLS_A_SECOND, CORE, isPreview, MOST_ASKED, MOST_CALLS, MOST_FOLLOWED, PRODUCT, ProblemError, sendsAsUser, toProblem, type From, type PanelAnswer, type PanelLook, type Problem } from '../../protocol/index.ts';
import type { EngineLink } from '../engine-link.ts';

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
/** How long a click or key of the user lets it write to the clipboard, as in any browser, in milliseconds. */
const USED = 5000;

export interface AroundPanel {
  /** Whether the window takes this key, and then the panel does not see it. */
  takes(input: Input): boolean;
  /** The user clicked in it. */
  focused(): void;
  /** It has the keyboard, and the user did not bring it there. */
  giveBack(): void;
  ended(problem: Problem): void;
  /** How the window looks now. Null before it said so. */
  look(): PanelLook | null;
  /** Something that the engine allowed and the window shows. */
  tell(event: { type: 'draft'; chatId: string | null; text: string } | { type: 'notice'; text: string } | { type: 'copied' }): void;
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
  /** When it last got a click or key of the user. */
  private usedAt = 0;
  /** The click or key for which it sent something already. Each is good for one. */
  private sentFor = 0;
  /** The user copies or cuts, and it has to say what. */
  private copying: 'copy' | 'cut' | null = null;
  private asked = 0;
  private answered = 0;
  private readonly asking: NodeJS.Timeout;
  private hasEnded = false;
  private calls = 0;
  /** It asked an agent something, which ends with it. */
  private hasAsked = false;
  private left = CALL_BURST;
  /** What ends each thing that it follows, by the number that its preload gave. Null while it is starting. */
  private readonly followed = new Map<number, (() => void) | null>();

  constructor(session: Session, address: string, readonly from: From, private readonly opened: { about: string | null; text: string | null }, private readonly engine: () => EngineLink | null, private readonly around: AroundPanel) {
    this.view = new WebContentsView({
      webPreferences: {
        session, preload: join(import.meta.dirname, '../preload/panel.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, // Only the preload, also in a frame.
        webSecurity: true, webviewTag: false, plugins: false, spellcheck: false, enableWebSQL: false,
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

  show(look: PanelLook) {
    if (!this.page.isDestroyed()) this.page.send('look', look);
  }

  place(zoom: number, at: (Rectangle & { radius: number }) | null) {
    if (at) {
      if (this.page.getZoomFactor() !== zoom) this.page.setZoomFactor(zoom);
      const { radius, ...bounds } = at;
      this.view.setBounds(bounds);
      this.view.setBorderRadius(radius);
    }
    this.view.setVisible(at !== null);
    if (at || !this.isOfUser) return;
    // One that nobody sees would go on getting the keys.
    this.gone();
    this.around.giveBack();
  }

  /** The user went there. */
  focus() {
    this.isOfUser = true;
    this.page.focus();
  }

  /** The user went elsewhere. */
  gone() {
    this.isOfUser = false;
  }

  /** From the menu, when the user is in it. */
  copy(isCut: boolean): boolean {
    if (!this.isOfUser || !this.page.isFocused()) return false;
    this.take(isCut);
    return true;
  }

  private take(isCut: boolean) {
    this.copying = isCut ? 'cut' : 'copy';
    this.page.send('chosen');
  }

  async still(): Promise<string | null> {
    const picture = await this.page.capturePage().catch(() => null);
    return !picture || picture.isEmpty() ? null : `data:image/jpeg;base64,${picture.toJPEG(STILL_QUALITY).toString('base64')}`;
  }

  close() {
    if (this.hasEnded) return;
    this.hasEnded = true;
    clearInterval(this.asking);
    for (const stop of this.followed.values()) stop?.();
    this.followed.clear();
    if (this.hasAsked) void this.engine()?.ask('panelClosed', { panelId: this.id }).catch(() => {}); // Without a connection the engine knows.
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
    this.left = Math.min(CALL_BURST, this.left + CALLS_A_SECOND);
    if (this.asked - this.answered >= (this.answered ? MISSES : FIRST_MISSES)) return this.end(`This panel did not answer any more, so ${PRODUCT} ended it.`);
    this.page.send('there', ++this.asked);
    const pid = this.page.getOSProcessId();
    const memory = app.getAppMetrics().find((one) => one.pid === pid)?.memory.workingSetSize ?? 0;
    if (memory > MOST_MEMORY) this.end(`This panel used more than ${MOST_MEMORY / 1024} MB of memory, so ${PRODUCT} ended it.`);
  }

  /** One question. Whose it is, this view says and not the question. */
  private async answer(work: (engine: EngineLink) => Promise<unknown>, question: unknown[]): Promise<PanelAnswer> {
    const isLast = ++this.calls > MOST_CALLS || --this.left < 0;
    try {
      if (isLast) throw new ProblemError('busy', 'This plugin asks too much at once.', 'Its author has to repair this.');
      if (JSON.stringify(question).length > MOST_ASKED) throw new ProblemError('invalid', 'This is too much for one question.');
      const engine = this.engine();
      if (!engine || this.hasEnded) throw new ProblemError('offline', 'Puffin’s engine is not there now.', 'Try again in a moment.');
      return { ok: true, value: await work(engine) };
    } catch (error) {
      return { ok: false, problem: toProblem(error) };
    } finally {
      this.calls--;
      this.left = Math.max(0, this.left);
    }
  }

  private async call(engine: EngineLink, pluginId: string, name: string, params: unknown): Promise<unknown> {
    const isReal = !isPreview(this.from.pluginId); // What the user did not agree to yet does nothing outside its box.
    const isDraft = isReal && pluginId === CORE && name === 'draft';
    const isCopy = isReal && pluginId === CORE && name === 'copy';
    // Before it is asked, and again when the answer is there: the user can have gone elsewhere meanwhile.
    const check = () => {
      if (isDraft && !this.isOfUser) throw new ProblemError('no-access', 'A plugin can only put text in your reply box while you use its panel.');
      if (isCopy && (!this.isOfUser || Date.now() - this.usedAt > USED)) throw new ProblemError('no-access', 'A plugin can only copy something right after you clicked or typed in its panel.');
    };
    check();
    const isAsk = isReal && pluginId === CORE && name === 'ask';
    if (isAsk && !this.isOfUser) throw new ProblemError('no-access', 'A plugin can only ask an agent while you use its panel.');
    // The engine refuses what is not of the user, with the reason. Its own code cannot send for a panel, so a click counts for this request alone.
    const byUser = (isAsk || (isReal && pluginId === CORE && name === 'fetch' && sendsAsUser((params ?? {})))) && this.isOfUser && this.sentFor !== this.usedAt && Date.now() - this.usedAt <= USED;
    if (byUser) this.sentFor = this.usedAt;
    this.hasAsked ||= isAsk;
    const { value } = await engine.ask('callPlugin', { pluginId, name, params, from: this.from, panelId: this.id, ...(byUser && { byUser }) });
    // One that was closed meanwhile does nothing on the screen any more.
    if (this.hasEnded && (isDraft || isCopy || (pluginId === CORE && name === 'notify'))) throw new ProblemError('not-found', 'This panel was closed.');
    check();
    if (isCopy) {
      await clipboard.writeText((params as { text: string }).text);
      this.around.tell({ type: 'copied' });
    }
    if (isDraft) this.around.tell({ type: 'draft', ...(params as { chatId: string | null; text: string }) });
    if (isReal && pluginId === CORE && name === 'notify') this.around.tell({ type: 'notice', ...(params as { text: string }) });
    return pluginId === CORE && name === 'about' ? { ...(value as object), ...this.opened } : value;
  }

  private async start(engine: EngineLink, number: number, pluginId: string, topic: string, params: unknown) {
    if (this.followed.size >= MOST_FOLLOWED || this.followed.has(number)) throw new ProblemError('busy', 'This plugin follows too much at once.', 'Its author has to repair this.');
    this.followed.set(number, null);
    const send = (name: string, value: unknown) => {
      if (this.followed.has(number) && !this.page.isDestroyed()) this.page.send(name, number, value);
    };
    try {
      const stop = await engine.watch({ pluginId, topic, params, from: this.from, panelId: this.id }, (value) => send('value', value), (problem) => {
        send('over', problem);
        this.followed.delete(number);
      });
      if (this.followed.has(number)) this.followed.set(number, stop);
      else stop(); // It ended while it was starting.
    } catch (error) {
      this.followed.delete(number);
      throw error;
    }
    return null;
  }

  private follow() {
    const { page } = this;
    const { ipc } = page;
    /** Its preload is in every frame, and only the page itself may ask something. */
    const isPage = ({ senderFrame }: { senderFrame: WebFrameMain | null }) => senderFrame !== null && senderFrame === page.mainFrame;
    const notPage: PanelAnswer = { ok: false, problem: { code: 'no-access', message: 'Only the panel itself can ask this, and not a frame in it.', fix: null } };
    ipc.handle('call', (event, pluginId: string, name: string, params: unknown) => !isPage(event) ? notPage : this.answer((engine) => this.call(engine, pluginId, name, params), [pluginId, name, params]));
    ipc.handle('watch', (event, number: number, pluginId: string, topic: string, params: unknown) => !isPage(event) ? notPage : this.answer((engine) => this.start(engine, number, pluginId, topic, params), [number, pluginId, topic, params]));
    ipc.on('look', (event) => {
      event.returnValue = this.around.look();
    });
    ipc.on('unwatch', (event, number: number) => {
      if (!isPage(event)) return;
      const stop = this.followed.get(number);
      this.followed.delete(number);
      stop?.();
    });
    ipc.on('here', (event, count: unknown) => {
      if (isPage(event) && typeof count === 'number' && count <= this.asked) this.answered = Math.max(this.answered, count);
    });
    ipc.on('chosen', (event, text: unknown) => {
      const { copying } = this;
      if (!isPage(event) || !copying) return;
      this.copying = null;
      if (typeof text !== 'string' || !text) return;
      void clipboard.writeText(text);
      if (copying === 'cut') page.delete();
    });
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const name of ['will-frame-navigate', 'will-redirect', 'will-attach-webview'] as const) page.on(name as 'will-redirect', (event) => event.preventDefault());
    page.on('will-prevent-unload', (event) => event.preventDefault()); // It has no say in that.
    page.on('before-mouse-event', (_, { type }) => {
      if (type !== 'mouseDown') return;
      this.isOfUser = true;
      this.usedAt = Date.now();
      this.around.focused();
    });
    page.on('before-input-event', (event, input) => {
      if (!this.isOfUser || this.around.takes(input)) return event.preventDefault();
      if (input.type !== 'keyDown') return;
      if (!input.isAutoRepeat) this.usedAt = Date.now(); // One that is held down is one key.
      const key = input.key.toLowerCase();
      if (!['c', 'x'].includes(key) || input.alt || input.shift || !(process.platform === 'darwin' ? input.meta && !input.control : input.control)) return;
      event.preventDefault(); // Otherwise the menu does it a second time.
      this.take(key === 'x');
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
