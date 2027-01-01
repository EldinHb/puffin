import { ProblemError } from '../../protocol/index.ts';
import { logFault } from '../log.ts';
import { connectLocal, LocalPage } from './local-page.ts';
import { NoWay, type Way } from './way.ts';

// The servers on localhost that the user opened on a device: which ones, the address of each, and when it ends. What one
// passes on is in local-page.ts. Tailscale never leads to a server itself, only to that: others in the same network can
// reach an address of Tailscale.

export const MOST_LOCAL = 8;

export interface AroundLocalPages {
  way: Way;
  /** That of Puffin itself, which is never opened. */
  doorPort(): number | null;
  cookieId(): string;
  hasDevice(deviceId: string): boolean;
  /**
   * Which number an address had, with the port of the server behind it. The one used last is at the end. None is ever taken out, and none goes to
   * another port: a browser keeps what a page saved, and a script that stays, by the address.
   */
  numbers: { get(): [port: number, at: number][]; set(numbers: [port: number, at: number][]): void };
  /** What `shown` gives is another. */
  changed(): void;
  now?(): number;
}

export class LocalPages {
  private readonly pages = new Map<number, LocalPage>();
  /** Closed, and their ports still taken, for as long as something can lead there. */
  private readonly closing = new Map<LocalPage, { isRemoving: boolean }>();
  private readonly opening = new Map<number, Promise<LocalPage>>();
  /** Counts what the user closed, so that an `open` that was on its way does not bring it back: by port, and all at once. */
  private closes = 0;
  private readonly closedAt = new Map<number, number>();
  private allClosedAt = 0;
  /** One number is chosen and written down at a time: two that read the same list would write over each other. */
  private numbering: Promise<unknown> = Promise.resolve();

  constructor(private readonly around: AroundLocalPages) {}

  /** The ports that devices can reach now, from low to high. */
  shown(): number[] {
    return [...this.pages.values()].filter((page) => page.origin !== null).map((page) => page.port).sort((a, b) => a - b);
  }

  get isHolding() {
    return this.pages.size + this.closing.size > 0;
  }

  /** Gives the address that signs this device in. `path` is where it goes there. */
  async open(deviceId: string, port: number, path: string): Promise<string> {
    const ours = [this.around.doorPort(), ...[...this.pages.values(), ...this.closing.keys()].map((page) => page.proxy)];
    if (ours.includes(port)) throw new ProblemError('invalid', `Port ${port} is one of Puffin itself.`, 'Open the port of your own server.');
    const asked = this.closes;
    // "//host" and "/\host" lead elsewhere.
    if (!path.startsWith('/') || new URL(path, 'http://puffin.invalid').host !== 'puffin.invalid') throw new ProblemError('invalid', 'This is no path. It begins with one “/”.');
    await connectLocal(port).then(
      (socket) => socket.destroy(),
      () => {
        throw new ProblemError('not-found', `Nothing on this Mac listens on port ${port}.`, 'Start the server, then try again.');
      },
    );
    if (this.allClosedAt > asked || (this.closedAt.get(port) ?? 0) > asked) throw gone();
    const page = await this.pageFor(port);
    if (page.isShut) throw gone();
    if (!this.around.hasDevice(deviceId)) throw new ProblemError('not-paired', 'This device was removed from Puffin.');
    return page.addressFor(deviceId, path);
  }

  /** Nothing when it is not open. One that is being opened now is not, either. */
  async close(port: number): Promise<void> {
    this.closedAt.set(port, ++this.closes);
    this.opening.delete(port); // Who asks from now on does not get what is on its way.
    const page = this.pages.get(port);
    if (page) await this.drop(page);
  }

  async closeAll(): Promise<void> {
    this.allClosedAt = ++this.closes;
    this.opening.clear();
    await Promise.all([...this.pages.values()].map((page) => this.drop(page)));
  }

  removed(deviceId: string) {
    for (const page of this.pages.values()) page.removed(deviceId);
  }

  /** Now and then: ends what nobody uses, and gives up the ports to which nothing leads any more. */
  sweep() {
    for (const page of this.pages.values()) if (page.origin !== null && page.isUnused) void this.drop(page);
    this.letGo();
  }

  /** When the engine stops: every port is given up. */
  release() {
    this.allClosedAt = ++this.closes;
    for (const page of [...this.pages.values(), ...this.closing.keys()]) page.close();
    this.pages.clear();
    this.closing.clear();
  }

  /** Two that ask for the same port at once get the same one. */
  private pageFor(port: number): Promise<LocalPage> {
    const going = this.opening.get(port);
    if (going) return going;
    const made: Promise<LocalPage> = this.ensure(port).finally(() => {
      if (this.opening.get(port) === made) this.opening.delete(port);
    });
    this.opening.set(port, made);
    return made;
  }

  /** Makes it, or looks whether its address still leads to it. */
  private async ensure(port: number): Promise<LocalPage> {
    let page = this.pages.get(port);
    // Before anything waits, so that neither a sweep nor a request ends it while it is being opened.
    page?.renew();
    if (!page) {
      if (this.pages.size >= MOST_LOCAL) throw new ProblemError('busy', `${MOST_LOCAL} ports of this Mac are open already, and that is the most.`, 'Close one in Settings, Remote.');
      page = new LocalPage(port, {
        cookieId: () => this.around.cookieId(),
        unused: () => void this.drop(page!),
        now: () => this.around.now?.() ?? Date.now(),
      });
      this.pages.set(port, page);
    }
    try {
      const proxy = page.proxy ?? (await page.listen());
      if (page.isShut) throw gone();
      const address = await this.lead(page, proxy);
      page.origin = new URL(address).origin;
      this.around.changed();
      return page;
    } catch (error) {
      // One that worked stays: Tailscale can be back in a moment.
      if (page.origin === null) await this.drop(page);
      if (!(error instanceof NoWay)) throw error;
      const { code, message, fix, link } = error.problem;
      throw new ProblemError(code === 'port-in-use' ? 'busy' : 'remote-off', `${message}.`, [fix, link].filter(Boolean).join(' ') || null);
    }
  }

  /** Leads an address to the proxy of this page, with a number that this server had, or that no other had. */
  private lead(page: LocalPage, proxy: number): Promise<string> {
    const done = this.numbering.then(async () => {
      if (page.isShut) throw gone();
      const numbers = this.around.numbers.get();
      const own = numbers.filter(([port]) => port === page.port).map(([, at]) => at);
      const others = numbers.filter(([port]) => port !== page.port).map(([, at]) => at);
      const { address, at } = await this.around.way.add(proxy, own.at(-1) ?? null, others);
      if (page.isShut) throw gone();
      this.around.numbers.set([...numbers.filter(([port, one]) => port !== page.port || one !== at), [page.port, at]]);
      return address;
    });
    this.numbering = done.catch(() => {});
    return done;
  }

  private async drop(page: LocalPage): Promise<void> {
    if (this.pages.get(page.port) === page) this.pages.delete(page.port);
    if (this.closing.has(page)) return;
    const state = { isRemoving: true };
    this.closing.set(page, state);
    page.shut();
    this.around.changed();
    const { proxy } = page;
    // When that does not work now, the way tries again, and the port stays taken until then.
    if (proxy !== null) await this.around.way.remove(proxy).catch((error: unknown) => logFault('taking away an address of localhost', error));
    state.isRemoving = false;
    this.letGo();
  }

  private letGo() {
    for (const [page, { isRemoving }] of this.closing) {
      if (isRemoving || (page.proxy !== null && this.around.way.leadsTo(page.proxy))) continue;
      page.close();
      this.closing.delete(page);
    }
  }
}

const gone = () => new ProblemError('remote-off', 'It was closed meanwhile.', 'Open it again.');
