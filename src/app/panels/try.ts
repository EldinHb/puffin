import { nativeImage, type NativeImage, type Session, type View } from 'electron';
import { ProblemError, seedOfTheme, visible, type PanelLook, type StudioDid, type StudioJob } from '../../protocol/index.ts';
import type { EngineLink } from '../engine-link.ts';
import { coloursOf } from '../../ui/theme/colour.ts';
import { tokensOf } from '../../ui/theme/tokens.ts';
import { drawn, within } from '../browser/point.ts';
import { Panel } from './panel.ts';

// Panels in which an agent tries what it made. They are of a preview, so all they get is made up, and they are never on
// the screen: the user has the same preview in a panel of their own, where no agent clicks.

/** As wide as a pane beside the chat. */
const SIZE = { x: 0, y: 0, width: 700, height: 700 };
/** In characters, as a step can keep it. */
const LARGEST = 550_000;
/** For a page to come to rest, in milliseconds. */
const REST = 400;
const LONGEST_LOAD = 10_000;
const LONGEST = 20_000;
const MOST_ERRORS = 20;
/** Of the kit. It has nothing of the plugin. */
const SAMPLE = 'puffin/theme.html';
/** Beside that of the page, which cannot see what is in here. */
const WORLD = 1717;

type Job = Exclude<StudioJob, { do: 'close' }>;

export interface AroundTries {
  sessionOf(pluginId: string, hash: string): Promise<Session>;
  addressOf(pluginId: string, file: string): string;
  engine: () => EngineLink | null;
  /** As the window has it, and in the other mode. */
  looks(): { now: PanelLook | null; other: PanelLook | null };
  attach(view: View): void;
  detach(view: View): void;
}

export class Tries {
  private readonly open = new Map<string, { panel: Panel; errors: string[]; hash: string; file: string; hasEnded: string | null }>();

  constructor(private readonly around: AroundTries) {}

  async work(job: Job): Promise<StudioDid> {
    try {
      if (job.do === 'theme') return { page: '', problem: null, errors: [], picture: await this.themeOf(job) };
      const known = this.open.get(job.chatId);
      const file = job.do === 'open' ? job.file : known?.file;
      if (!file) throw new ProblemError('invalid', 'Open a panel first.');
      // After a change of the files it begins again, and numbers of before mean nothing.
      const isAgain = job.do === 'open' || known?.hash !== job.hash || known.hasEnded !== null;
      if (isAgain) await this.begin(job.chatId, job.pluginId, job.hash, file);
      const one = this.open.get(job.chatId)!;
      const say = isAgain && (job.do === 'click' || job.do === 'type') ? 'The files changed, so the panel was opened again and nothing was done. The numbers are new.' : null;
      const page = await one.panel.view.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${HAND})(${JSON.stringify(say ? { do: 'look' } : job)}, ${REST})` }]) as { page: string; problem: string | null };
      // With “open” it comes along, because agents do not think of asking for it. What is on the panel counts without it too.
      const picture = one.hasEnded ? null : job.do === 'picture' ? await this.pictureOf(one.panel) : job.do === 'open' ? await this.pictureOf(one.panel).catch(() => null) : null;
      return { page: visible(page.page).slice(0, LONGEST), problem: say ?? page.problem ?? one.hasEnded, errors: one.errors.splice(0), picture };
    } catch (error) {
      return { page: '', problem: error instanceof ProblemError ? error.message : `This did not work: ${visible((error as Error).message).slice(0, 300)}`, errors: this.open.get(job.chatId)?.errors.splice(0) ?? [], picture: null };
    }
  }

  close(chatId: string) {
    const one = this.open.get(chatId);
    if (!one) return;
    this.open.delete(chatId);
    this.around.detach(one.panel.view);
    one.panel.close();
  }

  closeAll() {
    for (const chatId of [...this.open.keys()]) this.close(chatId);
  }

  private async themeOf({ chatId, pluginId, hash, theme, fonts }: Extract<Job, { do: 'theme' }>): Promise<string> {
    await this.begin(chatId, pluginId, hash, SAMPLE);
    const dressed = (look: PanelLook): PanelLook => ({
      ...look,
      tokens: { ...look.tokens, ...tokensOf(theme), ...coloursOf(theme, seedOfTheme(theme) ?? look.tokens['primary']!, look.isDark).colours },
      fonts: [...fonts.map((one) => ({ ...one, weight: 'normal' })), ...look.fonts].slice(0, 6),
    });
    const { now, other } = this.around.looks();
    try {
      return await this.pictureOf(this.open.get(chatId)!.panel, { now: now && dressed(now), other: other && dressed(other) });
    } finally {
      this.close(chatId);
    }
  }

  /** Light at the left and dark at the right, so that the agent sees both at once. */
  private async pictureOf(panel: Panel, { now, other } = this.around.looks()): Promise<string> {
    if (!now || !other) throw new ProblemError('invalid', 'The window is not ready yet, so there is no picture. Try it again in a moment.');
    const page = panel.view.webContents;
    const take = async (look: PanelLook) => {
      panel.show(look);
      await new Promise((resolve) => setTimeout(resolve, REST)); // Colours can change slowly.
      await drawn(page);
      const view = await within(page.capturePage());
      if (view.isEmpty()) throw new ProblemError('command-failed', 'There is no picture of this panel now.');
      return view;
    };
    try {
      return beside(await take(now.isDark ? other : now), await take(now.isDark ? now : other));
    } finally {
      panel.show(now);
    }
  }

  private async begin(chatId: string, pluginId: string, hash: string, file: string) {
    this.close(chatId);
    const own = await this.around.sessionOf(pluginId, hash);
    const errors: string[] = [];
    const panel = new Panel(own, this.around.addressOf(pluginId, file), { pluginId, hash, projectId: null, chatId: null }, { about: null, text: null }, this.around.engine, {
      takes: () => false, focused: () => {}, giveBack: () => {}, look: () => this.around.looks().now, tell: () => {},
      ended: ({ message }) => {
        const one = this.open.get(chatId);
        if (one?.panel === panel) one.hasEnded = message;
      },
    });
    this.open.set(chatId, { panel, errors, hash, file, hasEnded: null });
    const page = panel.view.webContents;
    panel.view.setBounds(SIZE);
    this.around.attach(panel.view);
    page.on('console-message', ({ level, message, lineNumber, sourceId }) => {
      if (level !== 'error' || errors.length >= MOST_ERRORS) return;
      errors.push(visible(`${message} (${sourceId.split('/').slice(3).join('/')}:${lineNumber})`).slice(0, 500));
    });
    await new Promise<void>((resolve) => {
      page.once('did-finish-load', () => resolve());
      page.once('did-fail-load', () => resolve());
      page.once('destroyed', () => resolve());
      setTimeout(resolve, LONGEST_LOAD);
    });
  }
}

/** Two pictures of the same size as one JPEG. */
function beside(left: NativeImage, right: NativeImage): string {
  const { width, height } = SIZE;
  // Made anew, because a picture of a sharp screen has more pixels than it says.
  const [one, two] = [left, right].map((view) => nativeImage.createFromBuffer(view.toPNG()).resize({ width, height }).toBitmap()) as [Buffer, Buffer];
  const row = width * 4;
  const both = Buffer.alloc(row * 2 * height);
  for (let y = 0; y < height; y++) {
    one.copy(both, y * row * 2, y * row, (y + 1) * row);
    two.copy(both, y * row * 2 + row, y * row, (y + 1) * row);
  }
  const picture = nativeImage.createFromBitmap(both, { width: width * 2, height });
  for (const quality of [85, 60, 30]) {
    const data = `data:image/jpeg;base64,${picture.toJPEG(quality).toString('base64')}`;
    if (data.length <= LARGEST) return data;
  }
  throw new ProblemError('command-failed', 'The picture of this panel is too large.');
}

/** Runs beside the page. What can be clicked or typed in gets a number, which stays until the next look. */
const HAND = `async (job, rest) => {
  const later = (time) => new Promise((resolve) => setTimeout(resolve, time));
  const USABLE = 'a[href], button, input, select, textarea, summary, [role=button], [role=tab], [tabindex]:not([tabindex="-1"])';
  let problem = null;
  if (job.do === 'click' || job.do === 'type') {
    const one = globalThis.numbered?.[job.number - 1];
    if (!one?.isConnected) problem = 'There is no element with this number any more. Look again.';
    else if (one.disabled) problem = 'This element is turned off.';
    else if (job.do === 'click') one.click();
    else if (one instanceof HTMLSelectElement) {
      const option = [...one.options].find(({ value, text }) => value === job.text || text.trim() === job.text);
      if (option) one.value = option.value;
      else problem = 'It has no such choice: ' + [...one.options].map(({ text }) => text.trim()).join(', ');
    } else if (one instanceof HTMLInputElement || one instanceof HTMLTextAreaElement) one.value = job.text;
    else problem = 'Nobody can type in this element.';
    if (job.do === 'type' && !problem) for (const type of ['input', 'change']) one.dispatchEvent(new Event(type, { bubbles: true }));
  }
  await later(rest);
  const numbered = (globalThis.numbered = []);
  const lines = [];
  const isSeen = (one) => one.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const nameOf = (one) => (one.getAttribute('aria-label') || one.labels?.[0]?.textContent || one.placeholder || one.title || one.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 200);
  const walk = (at) => {
    for (const one of at.childNodes) {
      if (one.nodeType === Node.TEXT_NODE) {
        const text = one.textContent.trim().replace(/\\s+/g, ' ');
        if (text) lines.push(text);
      } else if (one instanceof Element && !/^(script|style|template|svg)$/i.test(one.tagName) && isSeen(one)) {
        if (one.matches(USABLE)) {
          numbered.push(one);
          const value = one instanceof HTMLInputElement && /^(checkbox|radio)$/.test(one.type) ? (one.checked ? ', on' : ', off') : 'value' in one && one.tagName !== 'BUTTON' ? ', has “' + one.value + '”' : '';
          lines.push('[' + numbered.length + '] ' + (one.getAttribute('role') || one.type || one.tagName).toLowerCase() + ' “' + nameOf(one) + '”' + value + (one.disabled ? ', turned off' : '') + (one.getAttribute('aria-selected') === 'true' ? ', chosen' : ''));
        } else walk(one);
      }
    }
  };
  walk(document.body);
  return { page: lines.join('\\n'), problem };
}`;
