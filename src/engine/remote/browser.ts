import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { AppAsk, ProblemError, type AppSaid, type BrowserEvent, type FarBrowserEvent, type Params, type Problem, type Result } from '../../protocol/index.ts';
import type { Files } from '../files.ts';
import { logFault } from '../log.ts';
import type { Window } from '../server.ts';

// The browser for who comes from afar. The pages are in the app on this computer, so the engine only passes on: what a client
// asks goes to the app, over the connection of its window, and answers, events and pictures go back. Who may ask is decided
// here. It is no way in for anybody on this computer, such as an agent: they have no connection from afar.

type What = AppAsk['what'];
type Asked = z.input<typeof AppAsk>['what'];

interface Viewer {
  id: string;
  device: string;
  window: Window;
  /** It wants the events. */
  isFollowing: boolean;
}

interface Waiting {
  viewer: Viewer;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
}

/** How long the app can take for an answer, in milliseconds. */
const LONGEST = 30_000;
/** Of one connection at the same time. */
const MOST_WAITING = 200;

const CLOSED = () => new ProblemError('app-closed', 'Puffin is not open on that computer, and the app there has the browser.', 'Open it there. This goes on by itself after that.');

export class FarBrowser {
  private app: Window | null = null;
  private readonly viewers = new Map<Window, Viewer>();
  private readonly waiting = new Map<number, Waiting>();
  private count = 0;

  constructor(
    private readonly files: Files,
    /** The plugin with the tab of it. */
    private readonly isOn: () => boolean,
  ) {}

  /** The app has it from now on. After a reload of its window it says so again, and the connection of before can end later than that. */
  serve(window: Window) {
    if (this.app === window) return;
    if (this.app) this.appLeft(this.app);
    this.app = window;
    window.onClosed(() => this.appLeft(window));
    for (const viewer of this.viewers.values()) this.came(viewer);
    this.tell(null, { type: 'app', isThere: true });
  }

  /** Whether the app is open. */
  get isThere() {
    return this.app !== null;
  }

  follow(window: Window): { isThere: boolean } {
    const viewer = this.viewerOf(window);
    viewer.isFollowing = true;
    return { isThere: this.isThere };
  }

  /** Asks the app for this client. */
  async ask(window: Window, asked: Asked): Promise<unknown> {
    const what = AppAsk.shape.what.parse(asked);
    const viewer = this.viewerOf(window);
    const { app } = this;
    if (!app) throw CLOSED();
    if (!this.isOn()) throw new ProblemError('plugin-off', 'The browser is turned off.', 'Turn it on in the settings, under Plugins.');
    if ([...this.waiting.values()].filter((one) => one.viewer === viewer).length >= MOST_WAITING) throw new ProblemError('too-many', 'The browser there cannot keep up with this.', 'Wait a moment.');
    return new Promise((resolve, reject) => {
      const id = ++this.count;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new ProblemError('busy', 'The browser on the computer did not answer.', 'Try it again.'));
      }, LONGEST);
      this.waiting.set(id, { viewer, resolve, reject, timer });
      this.send(app, id, viewer, what);
    });
  }

  /** That a picture was drawn, which nobody waits for. */
  drew(window: Window, pageId: string, number: number) {
    const viewer = this.viewerOf(window);
    if (this.app) this.send(this.app, null, viewer, { type: 'drew', pageId, number });
  }

  async giveFiles(window: Window, { pageId, askId, fileIds }: Params<'givePageFiles'>) {
    const paths = fileIds.map((id) => {
      const path = this.files.pathOf(id);
      if (path === null) throw new ProblemError('not-found', 'Puffin does not have this file any more.', 'Add it again.');
      return path;
    });
    await this.ask(window, { type: 'files', pageId, askId, paths });
  }

  /** What the app says, and only the app. */
  async said(window: Window, said: AppSaid): Promise<Result<'tellFar'>> {
    if (window !== this.app) throw new ProblemError('invalid', 'This connection does not have the browser.');
    if (said.type === 'reply') this.answered(said);
    else if (said.type === 'event') this.tell(said.viewer, said.event);
    else if (said.type === 'picture') this.viewerWith(said.viewer)?.window.send({ type: 'picture', ...said.picture });
    else await this.keep(said);
    return {};
  }

  /** So that the device can get it. */
  private async keep({ viewer, pageId, path }: Extract<AppSaid, { type: 'download' }>) {
    const { file } = await this.files.add({ file: { from: path } });
    if (this.viewerWith(viewer)) this.tell(viewer, { type: 'downloaded', pageId, file });
    else await this.files.remove({ fileId: file.id }); // Nobody is there any more to get it.
  }

  private answered({ id, reply }: Extract<AppSaid, { type: 'reply' }>) {
    const one = this.waiting.get(id);
    if (!one) return; // It took too long, or nobody waits for it any more.
    this.forget(id, one);
    if (reply.ok) one.resolve(reply.value);
    else one.reject(problemOf(reply.problem));
  }

  private tell(viewerId: string | null, event: BrowserEvent | FarBrowserEvent) {
    if (event.type === 'focused' || event.type === 'key') return; // These are about the window there.
    for (const { id, isFollowing, window } of this.viewers.values()) if (isFollowing && (viewerId === null || viewerId === id)) window.send({ type: 'browser', event });
  }

  private viewerWith = (id: string) => [...this.viewers.values()].find((one) => one.id === id);

  private viewerOf(window: Window): Viewer {
    if (!window.afar) throw new ProblemError('invalid', 'This is for other devices. The window on the computer itself asks the app.');
    const known = this.viewers.get(window);
    if (known) return known;
    const viewer: Viewer = { id: randomUUID(), device: window.afar.deviceId, window, isFollowing: false };
    this.viewers.set(window, viewer);
    window.onClosed(() => this.viewerLeft(viewer));
    this.came(viewer);
    return viewer;
  }

  private came(viewer: Viewer) {
    if (this.app) this.send(this.app, null, viewer, { type: 'came' });
  }

  private viewerLeft(viewer: Viewer) {
    this.viewers.delete(viewer.window);
    for (const [id, one] of this.waiting) if (one.viewer === viewer) this.forget(id, one);
    if (this.app) this.send(this.app, null, viewer, { type: 'left' });
  }

  private appLeft(window: Window) {
    if (this.app !== window) return;
    this.app = null;
    for (const [id, one] of this.waiting) {
      this.forget(id, one);
      one.reject(CLOSED());
    }
    this.tell(null, { type: 'app', isThere: false });
  }

  private forget(id: number, { timer }: Waiting) {
    clearTimeout(timer);
    this.waiting.delete(id);
  }

  private send = (app: Window, id: number | null, { id: viewer, device }: Viewer, what: What) => app.send({ type: 'app-ask', id, viewer, device, what });
}

const problemOf = ({ code, message, fix, until }: Problem) => {
  if (code === 'internal') logFault('the browser in the app', new Error(message));
  return new ProblemError(code, message, fix, until);
};

