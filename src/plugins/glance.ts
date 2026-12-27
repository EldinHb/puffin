import { lstatSync, readdirSync, readFileSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { disk } from '../platform/index.ts';
import type { Host } from '../plugin-api/index.ts';

/** What git writes when something other than a file changes. Not its folders: Puffin itself makes files in there. */
const OWN = ['HEAD', 'index', 'FETCH_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'rebase-merge', 'rebase-apply'];
const COMMON = ['packed-refs', 'config', 'info/exclude', 'refs/heads', 'refs/remotes', 'reftable/tables.list'];
/** How long it looks before others get a turn, in milliseconds. On a slow disk one file can take that long. */
const PIECE = 5;
/** Changed files that are looked at each time, also in a very large repository. */
const MOST = 500;
/** How much longer than one look at all files took, the next one waits. Less when something can have changed them. */
const SHARE = 20;
const SOON_SHARE = 4;
/** Some disks only know every other second. In milliseconds. */
const COARSE = 2000;

/**
 * Whether `git status` can say something else than last time, from the times and sizes on the disk alone: of all
 * files that git follows, of their folders, and of git's own files. No program runs for it.
 */
export class Glance {
  private readonly walk: Walk;
  private places: { own: string; common: string } | null = null;
  private changed: string[] = [];
  /** Of git's own files. */
  private git = '';
  /** The version of the walk that git's last answer goes with. */
  private version = -1;
  /** When git's last look began: by the clock, and as `performance.now` counts. */
  private began = { at: 0, now: 0 };
  private isUnsure = false;

  constructor(private readonly host: Pick<Host, 'git'>, private readonly folder: string) {
    this.walk = Walk.of(this, folder);
  }

  /** Nobody looks any more. */
  close() {
    this.walk.leave(this);
  }

  /** Just before git looks, so that what changes meanwhile is seen the next time. */
  async begin() {
    const { host, folder } = this;
    if (!this.places) {
      const said = await host.git(folder, ['rev-parse', '--absolute-git-dir', '--git-common-dir']).catch(() => null);
      const [own, common] = said?.trimEnd().split('\n') ?? [];
      if (own && common) this.places = { own: resolve(folder, own), common: resolve(folder, common) };
    }
    this.began = { at: Date.now(), now: performance.now() };
    this.git = await this.gitNow();
    await this.walk.follow(host, this.places && join(this.places.own, 'index'));
    this.version = this.walk.version;
  }

  /** What git said is different, with paths from the folder. */
  async end(changed: string[]) {
    // Git knows these as they are now, unless they changed after it began.
    const { isLater, isOnlyThis } = await this.walk.take(this, [...new Set([...this.changed, ...changed])], changed, this.version, this.began);
    if (isOnlyThis) this.version = this.walk.version;
    this.isUnsure = isLater;
    this.changed = changed;
  }

  async sees(isAsked: boolean): Promise<boolean> {
    const { walk } = this;
    if (this.isUnsure || walk.version !== this.version || (await this.gitNow()) !== this.git) return true;
    if (await walk.differs(this.changed.slice(0, MOST))) return true;
    if (Date.now() < walk.at + (isAsked ? SOON_SHARE : SHARE) * walk.took) return false;
    await walk.go();
    return walk.version !== this.version;
  }

  private async gitNow(): Promise<string> {
    if (!this.places) return '';
    const { own, common } = this.places;
    const files = [...OWN.map((name) => join(own, name)), ...COMMON.map((name) => join(common, name))];
    const branch = /^ref: refs\/heads\/(.+)$/m.exec(read(join(own, 'HEAD')))?.[1];
    if (branch) files.push(join(common, 'refs/heads', branch));
    for (const remote of namesIn(join(common, 'refs/remotes'))) {
      files.push(join(common, 'refs/remotes', remote));
      if (branch) files.push(join(common, 'refs/remotes', remote, branch), dirname(join(common, 'refs/remotes', remote, branch)));
    }
    const all: string[] = [];
    await inPieces(files, (file) => void all.push(timesOf(file).text));
    return all.join('\n');
  }
}

/** The times of all files of one folder, for everyone who looks at it. */
class Walk {
  private static readonly all = new Map<string, Walk>();
  static of(who: Glance, folder: string): Walk {
    const one = this.all.get(folder) ?? new Walk(folder);
    this.all.set(folder, one);
    one.extra.set(who, []);
    return one;
  }

  /** Another one each time that something is different. */
  version = 0;
  /** When the last look at all of them ended, and how long it took. */
  at = 0;
  took = 0;
  private readonly times = new Map<string, string>();
  /** When these times were first seen here, as `performance.now` counts. */
  private readonly seenAt = new Map<string, number>();
  /** Its times are by the clock of this computer. Those of a network folder can be behind. */
  private readonly isOurClock: boolean;
  /** What git follows, with the folders. */
  private followed = new Set<string>();
  /** The times of the index that `followed` is from. */
  private index: string | null | undefined;
  /** What git does not follow and somebody has to know about. */
  private readonly extra = new Map<Glance, string[]>();
  private going: Promise<void> | null = null;
  private listing: Promise<void> | null = null;

  private constructor(private readonly folder: string) {
    this.isOurClock = kindOf(folder) === kindOf(tmpdir());
  }

  leave(who: Glance) {
    this.extra.delete(who);
    if (!this.extra.size && Walk.all.get(this.folder) === this) Walk.all.delete(this.folder);
  }

  /** Knows what git follows now. Older times do no harm: what changed since then is only looked at once more. */
  async follow(host: Pick<Host, 'git'>, index: string | null) {
    await this.listing;
    const now = index && timesOf(index).text;
    if (now === this.index) return;
    const list = async () => {
      const text = index && (await host.git(this.folder, ['ls-files', '-z', '--cached']).catch(() => null));
      this.followed = new Set(withFolders(text?.split('\0').filter(Boolean) ?? []));
      for (const path of this.times.keys()) if (!this.followed.has(path)) {
        this.times.delete(path);
        this.seenAt.delete(path);
      }
      this.index = now;
      await this.going; // Of the older list.
      await this.go();
    };
    this.listing ??= list().finally(() => (this.listing = null));
    await this.listing;
  }

  /** Looks at all of them, once for all who ask meanwhile. */
  go(): Promise<void> {
    return (this.going ??= this.look().finally(() => (this.going = null)));
  }

  private async look() {
    const began = Date.now();
    const see = (path: string) => {
      if (!this.extra.size) return false; // Nobody waits for it any more.
      this.see(path);
      return true;
    };
    await inPieces(this.followed, see);
    for (const paths of [...this.extra.values()]) await inPieces(paths, see);
    this.at = Date.now();
    this.took = this.at - began;
  }

  private see(path: string) {
    const now = timesOf(join(this.folder, path));
    if (now.text !== this.times.get(path)) {
      this.times.set(path, now.text);
      this.seenAt.set(path, performance.now());
      this.version++;
    }
    return now;
  }

  /**
   * Whether a file with these times certainly had them when git began. By the clock when that is ours. Otherwise only
   * when they were seen before it, and on a disk with whole seconds so long before it that another change shows.
   */
  private isBefore(path: string, changedAt: number, began: { at: number; now: number }): boolean {
    if (changedAt === 0) return true; // It is not there.
    const isCoarse = changedAt % 1000 === 0;
    if (this.isOurClock && !isCoarse) return changedAt < began.at;
    return this.seenAt.get(path)! < began.now - (isCoarse ? COARSE : 0);
  }

  async differs(paths: string[]): Promise<boolean> {
    let isOther = false;
    await inPieces(paths, (path) => !(isOther = timesOf(join(this.folder, path)).text !== this.times.get(path)));
    return isOther;
  }

  /**
   * Takes these as they are now, for one who knows them. The others hear of it, as the version is another one.
   * With whether nothing else changed since `version`, and whether one of these changed after `began`.
   */
  async take(who: Glance, paths: string[], kept: string[], version: number, began: { at: number; now: number }) {
    if (this.extra.has(who)) this.extra.set(who, withFolders(kept).filter((path) => !this.followed.has(path)));
    let own = 0;
    let isLater = false;
    await inPieces(withFolders(paths), (path) => {
      const was = this.version;
      if (!this.isBefore(path, this.see(path).changedAt, began)) isLater = true;
      own += this.version - was;
    });
    return { isLater, isOnlyThis: this.version === version + own };
  }
}

/** With the folder itself and every folder on the way. */
function withFolders(paths: string[]): string[] {
  const all = new Set(['']);
  for (const path of paths) {
    all.add(path);
    for (let at = path.lastIndexOf('/'); at > 0 && !all.has(path.slice(0, at)); at = path.lastIndexOf('/', at - 1)) all.add(path.slice(0, at));
  }
  return [...all];
}

/** Until `work` says false. Others get a turn in between. */
async function inPieces(paths: Iterable<string>, work: (path: string) => boolean | void) {
  let until = performance.now() + PIECE;
  for (const path of paths) {
    if (work(path) === false) return;
    if (performance.now() < until) continue;
    await breathe();
    until = performance.now() + PIECE;
  }
}

function timesOf(path: string): { text: string; changedAt: number } {
  try {
    const about = lstatSync(path, { throwIfNoEntry: false });
    return about ? { text: `${disk.idOf(about)} ${about.size} ${about.mtimeMs} ${about.ctimeMs}`, changedAt: about.ctimeMs } : { text: '', changedAt: 0 };
  } catch {
    return { text: 'closed', changedAt: 0 };
  }
}

/** Of the disk that this is on. */
function kindOf(folder: string): number {
  try {
    return statfsSync(folder).type;
  } catch {
    return -1;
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
