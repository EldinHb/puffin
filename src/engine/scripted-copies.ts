import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, type ChangedFile, type Chat, type FileDiff, type Project, type ResultItem, type Turn, type Worktree } from '../protocol/index.ts';
import type { Copies, Finished } from './copies.ts';

/** What a chat changes, one more file after each turn. */
const WORK: ChangedFile[] = [
  { path: 'src/frost/warning.ts', added: 2, removed: 1, change: 'changed' },
  { path: 'src/frost/zones.ts', added: 2, removed: 0, change: 'added' },
  { path: 'src/frost/old-day.ts', added: 0, removed: 2, change: 'deleted' },
];

const DIFFS: Record<string, FileDiff> = {
  'src/frost/warning.ts': {
    before: 'export function frostWarning(garden: Garden, now: Date) {\n  const today = now.toISOString().slice(0, 10);\n  return garden.lows[today] < 2;\n}\n',
    after: 'import { dayIn } from "./zones";\n\nexport function frostWarning(garden: Garden, now: Date) {\n  const today = dayIn(garden.timeZone, now);\n  return garden.lows[today] < 2;\n}\n',
    omitted: null,
  },
  'src/frost/zones.ts': { before: null, after: 'export const dayIn = (timeZone: string, now: Date) =>\n  new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);\n', omitted: null },
  'src/frost/old-day.ts': { before: 'export const today = () =>\n  new Date().toISOString();\n', after: null, omitted: null },
};

interface Copy {
  /** What the user asked last. */
  text: string;
  files: ChangedFile[];
  /** How the files were after each turn, and after what the user did with the result. */
  history: { turn: number; files: ChangedFile[] }[];
  /** For undoing. */
  before: ChangedFile[];
  /** The first Accept was refused, for a chat that plays that. */
  wasRefused: boolean;
}

/**
 * Plays copies for the fake agent, in memory only: no file is touched and no command is run. A chat
 * gets one when the word "job" is in its first message; docs/development.md lists the other words.
 */
export class ScriptedCopies implements Copies {
  private readonly copies = new Map<string, Copy>();

  constructor(private readonly pace = 15) {}

  /** The fake agent tells what it was asked. */
  heard(folder: string, text: string) {
    this.copy(folder).text = text.toLowerCase();
  }

  create(project: Project, chat: Chat): Promise<Worktree | null> {
    if (!chat.title.toLowerCase().includes('job')) return Promise.resolve(null);
    return Promise.resolve({ folder: `${project.folder}-copies/${chat.id}`, branch: `puffin/${chat.id.slice(0, 8)}`, target: 'main', uncommitted: 2, isReady: false });
  }

  async run(_: Worktree, command: string, signal: AbortSignal) {
    await sleep(this.pace * 60, undefined, { signal });
    const hasWorked = !command.includes('fail');
    return { hasWorked, output: hasWorked ? '43 passed in 1.8 s' : '✗ uses the day of the garden\n42 passed, 1 failed' };
  }

  finish(chat: Chat, turn: Turn): Promise<Finished | null> {
    const copy = this.copy(chat.worktree!.folder);
    const isNew = !copy.text.includes('why');
    if (isNew) this.set(copy, turn.number, [...copy.files, WORK[copy.files.length] ?? { path: `notes/${turn.number}.md`, added: 1, removed: 0, change: 'added' }]);
    else this.set(copy, turn.number, copy.files);
    return Promise.resolve(copy.files.length ? { files: copy.files, gaps: copy.text.includes('submodule') ? ['submodules'] : [], isNew } : null);
  }

  diff(_: Chat, __: ResultItem, path: string): Promise<FileDiff> {
    return Promise.resolve(DIFFS[path] ?? { before: null, after: 'A note.\n', omitted: null });
  }

  accept(_: Project, chat: Chat) {
    const copy = this.copy(chat.worktree!.folder);
    const title = chat.title.toLowerCase();
    if (!copy.wasRefused && title.includes('clash')) {
      return Promise.reject(new ProblemError('conflict', 'Newer commits on main change the same lines: src/frost/warning.ts.', 'Let the agent solve it, then accept the new result.'));
    }
    if (!copy.wasRefused && title.includes('editing')) {
      copy.wasRefused = true;
      return Promise.reject(new ProblemError('cannot-accept', 'You are changing src/frost/warning.ts yourself. Nothing was changed.', 'Commit or undo your change in that file, then accept again.'));
    }
    this.set(copy, copy.history.at(-1)?.turn ?? 1, []);
    return Promise.resolve({ commit: 'c0ffee1c0ffee1c0ffee1c0ffee1c0ffee1c0ffe', branch: 'main' });
  }

  update(_: Project, chat: Chat) {
    this.copy(chat.worktree!.folder).wasRefused = true;
    return Promise.resolve(['src/frost/warning.ts']);
  }

  throwAway(chat: Chat) {
    const copy = this.copy(chat.worktree!.folder);
    copy.before = copy.files;
    this.set(copy, copy.history.at(-1)?.turn ?? 1, []);
    return Promise.resolve();
  }

  bringBack(chat: Chat, result: ResultItem) {
    const copy = this.copy(chat.worktree!.folder);
    this.set(copy, copy.history.at(-1)?.turn ?? 1, result.files);
    return Promise.resolve();
  }

  rewind(chat: Chat, turn: Turn) {
    const copy = this.copy(chat.worktree!.folder);
    copy.before = copy.files;
    copy.files = copy.history.findLast((one) => one.turn < turn.number)?.files ?? [];
    return Promise.resolve();
  }

  undoRewind(chat: Chat) {
    const copy = this.copy(chat.worktree!.folder);
    copy.files = copy.before;
    return Promise.resolve();
  }

  private set(copy: Copy, turn: number, files: ChangedFile[]) {
    copy.files = files;
    copy.history.push({ turn, files });
  }

  private copy(folder: string): Copy {
    let copy = this.copies.get(folder);
    if (!copy) this.copies.set(folder, (copy = { text: '', files: [], history: [], before: [], wasRefused: false }));
    return copy;
  }
}
