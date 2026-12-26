import { resolve } from 'node:path';
import { git } from './git.ts';
import { realPath } from './paths.ts';

/** Lets what changes the same repository of the user go one after another: Accept, an agent that may work there, and the user's own Git view. */
export class Queue {
  private readonly last = new Map<string, Promise<void>>();
  /** After each one, also when it failed: files can be different now. */
  onDone = () => {};

  /** `folders` can be anywhere in their repositories. It waits for all of them at once, so two can never wait for each other. */
  async run<T>(folders: string[], work: () => Promise<T>): Promise<T> {
    const names = [...new Set(await Promise.all(folders.map(nameOf)))];
    const next = Promise.all(names.map((name) => this.last.get(name) ?? Promise.resolve())).then(work);
    const ended = next.then(() => {}, () => {});
    for (const name of names) this.last.set(name, ended);
    void ended.then(() => {
      this.onDone();
      for (const name of names) if (this.last.get(name) === ended) this.last.delete(name);
    });
    return next;
  }
}

/** Worktrees of one repository share their branches, so they count as one. */
const nameOf = (folder: string): Promise<string> =>
  git(folder, ['rev-parse', '--git-common-dir']).then((path) => realPath(resolve(folder, path)), () => realPath(folder));
