import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { sandbox } from '../platform/index.ts';
import { ProcessTree, spawnRecorded } from './leftovers.ts';
import type { Store } from './store.ts';

// What the sandbox refused, as the system itself tells while it happens. Only for a run that can end in a question.

/** What was really tried and refused. */
export interface Refused {
  places: Set<string>;
  ports: Set<number>;
}

/** As many lines as are kept. Programs can try things without end. */
const MOST = 20_000;
const SOON = 5000;
const { reports } = sandbox;
export class Refusals {
  readonly mark = `puffin-${randomUUID()}`;
  private readonly lines = new Set<string>();
  private readonly tree: { now?: ProcessTree } = {};
  private readonly child: ReturnType<typeof spawnRecorded>;
  private rest = '';
  private readonly hears: Promise<boolean>;

  /** `folder` is one of Puffin itself, for its own tries. */
  constructor(store: Store, private readonly folder: string) {
    const child = spawnRecorded(...reports.reader(this.mark), {}, (pid) => (this.tree.now = new ProcessTree(store, pid)));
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
      const { place, port } = reports.about(line);
      if (place !== undefined) refused.places.add(place);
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
    const said = reports.read(line, this.mark);
    if (said !== null && this.lines.size < MOST) this.lines.add(said);
  }

  /** Tries something itself that is refused, and waits until that is in the log. */
  private async isHeard(): Promise<boolean> {
    const path = join(this.folder, `try-${randomUUID()}`);
    await writeFile(path, ''); // Of what is not there, nothing is refused.
    const until = Date.now() + SOON;
    while (Date.now() < until) {
      await reports.provoke(path, this.mark, SOON);
      for (let looks = 0; looks < 10; looks++) {
        if ([...this.lines].some((line) => reports.isOf(line, path))) return true;
        await sleep(50);
      }
    }
    return false;
  }
}
