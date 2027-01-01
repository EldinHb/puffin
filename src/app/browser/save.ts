import { dialog, type BrowserWindow, type DownloadItem } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { copyFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { desktop } from '../../platform/index.ts';
import { ProblemError } from '../../protocol/index.ts';

/** Puts it in its place in one step, and marked before that. Gives whether the mark is on it. */
async function moveMarked(from: string, to: string): Promise<boolean> {
  const isMarked = await desktop.markDownload(from);
  try {
    await rename(from, to);
    return isMarked;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
  }
  const beside = join(dirname(to), `.${randomUUID()}.part`); // Another disk.
  try {
    await copyFile(from, beside);
    const isMarkedThere = await desktop.markDownload(beside);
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

  /** For a user on another device, where no dialog of this computer helps. `give` gets the whole file, which is deleted after that. */
  async give(item: DownloadItem, name: string, give: (path: string) => Promise<void>, say: (text: string) => void) {
    const folder = join(this.folder, randomUUID());
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, name);
    item.setSavePath(path);
    try {
      if ((await new Promise((done) => item.once('done', (_, state) => done(state)))) !== 'completed') return say(`“${name}” could not be saved whole.`);
      await desktop.markDownload(path);
      await give(path);
    } catch (error) {
      say(`“${name}” did not get to your device: ${error instanceof ProblemError ? error.message : 'the connection was lost.'}`);
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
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
      if (!(await moveMarked(path, filePath))) say(`“${name}” is saved, but Puffin could not mark it as a file from the web. ${desktop.words.system} will not check it when you open it.`);
    } catch (error) {
      item.cancel();
      say(`“${name}” could not be saved there: ${(error as Error).message}`);
    } finally {
      await whole;
      await rm(path, { force: true }).catch(() => {});
    }
  }
}
