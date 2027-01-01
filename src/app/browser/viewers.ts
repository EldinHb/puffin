import { ProblemError, toProblem, type AppAsk, type AppSaid, type BrowserEvent, type Choices, type FarBrowserEvent, type PageField, type PageInput, type PageLine, type PageSize } from '../../protocol/index.ts';
import type { AnyBrowser } from './browser.ts';

// Who looks at the pages from afar. The engine passes on what they ask, and hears what they get. A page is drawn only while
// somebody follows it. Each gets a picture, and the next one once it drew that: what changes in between is in no picture that
// waits, so a slow one misses some of it and always ends with the last.

/** In pixels. */
export interface Pixels {
  width: number;
  height: number;
}

/** What a page looks like now. */
export interface Frame {
  /** A `data:` address. */
  picture: string;
  /** Of the page, in its own pixels. */
  width: number;
  height: number;
  /** The device whose size it has, or null for that of the window here. */
  sizedBy: string | null;
}

/** What a page does for them. */
export interface FarPage {
  /** From now on `frame` comes of it: one at once, and another each time that something changed. At most this large. Null ends it. */
  draw(most: Pixels | null): void;
  /** Gives it the size of a device, or with null its own. On the screen here it keeps its size. Says whether it gets another one now. */
  resize(size: (Pixels & { device: string }) | null): boolean;
  /** What the user does there. Gives what they have to choose first. */
  input(input: PageInput, viewer: string): Promise<Choices | null>;
  copy(isCut: boolean, viewer: string): Promise<string>;
  read(): Promise<{ lines: PageLine[]; isCut: boolean }>;
  giveFiles(askId: string, paths: string[]): Promise<void>;
}

/** What the browser says to them. */
export interface ToFar {
  frame(pageId: string, frame: Frame): void;
  /** It gets another size because of something here, and then a `frame`. */
  resized(pageId: string): void;
  field(pageId: string, field: PageField | null): void;
  /** Without a viewer to all of them, but for the one that is left out. */
  event(event: BrowserEvent | FarBrowserEvent, viewer: string | null, but?: string | null): void;
  /** One of them clicked for this file. Resolves when the engine has a copy of it. */
  download(pageId: string, path: string, viewer: string): Promise<void>;
}

type Tell = (said: AppSaid) => Promise<unknown>;

interface Look {
  viewer: string;
  device: string;
  size: Pixels;
  most: Pixels;
  /** Of the last picture. */
  number: number;
  /** It drew that one. */
  isReady: boolean;
  /** What is on its way, or the last one that it drew. */
  sent: Frame | null;
  /** What is on its screen for sure. */
  drawn: Frame | null;
}

interface Shown {
  page: FarPage;
  /** The one that touched it last is the last. */
  looks: Look[];
  /** The one whose size it gets. */
  sizer: Look | null;
  /** Null until the first one, also after another size. */
  frame: Frame | null;
  field: PageField | null;
}

/** In each direction. No screen needs more. */
const MOST_PIXELS = 4096;
/** Of one connection at the same time. */
const MOST_PAGES = 8;
/** A picture that is this much too large is made smaller for who has a small screen. */
const TOO_LARGE = 1.25;
/** They do not say where in the page, so its size makes no difference. */
const ANYWHERE: PageInput['type'][] = ['key', 'text', 'compose', 'choose', 'press'];

export class Viewers implements ToFar {
  private readonly viewers = new Set<string>();
  private readonly pages = new Map<string, Shown>();
  private tell: Tell | null = null;
  private count = 0;

  constructor(
    private readonly browser: AnyBrowser,
    /** Makes a picture smaller, so that it fits in this. */
    private readonly smaller: (picture: string, most: Pixels) => string,
  ) {}

  asked({ id, viewer, device, what }: AppAsk, tell: Tell) {
    this.tell = tell;
    if (what.type === 'came') return void this.viewers.add(viewer);
    if (what.type === 'left') return this.left(viewer);
    if (what.type === 'drew') return this.drew(viewer, what.pageId, what.number);
    void this.does(viewer, device, what).then(
      (value = {}) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, problem: toProblem(error instanceof ProblemError ? error : new ProblemError('command-failed', 'The browser could not do this.', 'Load the page again, then try it once more.')) }),
    ).then((reply) => id !== null && this.say({ type: 'reply', id, reply }));
  }

  /** The engine is gone, and with it everybody. */
  over() {
    this.tell = null;
    this.stop();
    this.viewers.clear();
  }

  /** The browser is turned off. They are still there, and follow nothing. */
  stop() {
    for (const [pageId, { looks }] of this.pages) for (const { viewer } of [...looks]) this.leave(viewer, pageId);
  }

  private async does(viewer: string, device: string, what: Exclude<AppAsk['what'], { type: 'came' | 'left' | 'drew' }>): Promise<unknown> {
    switch (what.type) {
      case 'browse':
        return this.browser.ask(what.method, what.params as never, viewer);
      case 'follow':
        return this.follow(viewer, device, what.pageId, what.size);
      case 'leave':
        return this.leave(viewer, what.pageId);
      case 'input':
        return { choices: await this.input(viewer, what.pageId, what.input) };
      case 'copy':
        return { text: await this.browser.far(what.pageId).copy(what.isCut, viewer) };
      case 'read':
        return this.browser.far(what.pageId).read();
      case 'files':
        return this.browser.far(what.pageId).giveFiles(what.askId, what.paths);
    }
  }

  private follow(viewer: string, device: string, pageId: string, { width, height, scale }: PageSize) {
    const shown: Shown = this.pages.get(pageId) ?? { page: this.browser.far(pageId), looks: [], sizer: null, frame: null, field: null };
    const pixels = (of: number) => Math.min(MOST_PIXELS, Math.round(of * scale));
    const before = shown.looks.find((one) => one.viewer === viewer);
    if (!before && [...this.pages.values()].filter(({ looks }) => looks.some((one) => one.viewer === viewer)).length >= MOST_PAGES) throw new ProblemError('too-many', `You follow ${MOST_PAGES} pages already.`, 'Close a tab first.');
    const look: Look = before ?? { viewer, device, size: { width, height }, most: { width: 0, height: 0 }, number: 0, isReady: true, sent: null, drawn: null };
    Object.assign(look, { size: { width, height }, most: { width: pixels(width), height: pixels(height) } });
    if (!before) shown.looks.unshift(look); // It did not touch it yet.
    this.pages.set(pageId, shown);
    if (!shown.sizer || shown.sizer === look) this.resize(shown, look);
    this.draw(shown);
    if (!before && shown.field) this.event({ type: 'field', pageId, field: shown.field }, viewer);
    this.send(pageId, shown, look);
  }

  private leave(viewer: string, pageId: string) {
    const shown = this.pages.get(pageId);
    const look = shown?.looks.find((one) => one.viewer === viewer);
    if (!shown || !look) return;
    shown.looks = shown.looks.filter((one) => one !== look);
    if (!shown.looks.length) {
      this.pages.delete(pageId);
      shown.page.draw(null);
      shown.page.resize(null);
      return;
    }
    if (shown.sizer === look) this.resize(shown, shown.looks.at(-1)!);
    this.draw(shown);
  }

  private left(viewer: string) {
    this.viewers.delete(viewer);
    for (const pageId of [...this.pages.keys()]) this.leave(viewer, pageId);
  }

  private async input(viewer: string, pageId: string, input: PageInput) {
    const shown = this.pages.get(pageId);
    const look = shown?.looks.find((one) => one.viewer === viewer);
    if (!shown || !look) throw new ProblemError('invalid', 'This device does not show this page now.');
    // A picture of another size that is still on its way is not what the user clicked in.
    const isAsDrawn = shown.frame !== null && look.drawn !== null && shown.frame.width === look.drawn.width && shown.frame.height === look.drawn.height;
    if (!isAsDrawn && !ANYWHERE.includes(input.type)) throw new ProblemError('outdated', 'The page just got another size.', 'Look again, then click.');
    const choices = await shown.page.input(input, viewer);
    // Only now, or the click would land in a page that looks otherwise.
    const isTouch = input.type !== 'scroll' && !(input.type === 'mouse' && input.does !== 'up');
    if (isTouch && this.pages.get(pageId) === shown && shown.looks.includes(look)) {
      shown.looks = [...shown.looks.filter((one) => one !== look), look];
      if (shown.sizer !== look) this.resize(shown, look);
    }
    return choices;
  }

  private resize(shown: Shown, look: Look) {
    shown.sizer = look;
    if (shown.page.resize({ ...look.size, device: look.device })) shown.frame = null;
  }

  /** Large enough for everybody who looks. */
  private draw({ page, looks }: Shown) {
    page.draw({ width: Math.max(...looks.map(({ most }) => most.width)), height: Math.max(...looks.map(({ most }) => most.height)) });
  }

  private drew(viewer: string, pageId: string, number: number) {
    const shown = this.pages.get(pageId);
    const look = shown?.looks.find((one) => one.viewer === viewer);
    if (!shown || look?.number !== number) return;
    look.isReady = true;
    look.drawn = look.sent;
    this.send(pageId, shown, look);
  }

  private send(pageId: string, { frame, looks }: Shown, look: Look) {
    if (!look.isReady || !frame || look.sent === frame) return;
    look.isReady = false;
    look.sent = frame;
    look.number = ++this.count;
    const { width, height, sizedBy } = frame;
    const isTooLarge = looks.some(({ most }) => most.width > look.most.width * TOO_LARGE || most.height > look.most.height * TOO_LARGE);
    this.say({ type: 'picture', viewer: look.viewer, picture: { pageId, number: look.number, picture: isTooLarge ? this.smaller(frame.picture, look.most) : frame.picture, width, height, sizedBy } });
  }

  private say(said: AppSaid) {
    void this.tell?.(said).catch(() => {}); // The connection is gone, and with it everybody who waited.
  }

  // What the browser says.

  frame(pageId: string, frame: Frame) {
    const shown = this.pages.get(pageId);
    const { frame: last } = shown ?? {};
    if (!shown || (last && last.picture === frame.picture && last.width === frame.width && last.height === frame.height && last.sizedBy === frame.sizedBy)) return;
    shown.frame = frame;
    for (const look of shown.looks) this.send(pageId, shown, look);
  }

  resized(pageId: string) {
    const shown = this.pages.get(pageId);
    if (shown) shown.frame = null;
  }

  field(pageId: string, field: PageField | null) {
    const shown = this.pages.get(pageId);
    if (!shown || JSON.stringify(shown.field) === JSON.stringify(field)) return;
    shown.field = field;
    for (const { viewer } of shown.looks) this.event({ type: 'field', pageId, field }, viewer);
  }

  event(event: BrowserEvent | FarBrowserEvent, viewer: string | null, but: string | null = null) {
    if (!this.viewers.size) return;
    if (viewer !== null || but === null) this.say({ type: 'event', viewer, event });
    else for (const one of this.viewers) if (one !== but) this.say({ type: 'event', viewer: one, event });
    if (event.type === 'closed') this.pages.delete(event.pageId); // There is nothing to draw any more.
  }

  async download(pageId: string, path: string, viewer: string) {
    if (!this.tell) throw new ProblemError('offline', 'The connection with Puffin’s engine was lost.', 'Try it again.');
    await this.tell({ type: 'download', viewer, pageId, path });
  }
}
