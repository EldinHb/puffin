import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Host } from '../../plugin-api/index.ts';
import type { Place } from '../../protocol/index.ts';
import { statusOf } from '../status.ts';
import { oneAtATime, watched } from '../watched.ts';
import type { Entry } from './contract.ts';

type Kind = NonNullable<Entry['change']>;

/** What git says about the files of one place. */
export interface Marks {
  /** Also of each folder with something in it that changed. */
  changes: Map<string, Kind>;
  ignored: Set<string>;
}

const NO_MARKS: Marks = { changes: new Map(), ignored: new Set() };

export interface Follower {
  /** These paths changed, or perhaps everything when there are none. */
  changed(paths: string[]): void;
  /** Git says something else about the files. */
  marked(): void;
  refuse(error: unknown): void;
}

/** One place that is on the screen. Whoever looks at it shares one watcher and one status. */
export class Shown {
  readonly followers = new Set<Follower>();
  folder = '';
  canWrite = false;
  marks = NO_MARKS;
  private stops: (() => void)[] = [];
  private hasEnded = false;
  private readonly failed = (error: unknown) => {
    for (const one of [...this.followers]) one.refuse(error);
  };
  private hasMarks!: () => void;
  /** After the first status, or a moment when that takes long. */
  readonly ready = new Promise<void>((go) => (this.hasMarks = go));

  constructor(private readonly host: Host, private readonly place: Place) {}

  async open() {
    const { folder, canWrite } = await this.host.folderOf(this.place);
    if (this.hasEnded) return;
    this.stopWatching();
    Object.assign(this, { folder, canWrite });
    this.stops.push(watched(folder, (paths) => this.saw(paths)));
    // Of a linked worktree, or of a project that is a part of its repository, git's folder is elsewhere.
    const places = await this.host.git(folder, ['rev-parse', '--absolute-git-dir', '--git-common-dir']).then((text) => text.trimEnd().split('\n').map((one) => resolve(folder, one)), () => []);
    if (this.hasEnded) return;
    for (const one of new Set(places)) if (relative(folder, one).startsWith('..')) this.stops.push(watched(one, () => this.look()));
    this.look();
    setTimeout(this.hasMarks, 300);
  }

  end() {
    this.hasEnded = true;
    this.stopWatching();
  }

  private stopWatching() {
    for (const stop of this.stops.splice(0)) stop();
  }

  private saw(paths: string[]) {
    if (!existsSync(this.folder)) {
      // A copy can be made again in another place, or be gone for good.
      this.open().then(() => this.tell([]), this.failed);
      return;
    }
    const files = paths.filter((path) => !/^\.git(\/|$)/.test(path));
    if (files.length || !paths.length) this.tell(files);
    this.look();
  }

  private tell(paths: string[]) {
    for (const one of this.followers) one.changed(paths);
  }

  private readonly look = oneAtATime(async () => {
    const began = Date.now();
    const marks = await this.marksNow();
    if (this.hasEnded) return;
    const isSame = JSON.stringify([...marks.changes, 0, ...marks.ignored]) === JSON.stringify([...this.marks.changes, 0, ...this.marks.ignored]);
    this.marks = marks;
    this.hasMarks();
    if (!isSame) for (const one of this.followers) one.marked();
    // In a very large repository, git gets no more than half of the time.
    await new Promise((resolve) => setTimeout(resolve, Date.now() - began));
  }, () => this.hasMarks()); // Git cannot read it now. The files are still there to see.

  private async marksNow(): Promise<Marks> {
    const { host, folder } = this;
    const about = await host.git(folder, ['rev-parse', '--show-prefix', '--show-toplevel']).catch(() => null);
    if (about === null) return NO_MARKS;
    const prefix = about.slice(0, about.indexOf('\n'));
    const { changed, ignored } = await statusOf(host, about.slice(prefix.length + 1).replace(/\n$/, ''), { ignored: true, within: prefix });
    const own = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length).replace(/\/$/, '') : '');
    const changes = new Map<string, Kind>();
    const mark = (path: string, kind: Kind) => {
      if (path) changes.set(path, (changes.get(path) ?? kind) === kind ? kind : 'changed');
    };
    const markAll = (whole: string, kind: Kind) => {
      for (let path = own(whole); path; path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') mark(path, kind);
    };
    for (const { path, from, index, file } of changed) {
      markAll(path, index === '?' || ((index === 'A' || index === 'R') && file !== 'D') ? 'added' : index === 'D' || file === 'D' ? 'deleted' : 'changed');
      if (from) markAll(from, 'deleted');
    }
    return { changes, ignored: new Set(ignored.map(own).filter(Boolean)) };
  }
}

export function isIgnored({ ignored }: Marks, path: string): boolean {
  for (let at = path; at; at = at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : '') if (ignored.has(at)) return true;
  return false;
}
