import type { Session } from 'electron';
import { ProblemError, visible, type StudioDid, type StudioJob } from '../../protocol/index.ts';
import type { EngineLink } from '../engine-link.ts';
import { Panel } from './panel.ts';

// Panels in which an agent tries what it made. They are of a preview, so all they get is made up, and they are never on
// the screen: the user has the same preview in a panel of their own, where no agent clicks.

const SIZE = { x: 0, y: 0, width: 900, height: 700 };
/** For a page to come to rest, in milliseconds. */
const REST = 400;
const LONGEST_LOAD = 10_000;
const LONGEST = 20_000;
const MOST_ERRORS = 20;
/** Beside that of the page, which cannot see what is in here. */
const WORLD = 1717;

type Job = Exclude<StudioJob, { do: 'close' }>;

export class Tries {
  private readonly open = new Map<string, { panel: Panel; errors: string[]; hash: string; file: string; hasEnded: string | null }>();

  constructor(
    private readonly sessionOf: (pluginId: string, hash: string) => Promise<Session>,
    private readonly addressOf: (pluginId: string, file: string) => string,
    private readonly engine: () => EngineLink | null,
  ) {}

  async work(job: Job): Promise<StudioDid> {
    try {
      const known = this.open.get(job.chatId);
      const file = job.do === 'open' ? job.file : known?.file;
      if (!file) throw new ProblemError('invalid', 'Open a panel first.');
      // After a change of the files it begins again, and numbers of before mean nothing.
      const isAgain = job.do === 'open' || known?.hash !== job.hash || known.hasEnded !== null;
      if (isAgain) await this.begin(job.chatId, job.pluginId, job.hash, file);
      const one = this.open.get(job.chatId)!;
      const say = isAgain && job.do !== 'open' && job.do !== 'look' ? 'The files changed, so the panel was opened again and nothing was done. The numbers are new.' : null;
      const page = await one.panel.view.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${HAND})(${JSON.stringify(say ? { do: 'look' } : job)}, ${REST})` }]) as { page: string; problem: string | null };
      return { page: visible(page.page).slice(0, LONGEST), problem: say ?? page.problem ?? one.hasEnded, errors: one.errors.splice(0) };
    } catch (error) {
      return { page: '', problem: error instanceof ProblemError ? error.message : `This did not work: ${visible((error as Error).message).slice(0, 300)}`, errors: this.open.get(job.chatId)?.errors.splice(0) ?? [] };
    }
  }

  close(chatId: string) {
    this.open.get(chatId)?.panel.close();
    this.open.delete(chatId);
  }

  closeAll() {
    for (const chatId of [...this.open.keys()]) this.close(chatId);
  }

  private async begin(chatId: string, pluginId: string, hash: string, file: string) {
    this.close(chatId);
    const own = await this.sessionOf(pluginId, hash);
    const errors: string[] = [];
    const panel = new Panel(own, this.addressOf(pluginId, file), { pluginId, hash, projectId: null, chatId: null }, { about: null, text: null }, this.engine, {
      takes: () => false, focused: () => {}, giveBack: () => {}, look: () => null, tell: () => {},
      ended: ({ message }) => {
        const one = this.open.get(chatId);
        if (one?.panel === panel) one.hasEnded = message;
      },
    });
    this.open.set(chatId, { panel, errors, hash, file, hasEnded: null });
    const page = panel.view.webContents;
    panel.view.setBounds(SIZE);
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
