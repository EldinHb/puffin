import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ports } from '../../platform/index.ts';
import type { RemoteProblem } from '../../protocol/index.ts';
import { dnsOff, failed, httpsOff, notAllowed, notApproved, notInstalled, notRunning, openToAll, portInUse, signedOut } from './problems.ts';

/** How the devices of the user come to the port on which the engine listens. */
export interface Way {
  /**
   * Leads there from now on, and gives the address for the devices, such as "https://mac.example.ts.net". Asked again and again while it is on: it
   * changes only what is not right yet. Throws a `NoWay` that says what is in the way.
   */
  open(port: number): Promise<string>;
  /** Ends once the address answers, or when it is of no use to wait longer. Not there when it answers at once. */
  visit?(address: string): Promise<void>;
  /**
   * Leads another address of this computer, beside that of `open`, to this port, and gives it. Asked again it changes only what is not right. `like`
   * is the number that an address had before for what is behind this one, and `keep` are those that others had: it takes `like` when it can, and
   * never one of `keep`. Throws a `NoWay`.
   */
  add(port: number, like: number | null, keep: number[]): Promise<{ address: string; at: number }>;
  /** Takes away what `add` made for this port. Throws a `NoWay` when that did not work; `open` and `close` try again. */
  remove(port: number): Promise<void>;
  /** Whether something of `add` can still lead to this port. */
  leadsTo(port: number): boolean;
  /** Takes away what `open` and `add` made, and nothing else. Throws a `NoWay` when that did not work. */
  close(): Promise<void>;
  /** Whether something of `open` or `add` can still be there, also from an engine before this one. */
  isLeft(): boolean;
}

export class NoWay extends Error {
  readonly problem: RemoteProblem;

  constructor(code: RemoteProblem['code'], message: string, fix: string | null = null, link: string | null = null) {
    super(message);
    this.problem = { code, message, fix, link };
  }
}

/**
 * For the fake agent and for tests: the address is that of the port itself, so only this computer reaches it. Nothing here knows of the real
 * Tailscale. A file `tailscale` in the data folder says what is wrong, for as long as it is there: one of the codes of `RemoteProblem`,
 * "other https://…" for a network that does not allow Serve yet, "starting" for an address that takes its time, or "elsewhere" for
 * an address that is another one from now on.
 */
export class PlayedWay implements Way {
  /** What "not-undone" is about: whether something was made here. */
  private hasMade = false;
  /** The ports that `add` leads to. */
  private readonly added = new Set<number>();

  constructor(private readonly folder: string) {}

  async open(port: number): Promise<string> {
    while (this.said() === 'starting') await new Promise((resolve) => setTimeout(resolve, 200).unref());
    const problem = this.problem();
    if (problem) throw problem;
    this.hasMade = true;
    return `http://${this.said() === 'elsewhere' ? 'localhost' : ports.local}:${port}`;
  }

  /** Each port is an address of its own already, so there is nothing to make. */
  add(port: number): Promise<{ address: string; at: number }> {
    const problem = this.problem();
    if (problem) return Promise.reject(problem);
    this.added.add(port);
    return Promise.resolve({ address: `http://${ports.local}:${port}`, at: port });
  }

  remove(port: number) {
    if (this.said() === 'not-undone' && this.added.has(port)) return Promise.reject(failed('This is a played problem'));
    this.added.delete(port);
    return Promise.resolve();
  }

  leadsTo = (port: number) => this.added.has(port);

  close = () => {
    if (this.said() === 'not-undone' && this.isLeft()) return Promise.reject(failed('This is a played problem'));
    this.hasMade = false;
    this.added.clear();
    return Promise.resolve();
  };

  isLeft = () => this.hasMade || this.added.size > 0;

  private problem(): NoWay | undefined {
    const [code, link] = this.said().split(' ');
    const played = { 'not-installed': notInstalled, 'not-running': notRunning, 'signed-out': signedOut, 'not-approved': notApproved, 'dns-off': dnsOff, 'https-off': httpsOff, 'port-in-use': portInUse, 'open-to-all': openToAll };
    if (code === 'other') return link ? notAllowed(link) : failed('Access denied: serve config denied');
    return played[code as keyof typeof played]?.();
  }

  private said(): string {
    try {
      return readFileSync(join(this.folder, 'tailscale'), 'utf8').trim();
    } catch {
      return '';
    }
  }
}
