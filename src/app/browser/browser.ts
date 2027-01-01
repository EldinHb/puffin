import { shell, type BrowserWindow, type Input, type WebContents } from 'electron';
import { DAMAGED } from '../../system/data-folder.ts';
import { readdir } from 'node:fs/promises';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProblemError, type BrowserEvent, type BrowserMethod, type BrowserParams, type BrowserResult, type Did, type Key, type Page as Shown, type PageWork, type Reach } from '../../protocol/index.ts';
import { hostOf, typedAddress } from './addresses.ts';
import { checkedAsk } from './checked-ask.ts';
import { isTaken, keyOf } from '../taken-keys.ts';
import type { LookUp } from './door.ts';
import { Page } from './page.ts';
import { deleteProfile, keptProfiles, Profile } from './profile.ts';
import { Downloads } from './save.ts';
import type { FarPage, ToFar } from './viewers.ts';

/** What the window asks of a browser, real or played. */
export interface AnyBrowser {
  /** `by` is the connection of another device where the user asks it, or null for the window. */
  ask<M extends BrowserMethod>(method: M, params: BrowserParams<M>, by?: string | null): Promise<BrowserResult<M>>;
  /** The page for who follows it from afar. */
  far(pageId: string): FarPage;
  /** Those who do hear of it here. */
  toFar: ToFar | null;
  /** Whether the window is on the screen. Nobody sees a page here while it is not. */
  inSight(isInSight: boolean): void;
  /** These are all projects that there are. What the browser kept of any other goes. */
  keepOnly(projectIds: string[]): Promise<void>;
  /** What the engine sends for an agent. `tell` gives the answer to a job. */
  work(work: PageWork, tell: (id: string, did: Did) => void): void;
  /** The engine is gone, and with it every turn. */
  engineLeft(): void;
  /** The page of the window is loaded again, and says anew where everything goes. */
  hideAll(): void;
  /** Those of a chat that was removed, or all when the plugin is off. The window does this too. */
  hide(chatId: string | null): void;
  close(): void;
}

type Handlers = { [M in BrowserMethod]: (params: BrowserParams<M>, by: string | null) => BrowserResult<M> | Promise<BrowserResult<M>> };

/** What the page does next comes from this, so it goes to who did it. */
const DOES: BrowserMethod[] = ['go', 'step', 'point', 'answer', 'allow'];

const MOST_PAGES = 50;

/** The pages of all projects, on top of the one window. */
export class Browser implements AnyBrowser {
  private readonly pages = new Map<string, Page>();
  private readonly profiles = new Map<string, Promise<Profile>>();
  /** Hosts where the user clicked or typed, by project. */
  private readonly used: Record<string, string[]>;
  private readonly usedFile: string;
  private readonly downloads: Downloads;

  constructor(
    private readonly window: BrowserWindow,
    private readonly folder: string,
    private readonly tell: (event: BrowserEvent) => void,
    private readonly lookUp?: LookUp,
  ) {
    this.usedFile = join(folder, 'browser-used.json');
    this.used = readUsed(this.usedFile);
    this.downloads = new Downloads(window, folder);
  }

  toFar: ToFar | null = null;

  ask<M extends BrowserMethod>(method: M, params: BrowserParams<M>, by: string | null = null): Promise<BrowserResult<M>> {
    const checked = checkedAsk(method, params, by);
    if (DOES.includes(method)) this.page((checked as { pageId: string }).pageId).by = by;
    return Promise.resolve((this.handlers[method] as (params: unknown, by: string | null) => BrowserResult<M> | Promise<BrowserResult<M>>)(checked, by));
  }

  far = (pageId: string): FarPage => this.page(pageId).far;

  private isInSight = false;

  inSight(isInSight: boolean) {
    this.isInSight = isInSight;
    for (const page of this.pages.values()) page.seen();
  }

  /** To the window, and to everybody from afar. */
  private tellAll(event: BrowserEvent) {
    this.tell(event);
    this.toFar?.event(event, null);
  }

  /** Only where it was done. */
  private tellWho(event: BrowserEvent, by: string | null) {
    if (by === null) this.tell(event);
    else this.toFar?.event(event, by);
  }

  /** Who did it gives it a tab. The others only have to know it. */
  private opened(page: Shown, from: Page) {
    const { by } = from;
    this.tellWho({ type: 'opened', page, from: from.id }, by);
    if (by !== null) this.tell({ type: 'page', page });
    this.toFar?.event({ type: 'page', page }, null, by);
  }

  hideAll() {
    this.taken = [];
    this.hide(null);
  }

  hide(chatId: string | null) {
    for (const page of this.pages.values()) if (chatId === null || page.chatId === chatId) page.place(null);
  }

  /**
   * The engine says it, and not the window, so nobody has to remember it. What a crash leaves behind goes
   * the next time. Of a profile that is in use the contents go now, and its folder at the next start.
   * Nobody can bring sign-ins back, so without any project, or when the engine had to start a new database
   * because the old one was damaged, a project that is not in the list can still be one of the user.
   */
  async keepOnly(projectIds: string[]) {
    if (!projectIds.length || (await readdir(this.folder)).some((name) => name.startsWith(DAMAGED))) return;
    const here = new Set(projectIds.map((id) => id.toLowerCase()));
    const isGone = (projectId: string) => !here.has(projectId.toLowerCase());
    for (const page of [...this.pages.values()]) if (isGone(page.projectId)) page.close();
    const gone = Object.keys(this.used).filter(isGone);
    for (const projectId of gone) delete this.used[projectId];
    if (gone.length) this.keepUsed();
    for (const projectId of new Set([...(await keptProfiles(this.folder)), ...this.profiles.keys()].filter(isGone))) {
      const open = this.profiles.get(projectId);
      await (open ? open.then((profile) => profile.forget()) : deleteProfile(this.folder, projectId)).catch(() => {});
    }
  }

  close() {
    for (const page of [...this.pages.values()]) page.close();
    for (const profile of this.profiles.values()) void profile.then((one) => one.close(), () => {});
  }

  /** Of the window, also while a page has the keyboard. */
  private taken: Key[] = [];

  private takes(input: Input, pageId: string): boolean {
    if (!isTaken(this.taken, input)) return false;
    if (input.type === 'keyDown' && !input.isAutoRepeat) {
      this.window.webContents.focus(); // First, so that the next key is of the window already.
      this.tell({ type: 'key', pageId, ...keyOf(input) });
    }
    return true;
  }

  private readonly handlers: Handlers = {
    pages: async () => ({ pages: await Promise.all([...this.pages.values()].map((page) => page.state())) }),
    open: async ({ projectId, chatId, address, instead }, by) => {
      const wanted = address === undefined ? null : typedAddress(address);
      const open = async () => {
        const page = await this.add(projectId, chatId);
        await this.sweep(page);
        page.by = by;
        if (wanted) page.go(wanted);
        void this.changed(page); // For the others.
        return page;
      };
      const page = await (instead === undefined ? open() : this.broughtBack(instead, open));
      return { page: await page.state() };
    },
    go: async ({ pageId, address }) => {
      const wanted = typedAddress(address);
      await this.sweep(this.page(pageId));
      this.page(pageId).take(true);
      this.page(pageId).go(wanted);
      return {};
    },
    step: async ({ pageId, to }) => (to !== 'stop' && (await this.sweep(this.page(pageId))), this.page(pageId).take(to !== 'stop'), this.page(pageId).step(to), {}),
    takeOver: ({ pageId }) => (this.page(pageId).take(), {}),
    giveBack: ({ pageId }) => (this.page(pageId).giveBack(), {}),
    close: ({ pageId }) => (this.pages.get(pageId)?.close(), {}),
    place: ({ pageId, at }) => (this.page(pageId).place(at && this.inWindow(at)), {}),
    focus: ({ pageId }) => (this.page(pageId).focus(), {}),
    keys: ({ taken }) => ((this.taken = taken), {}),
    still: async ({ pageId }) => ({ picture: await this.page(pageId).still() }),
    point: async ({ pageId, isOn }) => (await this.page(pageId).point(isOn), {}),
    answer: ({ pageId, isYes }) => (this.page(pageId).answer(isYes), {}),
    allow: async ({ pageId, refusedId }) => (await this.sweep(this.page(pageId)), this.page(pageId).allow(refusedId), {}),
    dismiss: ({ pageId, refusedId }) => (this.page(pageId).dismiss(refusedId), {}),
    forget: async ({ projectId }) => {
      const pages = [...this.pages.values()].filter((page) => page.projectId === projectId);
      const profile = await this.profile(projectId);
      delete this.used[projectId];
      this.keepUsed();
      await profile.forget();
      for (const page of pages) page.step('reload');
      return {};
    },
  };

  /** By the id of before the restart. */
  private readonly back = new Map<string, { opening: Promise<Page>; id?: string }>();

  /** The window here and every device have that tab, and can ask at the same moment. */
  private broughtBack(before: string, open: () => Promise<Page>): Promise<Page> {
    const known = this.back.get(before);
    if (known && (known.id === undefined || this.pages.has(known.id))) return known.opening;
    const one: { opening: Promise<Page>; id?: string } = { opening: open() };
    this.back.set(before, one);
    one.opening.then(({ id }) => (one.id = id), () => this.back.delete(before));
    return one.opening;
  }

  /** What the user opens comes from the server, and not from a worker that an agent left there. */
  private async sweep(page: Page) {
    const profile = await this.profile(page.projectId);
    await profile.sweep();
    if (profile.mayBeGone() && (await page.isWithoutWorkers())) profile.isGone();
  }

  private readonly jobs = new Map<string, AbortController>();
  /** The page that the agent of a chat uses. */
  private readonly ofAgents = new Map<string, Page>();

  work(work: PageWork, tell: (id: string, did: Did) => void) {
    if (work.type === 'cancel') return this.jobs.get(work.id)?.abort();
    if (work.type === 'over') return this.ofAgents.get(work.chatId)?.handOver();
    const { id, projectId, chatId, round, job, may } = work;
    const stop = new AbortController();
    this.jobs.set(id, stop);
    const does = async (): Promise<Did> => {
      const page = await this.pageOf(projectId, chatId, job.do === 'open');
      return page ? page.handOf().work(job, may, round, stop.signal) : { type: 'failed', message: 'No page is open. Use browser_open first.' };
    };
    void does()
      .catch((error: unknown): Did => ({ type: 'failed', message: error instanceof ProblemError ? error.message : 'The browser could not do this.' }))
      .then((did) => tell(id, did))
      .finally(() => this.jobs.delete(id));
  }

  engineLeft() {
    for (const stop of this.jobs.values()) stop.abort();
    for (const page of this.pages.values()) page.handOver();
  }

  private readonly opening = new Map<string, Promise<Page>>();

  /** The one that its agent had, or else the last that the user opened there. */
  private async pageOf(projectId: string, chatId: string, isWanted: boolean): Promise<Page | null> {
    const mine = this.ofAgents.get(chatId);
    let page = mine && this.pages.has(mine.id) ? mine : ([...this.pages.values()].filter((one) => one.chatId === chatId && one.projectId === projectId).at(-1) ?? null);
    if (!page && isWanted) {
      const opening = this.opening.get(chatId) ?? this.add(projectId, chatId).then(async (added) => (this.tellAll({ type: 'opened', page: await added.state(), from: null }), added)).finally(() => this.opening.delete(chatId));
      this.opening.set(chatId, opening);
      page = await opening;
    }
    if (page) this.ofAgents.set(chatId, page);
    return page;
  }

  private async add(projectId: string, chatId: string | null): Promise<Page> {
    if (!this.hasRoom()) throw new ProblemError('invalid', `There are ${MOST_PAGES} pages open.`, 'Close some first.');
    const page = this.make(projectId, chatId, await this.profile(projectId));
    await page.prepare();
    return page;
  }

  private hasRoom = () => this.pages.size < MOST_PAGES;

  /** At once, because Chromium waits for the one of a pop-up. */
  private make(projectId: string, chatId: string | null, profile: Profile, from?: { opener: Page; contents: WebContents }): Page {
    const page: Page = new Page(projectId, chatId, profile, {
      changed: () => void this.changed(page),
      pointed: (found) => this.tellWho({ type: 'pointed', pageId: page.id, ...found }, page.by),
      saves: (item, name, say) => {
        const { by } = page;
        if (by === null) void this.downloads.save(item, name, say);
        else void this.downloads.give(item, name, (path) => this.toFar?.download(page.id, path, by) ?? Promise.resolve(), say);
      },
      isInSight: () => this.isInSight,
      frame: (frame) => this.toFar?.frame(page.id, frame),
      resized: () => this.toFar?.resized(page.id),
      field: (field) => this.toFar?.field(page.id, field),
      asksFile: (viewer, askId, isMany) => this.toFar?.event({ type: 'asks-file', pageId: page.id, askId, isMany }, viewer),
      opens: (address, from) => void this.openFrom(page, address, from),
      popped: (contents) => void this.adopt(this.make(projectId, chatId, profile, { opener: page, contents }), page),
      hasRoom: this.hasRoom,
      opensOutside: (address) => void shell.openExternal(address),
      focused: () => this.tell({ type: 'focused', pageId: page.id }),
      takes: (input) => this.takes(input, page.id),
      closed: () => {
        this.pages.delete(page.id);
        if (chatId && this.ofAgents.get(chatId) === page) this.ofAgents.delete(chatId);
        if (!this.window.isDestroyed()) this.window.contentView.removeChildView(page.view);
        this.tellAll({ type: 'closed', pageId: page.id });
        void profile.sweep();
      },
      used: (host) => this.use(projectId, host),
      isSignedIn: (address) => this.isSignedIn(projectId, profile, address),
    }, from);
    this.pages.set(page.id, page);
    this.window.contentView.addChildView(page.view);
    return page;
  }

  /** It loads already. */
  private async adopt(page: Page, opener: Page) {
    void page.prepare().catch(() => {}); // It can be closed again already.
    const state = await page.state();
    if (!this.pages.has(page.id)) return;
    page.by = opener.by;
    this.opened(state, opener);
    void this.changed(page);
  }

  private async openFrom(page: Page, address: string, from: Reach) {
    try {
      const added = await this.add(page.projectId, page.chatId);
      added.by = page.by;
      this.opened(await added.state(), page);
      added.go(address, from);
    } catch {
      // Too many pages. The one that asked stays as it is.
    }
  }

  private readonly telling = new Set<Page>();

  /** Together what comes together, also from a page that never stops. */
  private async changed(page: Page) {
    if (this.telling.has(page)) return;
    this.telling.add(page);
    await new Promise((resolve) => setTimeout(resolve, 16));
    this.telling.delete(page);
    if (!this.pages.has(page.id)) return;
    const state = await page.state();
    if (this.pages.has(page.id)) this.tellAll({ type: 'page', page: state });
  }

  private page(pageId: string): Page {
    const page = this.pages.get(pageId);
    if (!page) throw new ProblemError('not-found', 'This page is not there any more.');
    return page;
  }

  private profile(projectId: string): Promise<Profile> {
    let profile = this.profiles.get(projectId);
    if (!profile) {
      profile = Profile.open(projectId, (contents: WebContents | undefined, origin?: string) => [...this.pages.values()].find((page) => page.projectId === projectId && (contents ? page.isOf(contents) : origin !== undefined && page.isBoundAt(origin))), () => [...this.pages.values()].some((page) => page.projectId === projectId && page.isInSandbox), this.lookUp);
      this.profiles.set(projectId, profile);
      profile.catch(() => this.profiles.delete(projectId));
    }
    return profile;
  }

  /** The window measures in its own pixels, which are larger when the user zoomed in. */
  private inWindow({ x, y, width, height, radius = 0 }: { x: number; y: number; width: number; height: number; radius?: number }) {
    const zoom = this.window.webContents.getZoomFactor();
    const [left, top] = [Math.round(x * zoom), Math.round(y * zoom)];
    return { x: left, y: top, width: Math.round((x + width) * zoom) - left, height: Math.round((y + height) * zoom) - top, radius: Math.round(radius * zoom) };
  }

  private use(projectId: string, host: string) {
    const known = (this.used[projectId] ??= []);
    if (!host || known.includes(host)) return;
    known.push(host);
    this.keepUsed();
  }

  private keepUsed() {
    writeFileSync(`${this.usedFile}.new`, JSON.stringify(this.used), { mode: 0o600 });
    renameSync(`${this.usedFile}.new`, this.usedFile);
  }

  /** It has a cookie here from somewhere the user did something themselves. Many sites sign in by a redirect, so more cannot be known. */
  private async isSignedIn(projectId: string, { session }: Profile, address: string): Promise<boolean> {
    const hosts = this.used[projectId];
    if (!hosts?.length || !/^https?:/.test(address)) return false;
    const cookies = await session.cookies.get({ url: address }).catch(() => []);
    const here = hostOf(new URL(address));
    return cookies.some(({ domain = here }) => {
      const site = domain.replace(/^\./, '');
      return hosts.some((host) => host === site || host.endsWith(`.${site}`));
    });
  }
}

function readUsed(file: string): Record<string, string[]> {
  try {
    const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string[]] => Array.isArray(entry[1])));
  } catch {
    return {}; // The first time. A damaged one is not worth a question.
  }
}
