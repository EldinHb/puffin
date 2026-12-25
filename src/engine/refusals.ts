import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProcessTree, spawnRecorded } from './leftovers.ts';
import { portOf } from './ports.ts';
import type { Store } from './store.ts';

// What the sandbox of macOS refused, in its own words. A program can print anything, but this comes from
// the kernel: other programs cannot write lines with its number and place. macOS keeps these lines
// nowhere, so they have to be read while they come. That costs the system about a quarter of one core,
// so it is only for a run that can end in a question.

/** What was really tried and refused. */
export interface Refused {
  places: Set<string>;
  ports: Set<number>;
}

/** For a rule: what it refuses gets this mark in the log. */
export const marked = (mark: string) => `(with message ${JSON.stringify(mark)})`;

/** As many lines as are kept. Programs can try things without end. */
const MOST = 20_000;
const SOON = 5000;
/**
 * The reader goes when its input ends, so also when the engine is killed. When all else fails it ends by
 * itself, some time after the longest command.
 */
const READER = '/usr/bin/log stream --timeout 40m --style ndjson --predicate "$1" & reader=$!; trap "kill $reader 2>/dev/null" EXIT; trap exit TERM INT HUP; cat >/dev/null';

export class Refusals {
  readonly mark = `puffin-${randomUUID()}`;
  private readonly lines = new Set<string>();
  private readonly tree: { now?: ProcessTree } = {};
  private readonly child: ReturnType<typeof spawnRecorded>;
  private rest = '';
  private readonly hears: Promise<boolean>;

  /** `folder` is one of Puffin itself, for its own tries. */
  constructor(store: Store, private readonly folder: string) {
    const child = spawnRecorded('/bin/sh', ['-c', READER, 'sh', `processID == 0 AND eventMessage CONTAINS "${this.mark}"`], {}, (pid) => (this.tree.now = new ProcessTree(store, pid)));
    this.child = child;
    child.on('error', () => {});
    child.stdin.on('error', () => {}); // It ended before.
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      const lines = (this.rest + text).split('\n');
      this.rest = lines.pop()!;
      for (const line of lines) this.take(line);
    });
    this.hears = this.isHeard().catch(() => false);
  }

  /** Until it listens, so that nothing is missed. */
  ready = async () => void (await this.hears);

  /** Null when the log does not tell all of it, so that nobody knows. */
  async all(): Promise<Refused | null> {
    if (!(await this.hears) || !(await this.isHeard().catch(() => false)) || this.lines.size >= MOST) return null;
    const refused: Refused = { places: new Set(), ports: new Set() };
    for (const line of this.lines) {
      const [, what, about] = /^(?:\d+ duplicate reports? for )?Sandbox: .*?\(\d+\) deny\(\d+\) (\S+) (.*)$/.exec(line) ?? [];
      if (what?.startsWith('file-read')) refused.places.add(about!);
      const port = what === 'network-outbound' && portOf(about!.replace(/^remote:.*:/, 'localhost:'));
      if (port) refused.ports.add(port);
    }
    return refused;
  }

  async end() {
    const { child } = this;
    const hasGone = child.exitCode !== null || child.signalCode !== null ? null : new Promise((resolve) => child.once('exit', resolve));
    child.stdin.end();
    await Promise.race([hasGone, sleep(SOON, undefined, { ref: false })]);
    await this.tree.now?.end();
  }

  private take(line: string) {
    try {
      const { processID, senderImagePath, eventMessage } = JSON.parse(line) as Record<string, unknown>;
      if (processID !== 0 || typeof senderImagePath !== 'string' || !senderImagePath.endsWith('/Sandbox') || typeof eventMessage !== 'string') return;
      const [said, mark, ...more] = eventMessage.split('\n');
      // A name can have a line end in it, and then this is only a part of it.
      if (mark === this.mark && !more.length && this.lines.size < MOST) this.lines.add(said!);
    } catch {
      // The first line says what it looks for.
    }
  }

  /** Tries something itself that is refused, and waits until that is in the log. */
  private async isHeard(): Promise<boolean> {
    const path = join(this.folder, `try-${randomUUID()}`);
    await writeFile(path, ''); // Of what is not there, nothing is refused.
    const until = Date.now() + SOON;
    while (Date.now() < until) {
      await new Promise((resolve) => execFile('/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)(deny file-read* (literal ${JSON.stringify(path)}) ${marked(this.mark)})`, '/bin/cat', path], { timeout: SOON }, resolve));
      for (let looks = 0; looks < 10; looks++) {
        if ([...this.lines].some((line) => line.endsWith(` ${path}`))) return true;
        await sleep(50);
      }
    }
    return false;
  }
}
