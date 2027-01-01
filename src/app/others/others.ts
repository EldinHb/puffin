import { ipcMain, type WebContents } from 'electron';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { disk } from '../../platform/index.ts';
import { type Other } from '../../protocol/index.ts';
import { readAddress } from './address.ts';
import { OtherList } from './list.ts';
import { PREFIX } from './route.ts';
import { clear, OtherWindow, signOff, type OtherWindowOptions } from './window.ts';

/** How long the other Mac gets to take this one from its devices, in milliseconds. */
const SIGN_OFF = 5000;

export interface OthersOptions extends Pick<OtherWindowOptions, 'folder' | 'awayPage' | 'isHidden' | 'front'> {
  /** The other Puffin can be on this computer too, as in a test. */
  mayBeHere: boolean;
  /** Where other devices find the Puffin of this Mac. Null when they do not. */
  ownAddress(): string | null;
  /** The list changed, or which of their windows is in front. */
  onChange(): void;
}

/** The Puffins on other Macs: which ones there are, and their windows. */
export class Others {
  private readonly list: OtherList;
  private readonly windows = new Map<string, OtherWindow>();
  private isQuitting = false;
  private computer: Promise<string> | null = null;
  /** Those that are opening, so that two clicks give one window. */
  private readonly opening = new Map<string, Promise<OtherWindow>>();

  constructor(private readonly options: OthersOptions) {
    this.list = new OtherList(options.folder);
    void this.sweep();
    this.listen();
  }

  all = (): Other[] => this.list.others.map(({ id, name, address, usedAt }) => ({ id, name, address, usedAt, isOpen: this.windows.has(id) }));

  /** The one in front, if any. */
  inFront = (): OtherWindow | undefined => [...this.windows.values()].find(({ window }) => window.isFocused());

  /** At the start: the windows that were open. */
  restore(isQuiet: boolean) {
    for (const { id, isOpen, usedAt, isAsking } of this.list.others) {
      if (isOpen) void this.window(id, null, isQuiet ? 'quiet' : 'behind').catch((error: unknown) => console.error(error));
      else if (usedAt === null && !isAsking) this.list.remove(id); // A crash left it.
    }
  }

  /** Those that opened without taking the screen. */
  show() {
    for (const one of this.windows.values()) if (!one.window.isVisible()) one.show();
  }

  async add(text: string): Promise<Other> {
    const { address, code } = readAddress(text, { own: this.options.ownAddress(), mayBeHere: this.options.mayBeHere });
    const { id } = this.list.at(address) ?? this.list.add(address);
    await this.open(id, code);
    return this.all().find((one) => one.id === id)!;
  }

  async open(id: string, code: string | null = null) {
    this.list.known(id);
    const isThere = this.windows.has(id) || this.opening.has(id);
    const one = await this.window(id, code, 'front');
    if (!isThere) return;
    one.pairWith(code);
    one.show();
  }

  rename(id: string, name: string) {
    this.list.rename(id, name);
    this.windows.get(id)?.rename(this.list.known(id).name);
    this.options.onChange();
  }

  async forget(id: string): Promise<{ isSignedOff: boolean }> {
    const other = this.list.known(id);
    this.list.remove(id);
    this.windows.get(id)?.window.destroy(); // Without a last word of its page, which could keep something again.
    this.options.onChange();
    const isSignedOff = await signOff(other, SIGN_OFF);
    await clear(id);
    return { isSignedOff };
  }

  awake() {
    for (const one of this.windows.values()) one.awake();
  }

  /** From now on a window that closes comes back at the next start. */
  quitting() {
    this.isQuitting = true;
  }

  private window(id: string, code: string | null, comes: OtherWindowOptions['comes']): Promise<OtherWindow> {
    const there = this.windows.get(id);
    if (there) return Promise.resolve(there);
    const opening = this.opening.get(id) ?? this.make(id, code, comes).finally(() => this.opening.delete(id));
    this.opening.set(id, opening);
    return opening;
  }

  private async make(id: string, code: string | null, comes: OtherWindowOptions['comes']): Promise<OtherWindow> {
    const { folder, awayPage, isHidden, front } = this.options;
    const computer = await (this.computer ??= disk.computerName());
    const other = this.list.known(id); // It can be forgotten meanwhile.
    const one = new OtherWindow(other, code, {
      folder, awayPage, isHidden, front, comes, computer,
      onSignedIn: (name) => {
        this.list.change(id, { usedAt: Date.now() });
        if (this.list.calls(id, name)) this.windows.get(id)?.rename(this.list.known(id).name);
        this.options.onChange();
      },
      onPaired: () => this.list.change(id, { usedAt: Date.now() }),
      onAsking: (isAsking) => this.list.change(id, { isAsking }),
      onClosed: () => {
        this.windows.delete(id);
        if (this.isQuitting || !this.list.find(id)) return;
        const { usedAt, isAsking } = this.list.known(id);
        if (usedAt === null && !isAsking) this.list.remove(id); // This Mac was never connected there, so there is nothing to come back to.
        else this.list.change(id, { isOpen: false });
        this.options.onChange();
      },
    });
    this.windows.set(id, one);
    for (const event of ['focus', 'blur'] as const) one.window.on(event as 'focus', () => this.options.onChange());
    this.list.change(id, { isOpen: true });
    this.options.onChange();
    return one;
  }

  /** The folders of those that were forgotten. Not when the list could not be read: then nobody knows which those are. */
  private async sweep() {
    if (!this.list.isCertain) return;
    const folder = join(this.options.folder, 'Partitions');
    for (const name of await readdir(folder).catch(() => [])) {
      if (name.startsWith(PREFIX) && !this.list.find(name.slice(PREFIX.length))) await rm(join(folder, name), { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) => console.error(error));
    }
  }

  /** The channels of these windows alone. Each looks which window asks, and with which page in it. */
  private listen() {
    const from = (sender: WebContents) => [...this.windows.values()].find(({ window }) => !window.isDestroyed() && window.webContents === sender);
    ipcMain.on('other:notify', (event, next: unknown) => {
      const one = from(event.sender);
      if (one?.isPage(event)) one.notify(next);
    });
    ipcMain.handle('other:open-link', async (event, address: unknown) => {
      const one = from(event.sender);
      if (one?.isPage(event)) await one.openLink(address);
    });
    ipcMain.handle('other:retry', async (event) => {
      const one = from(event.sender);
      if (one?.isAway(event)) await one.look();
    });
    ipcMain.on('other:close', (event) => {
      const one = from(event.sender);
      if (one?.isAway(event)) one.close();
    });
  }
}
