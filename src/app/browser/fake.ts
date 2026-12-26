import { randomUUID } from 'node:crypto';
import { browserRequests, ProblemError, type BrowserEvent, type BrowserMethod, type BrowserParams, type BrowserResult, type Did, type Key, type Page, type PageWork, type Pointed, type Refused } from '../../protocol/index.ts';
import { hostOf, reachOfName, shownAddress, typedAddress } from './addresses.ts';
import { noPasskeys } from './passkeys.ts';
import type { AnyBrowser } from './browser.ts';
import { whatOf } from './hand.ts';

const PACE = 150;

interface Played {
  page: Page;
  history: string[];
  at: number;
  /** What each refusal does after all, by its id. */
  acts: Map<string, () => void>;
  timer?: NodeJS.Timeout;
}

type Handlers = { [M in BrowserMethod]: (params: BrowserParams<M>) => BrowserResult<M> };

/** Plays the browser without a view: only `still` shows something. A word in the address says what happens. */
export class FakeBrowser implements AnyBrowser {
  private readonly pages = new Map<string, Played>();
  private readonly signedIn = new Set<string>();

  constructor(private readonly tell: (event: BrowserEvent) => void) {}

  ask<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserResult<M>> {
    if (!Object.hasOwn(browserRequests, method)) throw new ProblemError('invalid', `The browser does not know “${method}”.`);
    const checked = browserRequests[method].params.safeParse(params);
    if (!checked.success) throw new ProblemError('invalid', checked.error.issues[0]!.message);
    return Promise.resolve((this.handlers[method] as (params: unknown) => BrowserResult<M>)(checked.data));
  }

  keepOnly = () => Promise.resolve();

  /** The agent of a chat, which only sees one button. The word "take" in the address plays a user who takes it over. */
  work(work: PageWork, tell: (id: string, did: Did) => void) {
    if (work.type === 'cancel') return;
    const mine = [...this.pages.values()].filter(({ page }) => page.chatId === work.chatId).at(-1);
    if (work.type === 'over') return void (mine && this.change(mine, { agent: null }));
    const { id, job, may, projectId, chatId, round } = work;
    const did = (more: Partial<Extract<Did, { type: 'done' }>>) => tell(id, { type: 'done', said: [], page: '', about: null, small: null, picture: null, leads: null, ...more });
    if (!mine && job.do !== 'open') return tell(id, { type: 'failed', message: 'No page is open. Use browser_open first.' });
    const address = job.do === 'open' ? typedAddress(job.address) : mine!.page.address;
    const { host: site } = new URL(address);
    const what = whatOf(job);
    const isSignedIn = this.signedIn.has(`${projectId} ${site}`) || address.includes('sign-in');
    const isAllowed = what === 'debug' || what === 'script' ? may[what].includes(site) : (what === 'act' ? may.act : may.look).some((one) => one.site === site && (one.signedIn || !isSignedIn)) || (!isSignedIn && ['act', what].includes(may.others));
    if (!isAllowed) return tell(id, { type: 'wants', wanted: { what, address, site, reach: reachOfName(hostOf(new URL(address))) ?? 'internet', isSignedIn } });
    const one = mine ?? this.add(projectId, chatId);
    if (!mine) this.tell({ type: 'opened', page: one.page, from: null });
    if (one.page.agent === 'taken' && this.round === round) return tell(id, { type: 'taken' });
    this.round = round;
    this.change(one, { agent: 'uses' });
    if (job.do === 'open') this.go(one, address);
    setTimeout(() => {
      if (address.includes('take') && what === 'act') {
        this.change(one, { agent: 'taken' });
        return tell(id, { type: 'taken' });
      }
      const small = picture(one.page);
      if (what === 'act') return did({ about: 'button “Share garden”', page: `Address: ${address}\n\nNew on it:\n[2] text "Shared"`, small });
      if (job.do === 'errors' && !job.all) return did({ said: ['No errors since the last look.'] });
      if (what === 'script') return did({ page: '"Garden"', small });
      if (what === 'debug') return did({ page: job.do === 'styles' ? 'Element: button “Share garden”\nBox: 160 x 44 at 24, 300' : job.do === 'errors' ? 'log: The roses are ready.' : `[1] GET ${address} 200 (document, text/html, 12 ms, 420 bytes)` });
      did({ page: `Address: ${address}\nTitle: ${one.page.title}\n\n[1] button "Share garden"`, small });
    }, PACE * 2);
  }

  private round = '';

  engineLeft() {
    for (const one of this.pages.values()) if (one.page.agent) this.change(one, { agent: null });
  }

  private taken: Key[] = [];

  hideAll() {
    this.taken = [];
  }

  hide() {} // It is only a picture in the window.

  close() {
    for (const one of this.pages.values()) clearTimeout(one.timer);
  }

  private readonly handlers: Handlers = {
    pages: () => ({ pages: [...this.pages.values()].map(({ page }) => page) }),
    open: ({ projectId, chatId, address }) => {
      const wanted = address === undefined ? null : typedAddress(address);
      const one = this.add(projectId, chatId);
      if (wanted) this.go(one, wanted);
      return { page: one.page };
    },
    go: ({ pageId, address }) => (this.go(this.one(pageId), typedAddress(address)), {}),
    step: ({ pageId, to }) => {
      const one = this.one(pageId);
      if (to === 'stop') {
        clearTimeout(one.timer);
        this.change(one, { isLoading: false, ...(one.page.isHanging && { isHanging: false, problem: { code: 'offline', message: 'You stopped this page.', fix: 'It did not respond. Load it again to try once more.' } }) });
      } else if (to === 'reload') this.load(one);
      else if (one.history[one.at + (to === 'back' ? -1 : 1)]) {
        one.at += to === 'back' ? -1 : 1;
        this.load(one);
      }
      return {};
    },
    close: ({ pageId }) => {
      clearTimeout(this.pages.get(pageId)?.timer);
      if (this.pages.delete(pageId)) this.tell({ type: 'closed', pageId });
      return {};
    },
    place: ({ pageId }) => (this.one(pageId), {}),
    focus: ({ pageId }) => (this.one(pageId), {}),
    keys: ({ taken }) => ((this.taken = taken), {}),
    takeOver: ({ pageId }) => (this.change(this.one(pageId), { agent: this.one(pageId).page.agent && 'taken' }), {}),
    giveBack: ({ pageId }) => (this.change(this.one(pageId), { agent: this.one(pageId).page.agent && 'uses' }), {}),
    still: ({ pageId }) => ({ picture: picture(this.one(pageId).page) }),
    // Nobody can click here, so after a moment the button of the picture is chosen.
    point: ({ pageId, isOn }) => {
      const one = this.one(pageId);
      clearTimeout(one.timer);
      this.change(one, { isPointing: isOn });
      if (isOn && !one.page.address.includes('slow')) one.timer = setTimeout(() => {
        this.change(one, { isPointing: false });
        this.tell({ type: 'pointed', pageId, still: picture(one.page), box: { x: 24, y: 300, width: 160, height: 44 }, pointed: pointed(one.page), written: one.page.address.includes('plain') ? null : { file: '/src/plants.ts', line: 12 } });
      }, PACE);
      return {};
    },
    answer: ({ pageId, isYes }) => {
      const one = this.one(pageId);
      const { dialog } = one.page;
      if (dialog) this.change(one, { dialog: null, title: isYes ? 'You said yes' : 'You said no' });
      return {};
    },
    allow: ({ pageId, refusedId }) => {
      const one = this.one(pageId);
      const act = one.acts.get(refusedId);
      this.dismiss(one, refusedId);
      act?.();
      return {};
    },
    dismiss: ({ pageId, refusedId }) => (this.dismiss(this.one(pageId), refusedId), {}),
    forget: ({ projectId }) => {
      for (const one of this.pages.values()) {
        if (one.page.projectId !== projectId) continue;
        this.signedIn.delete(this.site(one));
        this.change(one, { isSignedIn: false });
      }
      return {};
    },
  };

  private site = ({ page }: Played) => `${page.projectId} ${page.address && new URL(page.address).host}`;

  private one(pageId: string): Played {
    const one = this.pages.get(pageId);
    if (!one) throw new ProblemError('not-found', 'This page is not there any more.');
    return one;
  }

  private add(projectId: string, chatId: string | null): Played {
    const page: Page = { id: randomUUID(), projectId, chatId, address: '', title: '', reach: 'computer', isLoading: false, canGoBack: false, canGoForward: false, isSignedIn: false, isHanging: false, isPointing: false, agent: null, dialog: null, refused: null, alsoRefused: [], problem: null };
    const one = { page, history: [], at: -1, acts: new Map<string, () => void>() };
    this.pages.set(page.id, one);
    return one;
  }

  private dismiss(one: Played, refusedId = one.page.refused?.id) {
    const [refused = null, ...alsoRefused] = [one.page.refused, ...one.page.alsoRefused].filter((other) => other && other.id !== refusedId) as Refused[];
    this.change(one, { refused, alsoRefused });
  }

  private change(one: Played, next: Partial<Page>) {
    one.page = { ...one.page, ...next };
    if (this.pages.has(one.page.id)) this.tell({ type: 'page', page: one.page });
  }

  private go(one: Played, address: string) {
    one.history = [...one.history.slice(0, one.at + 1), address];
    one.at = one.history.length - 1;
    this.load(one);
  }

  private load(one: Played) {
    clearTimeout(one.timer);
    const address = one.history[one.at];
    if (!address) return;
    const url = new URL(address);
    one.acts.clear();
    this.change(one, {
      address: shownAddress(address), title: '', reach: reachOfName(hostOf(url)), isLoading: true, canGoBack: one.at > 0, canGoForward: one.at < one.history.length - 1, dialog: null, refused: null, alsoRefused: [], problem: null, isHanging: false,
    });
    if (address.includes('slow')) return; // Until it is stopped.
    one.timer = setTimeout(() => this.arrive(one, url), PACE);
  }

  private arrive(one: Played, url: URL) {
    const has = (word: string) => url.href.includes(word);
    const refusals: Refused[] = [];
    const refuse = (text: string, allow?: [string, () => void]) => {
      const id = randomUUID();
      if (allow) one.acts.set(id, allow[1]);
      refusals.push({ id, text, allow: allow?.[0] ?? null });
    };
    const dialog = (kind: 'alert' | 'confirm' | 'leave', text: string) => ({ dialog: { kind, text } });
    if (has('private')) refuse('A page from the internet wanted to open http://localhost:3000/, which is on this computer.', ['Open it', () => this.go(one, 'http://localhost:3000/')]);
    if (has('certificate')) refuse(`${url.host} does not prove that it is ${url.hostname} (ERR_CERT_AUTHORITY_INVALID). For a server of your own on this computer that is normal.`, ['Trust it until Puffin quits', () => this.go(one, `${url.origin}/trusted`)]);
    if (has('download')) refuse('This page wanted to save “garden.zip” on your computer without a click of you.');
    if (has('passkey')) refuse(noPasskeys(url), ['Open in your own browser', () => {}]);
    if (has('sign-in')) this.signedIn.add(this.site(one));
    this.change(one, {
      isLoading: false, title: `${url.pathname.slice(1) || 'Garden'} at ${url.host}`, isSignedIn: this.signedIn.has(this.site(one)),
      ...(has('alert') && dialog('alert', 'The roses need water.')),
      ...(has('confirm') && dialog('confirm', 'Remove this garden?')),
      ...(has('leave') && dialog('leave', '')),
      isHanging: has('hang'),
      ...(has('offline') && { problem: { code: 'offline', message: `Nothing listens on ${url.host}.`, fix: null } }),
      ...(has('crash') && { problem: { code: 'offline', message: 'This page crashed.', fix: 'Load it again.' } }),
      refused: refusals[0] ?? null, alsoRefused: refusals.slice(1),
    });
    if (has('focus') || has('key')) this.tell({ type: 'focused', pageId: one.page.id });
    if (has('key') && this.taken[0]) this.tell({ type: 'key', pageId: one.page.id, code: '', ...this.taken[0] });
    if (has('new-tab')) {
      const other = this.add(one.page.projectId, one.page.chatId);
      this.tell({ type: 'opened', page: other.page, from: one.page.id });
      this.go(other, `${url.origin}/opened`);
    }
  }
}

const pointed = ({ address, title }: Page): Pointed => ({
  address: address.split(/[?#]/)[0]!, title, window: { width: 800, height: 500 }, role: 'button', name: 'Share garden', tag: 'button', selector: 'main > button.share', text: 'Share garden',
  html: '<button class="share">Share garden</button>', size: { width: 160, height: 44 }, color: 'rgb(255, 255, 255)', background: 'rgb(63, 107, 79)', font: '400 16px sans-serif',
  component: address.includes('plain') ? null : 'ShareButton', source: null, picture: null,
});

function picture({ title, address, isLoading, problem }: Page): string | null {
  if (!address || isLoading || problem) return null;
  const text = (words: string) => words.replace(/[&<>]/g, (sign) => `&#${sign.charCodeAt(0)};`);
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><rect width="800" height="500" fill="#f6f4ec"/><rect width="800" height="64" fill="#3f6b4f"/><text x="24" y="42" font-family="sans-serif" font-size="24" fill="#fff">${text(title)}</text><rect x="24" y="96" width="752" height="180" rx="12" fill="#dfe8d8"/><rect x="24" y="300" width="160" height="44" rx="22" fill="#3f6b4f"/><text x="60" y="328" font-family="sans-serif" font-size="16" fill="#fff">Share garden</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(drawing).toString('base64')}`;
}
