import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCT, type Bare, type EngineMessage, type Plugin, type Problem } from '../protocol/index.ts';

/** After this many starts that did not come far, the next one is without plugins from outside. */
const MOST = 2;
/** A window that is there this long has started, in milliseconds. */
const STARTED = 15_000;
const SHIFT = 1 << 17;
/** Asking takes about 150 ms. A system that says nothing cannot hold up the window. */
const LONGEST = 1500;

/**
 * Counts the starts of the window that did not come far, also over several starts of the app: it can go down with
 * the window, or the user can end it because nothing moves. The number is on the disk while it is not certain.
 */
export class Starts {
  private readonly file: string;
  private timer: NodeJS.Timeout | undefined;
  /** Why this Puffin goes without plugins from outside. It stays so until it is opened again. */
  bare: Bare | null = null;

  constructor(private readonly folder: string) {
    this.file = join(folder, 'starting');
  }

  /** Before the first one. The system is only asked when there is something to leave out. */
  async ask(isHeld: () => Promise<boolean>) {
    if (this.hasPlugins() && (await isHeld())) this.bare = 'asked';
  }

  /** The page is about to load. */
  begin() {
    clearTimeout(this.timer);
    const before = this.count();
    if (before >= MOST && this.hasPlugins()) this.bare ??= 'crashed';
    try {
      writeFileSync(this.file, `${before + 1}`, { mode: 0o600 });
    } catch (error) {
      console.error(error); // Without it Puffin still opens.
    }
    this.timer = setTimeout(() => this.done(), STARTED);
  }

  /** The window is gone, so this one did not start. */
  lost() {
    clearTimeout(this.timer);
  }

  /** It started, or the user ended it as usual. */
  done() {
    clearTimeout(this.timer);
    rmSync(this.file, { force: true });
  }

  private count(): number {
    try {
      return Number(readFileSync(this.file, 'utf8')) || 0;
    } catch {
      return 0;
    }
  }

  private hasPlugins(): boolean {
    try {
      return readdirSync(join(this.folder, 'plugins')).some((name) => !name.startsWith('.'));
    } catch {
      return false;
    }
  }
}

/** Electron cannot say which keys are held before a window has the keyboard. */
export const isShiftHeld = () =>
  new Promise<boolean>((resolve) => {
    if (process.platform !== 'darwin') return resolve(false);
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import(`Cocoa`); String($.NSEvent.modifierFlags)'], { timeout: LONGEST }, (error, flags) => resolve(!error && (Number(flags) & SHIFT) !== 0));
  });

const why = (bare: Bare): Problem => ({
  code: 'plugin-off',
  message: bare === 'crashed' ? `The window of ${PRODUCT} crashed twice while it opened, so this time it goes without the plugins that you added.` : `You held Shift, so ${PRODUCT} opened without the plugins that you added.`,
  fix: `Quit ${PRODUCT} and open it again to use them.${bare === 'crashed' ? ' If it crashes again, turn off or remove the one that you added last.' : ''}`,
});

/** The same message, in which every plugin from outside is off. So nothing in the window can use one by accident. */
export function withoutOutside(message: EngineMessage, bare: Bare): EngineMessage {
  const off = (plugin: Plugin): Plugin => (plugin.outside ? { ...plugin, isOn: false, running: [], outside: { ...plugin.outside, problem: plugin.outside.problem ?? why(bare) } } : plugin);
  if (message.type === 'welcome' && message.snapshot) return { ...message, snapshot: { ...message.snapshot, plugins: message.snapshot.plugins.map(off) } };
  if (message.type === 'change' && message.change.type === 'plugin') return { ...message, change: { ...message.change, plugin: off(message.change.plugin) } };
  return message;
}
