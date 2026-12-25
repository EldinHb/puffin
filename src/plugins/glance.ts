import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import type { Host } from '../plugin-api/index.ts';

/** What git writes when something other than a file changes. Not its folders: Puffin itself makes files in there. */
const OWN = ['HEAD', 'index', 'FETCH_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'rebase-merge', 'rebase-apply'];
const COMMON = ['packed-refs', 'config', 'info/exclude', 'refs/heads', 'refs/remotes', 'reftable/tables.list'];
/** Files that are looked at before others get a turn. */
const PIECE = 500;
/** Changed files that are looked at each time, also in a very large repository. */
const MOST = 500;
/** How much longer than one look at all files took, the next one waits. Less when something can have changed them. */
const SHARE = 20;
const SOON_SHARE = 4;

/**
 * Whether `git status` can say something else than last time, from the times and sizes on the disk alone: of all
 * files that git follows, of their folders, and of git's own files. No program runs for it.
 */
export class Glance {
  private places: { own: string; common: string } | null = null;
  private followed: string[] = [];
  /** The times of the index that `followed` is from. */
  private index: string | null | undefined;
  private changed: string[] = [];
  private paths: string[] = [];
  private near = '';
  private far = '';
  private farAt = 0;
  private farTook = 0;

  constructor(private readonly host: Pick<Host, 'git'>, private readonly folder: string) {}

  /** Just before git looks, so that what changes meanwhile is seen the next time. */
  async begin() {
    const { host, folder } = this;
    if (!this.places) {
      const said = await host.git(folder, ['rev-parse', '--absolute-git-dir', '--git-common-dir']).catch(() => null);
      const [own, common] = said?.trimEnd().split('\n') ?? [];
      if (own && common) this.places = { own: resolve(folder, own), common: resolve(folder, common) };
    }
    const index = this.places && timesOf(join(this.places.own, 'index'));
    if (index !== this.index) {
      const list = this.places && (await host.git(folder, ['ls-files', '-z', '--cached']).catch(() => null));
      this.followed = list?.split('\0').filter(Boolean) ?? [];
      this.index = index;
      this.renew();
    }
    await this.take();
  }

  /** What git said is different, with paths from the folder. */
  async end(changed: string[]) {
    if (changed.join('\0') === this.changed.join('\0')) return;
    const { near, far } = this;
    await this.take();
    const isSame = near === this.near && far === this.far;
    this.changed = changed;
    this.renew();
    await this.take();
    if (!isSame) this.near = ''; // Something changed while git looked, so the next look is in full.
  }

  async sees(isAsked: boolean): Promise<boolean> {
    if (this.nearNow() !== this.near) return true;
    if (Date.now() < this.farAt + (isAsked ? SOON_SHARE : SHARE) * this.farTook) return false;
    return (await this.farNow()) !== this.far;
  }

  private async take() {
    this.near = this.nearNow();
    this.far = await this.farNow();
  }

  private renew() {
    const paths = new Set(['']);
    for (const path of [...this.followed, ...this.changed]) {
      paths.add(path);
      for (let at = path.lastIndexOf('/'); at > 0 && !paths.has(path.slice(0, at)); at = path.lastIndexOf('/', at - 1)) paths.add(path.slice(0, at));
    }
    this.paths = [...paths];
  }

  private nearNow(): string {
    const files = this.changed.slice(0, MOST).map((path) => join(this.folder, path));
    if (this.places) {
      const { own, common } = this.places;
      files.push(...OWN.map((name) => join(own, name)), ...COMMON.map((name) => join(common, name)));
      const branch = /^ref: refs\/heads\/(.+)$/m.exec(read(join(own, 'HEAD')))?.[1];
      if (branch) files.push(join(common, 'refs/heads', branch));
      for (const remote of namesIn(join(common, 'refs/remotes'))) {
        files.push(join(common, 'refs/remotes', remote));
        if (branch) files.push(join(common, 'refs/remotes', remote, branch), dirname(join(common, 'refs/remotes', remote, branch)));
      }
    }
    return files.map(timesOf).join('\n');
  }

  private async farNow(): Promise<string> {
    const hash = createHash('sha1');
    const began = Date.now();
    for (let at = 0; at < this.paths.length; at += PIECE) {
      if (at) await breathe();
      hash.update(this.paths.slice(at, at + PIECE).map((path) => timesOf(join(this.folder, path))).join('\n'));
    }
    this.farAt = Date.now();
    this.farTook = this.farAt - began;
    return hash.digest('hex');
  }
}

function timesOf(path: string): string {
  try {
    const about = lstatSync(path, { throwIfNoEntry: false });
    return about ? `${about.ino} ${about.size} ${about.mtimeMs} ${about.ctimeMs}` : '';
  } catch {
    return 'closed';
  }
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
