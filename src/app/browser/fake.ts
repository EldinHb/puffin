import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProblemError, type BrowserEvent, type BrowserMethod, type BrowserParams, type BrowserResult, type Choices, type Did, type Key, type Page, type PageInput, type PageWork, type Pointed, type Refused } from '../../protocol/index.ts';
import { hostOf, reachOfName, shownAddress, typedAddress } from './addresses.ts';
import { noPasskeys } from './passkeys.ts';
import type { AnyBrowser } from './browser.ts';
import { checkedAsk } from './checked-ask.ts';
import { whatOf } from './hand.ts';
import type { FarPage, Pixels, ToFar } from './viewers.ts';

const PACE = 150;

interface Played {
  page: Page;
  history: string[];
  at: number;
  /** What each refusal does after all, by its id. */
  acts: Map<string, () => void>;
  /** Where the user did the last thing in it, as with a real page. */
  by: string | null;
  /** What is in its field and its list. */
  written: string;
  composed: string;
  chosen: number;
  hasFocus: boolean;
  isDrawn: boolean;
  size: (Pixels & { device: string }) | null;
  timer?: NodeJS.Timeout;
}

type Handlers = { [M in BrowserMethod]: (params: BrowserParams<M>, by: string | null) => BrowserResult<M> };

/** What is where in its picture. */
const PLACES = { share: { x: 24, y: 300, width: 160, height: 44 }, field: { x: 24, y: 360, width: 160, height: 36 }, list: { x: 200, y: 360, width: 160, height: 36 } };
const PLANTS = ['Roses', 'Tulips', 'Ferns'];

/** Plays the browser without a view: only `still` and the pictures for other devices show something. A word in the address says what happens. */
export class FakeBrowser implements AnyBrowser {
  private readonly pages = new Map<string, Played>();
  private readonly signedIn = new Set<string>();
  /** The pages that came for one of before a restart, by the id of that. */
  private readonly back = new Map<string, string>();

  constructor(private readonly tell: (event: BrowserEvent) => void) {}

  toFar: ToFar | null = null;

  ask<M extends BrowserMethod>(method: M, params: BrowserParams<M>, by: string | null = null): Promise<BrowserResult<M>> {
    const checked = checkedAsk(method, params, by);
    const one = this.pages.get((checked as { pageId?: string }).pageId ?? '');
    if (one) one.by = by;
    return Promise.resolve((this.handlers[method] as (params: unknown, by: string | null) => BrowserResult<M>)(checked, by));
  }

  inSight() {}

  private tellAll(event: BrowserEvent) {
    this.tell(event);
    this.toFar?.event(event, null);
  }

  private tellWho(event: BrowserEvent, by: string | null) {
    if (by === null) this.tell(event);
    else this.toFar?.event(event, by);
  }

  far(pageId: string): FarPage {
    const one = this.one(pageId);
    const acts = (by: string) => {
      one.by = by;
      if (one.page.agent === 'uses') this.change(one, { agent: 'taken' });
    };
    return {
      draw: (most) => {
        one.isDrawn = most !== null;
        this.draw(one);
      },
      resize: (size) => {
        const isOther = one.size?.width !== size?.width || one.size?.height !== size?.height || one.size?.device !== size?.device;
        one.size = size;
        if (isOther) setImmediate(() => this.draw(one));
        return isOther;
      },
      input: (input, by) => {
        if (input.type !== 'scroll' && !(input.type === 'mouse' && input.does !== 'down')) acts(by);
        const choices = one.page.dialog ? null : this.does(one, input, by);
        this.toFar?.field(pageId, one.hasFocus ? { id: 3, keyboard: 'text', isLong: false } : null);
        this.draw(one);
        return Promise.resolve(choices);
      },
      copy: (isCut, by) => {
        const text = one.written;
        if (isCut) {
          acts(by);
          one.written = '';
          this.draw(one);
        }
        return Promise.resolve(text);
      },
      read: () => Promise.resolve({
        lines: [
          { number: 1, depth: 0, role: 'heading', name: one.page.title, value: '', states: ['level: 1'] },
          { number: 2, depth: 0, role: 'button', name: 'Share garden', value: '', states: [] },
          { number: 3, depth: 0, role: 'textbox', name: 'Name', value: one.written, states: [] },
          { number: 4, depth: 0, role: 'combobox', name: 'Plant', value: PLANTS[one.chosen]!, states: [] },
        ],
        isCut: false,
      }),
      giveFiles: (askId, paths) => {
        if (!one.acts.delete(askId)) throw new ProblemError('outdated', 'The page does not ask for this file any more.', 'Click there again.');
        if (paths.length) this.change(one, { title: `Got ${paths.length === 1 ? 'a file' : `${paths.length} files`}` });
        return Promise.resolve();
      },
    };
  }

  private draw(one: Played) {
    const drawing = one.isDrawn && picture(one);
    if (!drawing) return;
    const { width, height, device } = one.size ?? { width: 800, height: 500, device: null };
    this.toFar?.frame(one.page.id, { picture: drawing, width, height, sizedBy: device });
  }

  private does(one: Played, input: PageInput, by: string): Choices | null {
    const choices = (): Choices => ({ id: 'plants', name: 'Plant', kind: 'list', options: PLANTS.map((label) => ({ label, group: null, isOff: false })), chosen: one.chosen, value: '', min: '', max: '' });
    if (input.type === 'text') {
      const letters = Array.from(new Intl.Segmenter().segment(one.written), ({ segment }) => segment);
      if (one.hasFocus) one.written = letters.slice(0, letters.length - input.replaces).join('') + input.text;
      one.composed = '';
    } else if (input.type === 'compose') one.composed = one.hasFocus ? input.text : '';
    else if (input.type === 'key') {
      if (one.hasFocus && input.key === 'Backspace') one.written = one.written.slice(0, -1);
      else if (one.hasFocus && [...input.key].length === 1 && !input.command && !input.control) one.written += input.key;
    } else if (input.type === 'choose') {
      if (typeof input.chosen === 'number' && PLANTS[input.chosen]) one.chosen = input.chosen;
    } else if (input.type === 'press' || input.type === 'click' || (input.type === 'mouse' && input.does === 'down')) {
      const isOn = (what: keyof typeof PLACES, number: number) => {
        if (input.type === 'press') return input.number === number;
        const { x, y, width, height } = PLACES[what];
        return input.x >= x && input.x < x + width && input.y >= y && input.y < y + height;
      };
      one.hasFocus = isOn('field', 3);
      if (isOn('list', 4)) return choices();
      if (isOn('share', 2)) this.shares(one, by);
    }
    return null;
  }

  /** Its button. */
  private shares(one: Played, by: string) {
    const { address } = one.page;
    if (address.includes('file')) {
      const askId = randomUUID();
      one.acts.set(askId, () => {});
      this.toFar?.event({ type: 'asks-file', pageId: one.page.id, askId, isMany: false }, by);
    } else if (address.includes('download')) void this.saves(one, by);
    else if (address.includes('beside')) this.opens(one, `${new URL(address).origin}/opened`);
    else this.change(one, { title: 'Shared' });
  }

  private async saves(one: Played, by: string) {
    const folder = await mkdtemp(join(tmpdir(), 'puffin-played-'));
    try {
      await writeFile(join(folder, 'garden.txt'), 'Roses');
      await this.toFar?.download(one.page.id, join(folder, 'garden.txt'), by);
    } catch {
      // The device is gone.
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** As a click there does it. */
  private opens(from: Played, address: string) {
    const { by } = from;
    const other = this.add(from.page.projectId, from.page.chatId);
    other.by = by;
    this.tellWho({ type: 'opened', page: other.page, from: from.page.id }, by);
    if (by !== null) this.tell({ type: 'page', page: other.page });
    this.toFar?.event({ type: 'page', page: other.page }, null, by);
    this.go(other, address);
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
    if (!mine) this.tellAll({ type: 'opened', page: one.page, from: null });
    if (one.page.agent === 'taken' && this.round === round) return tell(id, { type: 'taken' });
    this.round = round;
    this.change(one, { agent: 'uses' });
    if (job.do === 'open') this.go(one, address);
    setTimeout(() => {
      if (address.includes('take') && what === 'act') {
        this.change(one, { agent: 'taken' });
        return tell(id, { type: 'taken' });
      }
      const small = picture(one);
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
    open: ({ projectId, chatId, address, instead }, by) => {
      const wanted = address === undefined ? null : typedAddress(address);
      const known = this.pages.get(this.back.get(instead ?? '') ?? '');
      if (known) return { page: known.page };
      const one = this.add(projectId, chatId);
      if (instead !== undefined) this.back.set(instead, one.page.id);
      one.by = by;
      if (wanted) this.go(one, wanted);
      else this.change(one, {});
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
      if (this.pages.delete(pageId)) this.tellAll({ type: 'closed', pageId });
      return {};
    },
    place: ({ pageId }) => (this.one(pageId), {}),
    focus: ({ pageId }) => (this.one(pageId), {}),
    keys: ({ taken }) => ((this.taken = taken), {}),
    takeOver: ({ pageId }) => (this.change(this.one(pageId), { agent: this.one(pageId).page.agent && 'taken' }), {}),
    giveBack: ({ pageId }) => (this.change(this.one(pageId), { agent: this.one(pageId).page.agent && 'uses' }), {}),
    still: ({ pageId }) => ({ picture: picture(this.one(pageId)) }),
    // Nobody can click here, so after a moment the button of the picture is chosen.
    point: ({ pageId, isOn }) => {
      const one = this.one(pageId);
      clearTimeout(one.timer);
      this.change(one, { isPointing: isOn });
      if (isOn && !one.page.address.includes('slow')) one.timer = setTimeout(() => {
        this.change(one, { isPointing: false });
        this.tellWho({ type: 'pointed', pageId, still: picture(one), box: PLACES.share, pointed: pointed(one.page), written: one.page.address.includes('plain') ? null : { file: '/src/plants.ts', line: 12 } }, one.by);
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
      one.acts.get(refusedId)?.();
      this.dismiss(one, refusedId);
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
    const one: Played = { page, history: [], at: -1, acts: new Map(), by: null, written: '', composed: '', chosen: 0, hasFocus: false, isDrawn: false, size: null };
    this.pages.set(page.id, one);
    return one;
  }

  private dismiss(one: Played, refusedId = one.page.refused?.id) {
    const [refused = null, ...alsoRefused] = [one.page.refused, ...one.page.alsoRefused].filter((other) => other && other.id !== refusedId) as Refused[];
    this.change(one, { refused, alsoRefused });
  }

  private change(one: Played, next: Partial<Page>) {
    one.page = { ...one.page, ...next };
    if (!this.pages.has(one.page.id)) return;
    this.tellAll({ type: 'page', page: one.page });
    this.draw(one);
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
    if (has('passkey')) refuse(noPasskeys(url), ['Open in your own browser', () => {
      if (one.by !== null) throw new ProblemError('only-there', 'This opens in another browser on the computer that Puffin is on.', `Open ${url.href} in the browser of this device yourself, or do it there.`);
    }]);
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
    if (has('new-tab')) this.opens(one, `${url.origin}/opened`);
  }
}

const pointed = ({ address, title }: Page): Pointed => ({
  address: address.split(/[?#]/)[0]!, title, window: { width: 800, height: 500 }, role: 'button', name: 'Share garden', tag: 'button', selector: 'main > button.share', text: 'Share garden',
  html: '<button class="share">Share garden</button>', size: { width: 160, height: 44 }, color: 'rgb(255, 255, 255)', background: 'rgb(63, 107, 79)', font: '400 16px sans-serif',
  component: address.includes('plain') ? null : 'ShareButton', source: null, picture: null,
});

function picture({ page: { title, address, isLoading, problem }, written, composed, chosen, size }: Played): string | null {
  if (!address || isLoading || problem) return null;
  const { width, height } = size ?? { width: 800, height: 500 };
  const words = (text: string) => text.replace(/[&<>]/g, (sign) => `&#${sign.charCodeAt(0)};`);
  const text = (x: number, y: number, what: string, fill = '#26312b', large = 16) => `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${large}" fill="${fill}">${words(what)}</text>`;
  const box = ({ x, y, width, height }: (typeof PLACES)['share'], fill: string, round: number) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${round}" fill="${fill}"/>`;
  const { share, field, list } = PLACES;
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#f6f4ec"/><rect width="100%" height="64" fill="#3f6b4f"/>${text(24, 42, title, '#fff', 24)}${box({ x: 24, y: 96, width: Math.max(0, width - 48), height: 180 }, '#dfe8d8', 12)}${box(share, '#3f6b4f', 22)}${text(60, 328, 'Share garden', '#fff')}${box(field, '#fff', 6)}${text(32, 384, written + composed)}${box(list, '#fff', 6)}${text(208, 384, PLANTS[chosen]!)}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(drawing).toString('base64')}`;
}
