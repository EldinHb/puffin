import { dialog, type BrowserWindow, type DownloadItem } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { copyFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { PRODUCT } from '../../protocol/index.ts';

/** So that macOS checks a program that came from the web before it runs, as with other browsers. Electron does not do it. */
async function mark(path: string): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  const time = Math.floor(Date.now() / 1000).toString(16);
  return promisify(execFile)('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${time};${PRODUCT};`, path]).then(() => true, () => false);
}

/** Puts it in its place in one step, and marked before that. Gives whether the mark is on it. */
async function moveMarked(from: string, to: string): Promise<boolean> {
  const isMarked = await mark(from);
  try {
    await rename(from, to);
    return isMarked;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
  }
  const beside = join(dirname(to), `.${randomUUID()}.part`); // Another disk.
  try {
    await copyFile(from, beside);
    const isMarkedThere = await mark(beside);
    await rename(beside, to);
    return isMarkedThere;
  } finally {
    await rm(beside, { force: true });
  }
}

/** Files from the web come together in Puffin's own folder, and only go where the user said once they are whole. */
export class Downloads {
  private static readonly cleaned = new Set<string>();
  private readonly folder: string;

  constructor(
    private readonly window: BrowserWindow,
    home: string,
  ) {
    this.folder = join(home, 'browser-downloads');
    // What a crash left. A later window must leave alone what still comes in.
    if (!Downloads.cleaned.has(this.folder)) rmSync(this.folder, { recursive: true, force: true });
    Downloads.cleaned.add(this.folder);
  }

  /** `say` tells the user what went wrong. */
  async save(item: DownloadItem, name: string, say: (text: string) => void) {
    const path = join(this.folder, randomUUID());
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    item.setSavePath(path); // At once, or Electron asks by itself.
    const whole = new Promise<boolean>((done) => item.once('done', (_, state) => done(state === 'completed')));
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(this.window, { defaultPath: name, title: `Save “${name}”`, properties: ['showOverwriteConfirmation', 'createDirectory'] });
      if (canceled || !filePath) return item.cancel();
      if (!(await whole)) return say(`“${name}” could not be saved whole.`);
      if (!(await moveMarked(path, filePath))) say(`“${name}” is saved, but Puffin could not mark it as a file from the web. macOS will not check it when you open it.`);
    } catch (error) {
      item.cancel();
      say(`“${name}” could not be saved there: ${(error as Error).message}`);
    } finally {
      await whole;
      await rm(path, { force: true }).catch(() => {});
    }
  }
}
