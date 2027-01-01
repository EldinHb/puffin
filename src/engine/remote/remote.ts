import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { disk } from '../../platform/index.ts';
import { PAIR_FRAGMENT, ProblemError, type Device, type Paired, type RemoteProblem, type RemoteState } from '../../protocol/index.ts';
import type { Files } from '../files.ts';
import { logFault } from '../log.ts';
import type { Afar, Carried, Line, Window } from '../server.ts';
import { newId, type Store } from '../store.ts';
import { Door, type DoorOptions } from './door.ts';
import { LocalPages } from './local.ts';
import { newToken, Pairing, tokenHash } from './pairing.ts';
import { notUndone } from './problems.ts';
import { Entry, type Memory } from './tailscale.ts';
import { NoWay, type Way } from './way.ts';

// Whether the user can come from other devices, and which ones. It holds the door open, leads the devices to it, and
// keeps looking, because the user can sign in, change or stop what leads there at any time.

const SETTING = 'remote';
const ENTRIES = 'remote-entries';
const NUMBERS = 'remote-local-ports';
/** A port of a server, and a number that its address had. */
const Numbers = z.array(z.tuple([z.number().int(), z.number().int()]));
/** How often it looks how it is now, in milliseconds. While something is wrong and the user can be watching, soon. And while a code counts: its link has the address in it. */
export const LOOK = { on: 60_000, pairing: 5000, problem: 5000, problemUnseen: 60_000 };
/** How long quitting waits for what leads here to be taken away, in milliseconds. */
const LONGEST_END = 8000;
const MOST_DEVICES = 50;

/** `cookieId` stays the same for good, and so does `proofKey`, which makes the proof of a page out of its cookie. The port is the one that the door had last, and `address` the one that devices were added at. */
const Kept = z.object({ isOn: z.boolean(), port: z.number().nullable(), address: z.string().nullable().default(null), cookieId: z.string().regex(/^[0-9a-f]{8}$/), proofKey: z.string().regex(/^[0-9a-f]{64}$/) });
type Kept = z.infer<typeof Kept>;

export interface RemoteOptions {
  store: Store;
  files: Files;
  build: string;
  /** Where the built web client is. */
  web: string;
  /** A file of a panel that a device has open, by the token in its address. */
  panelFile: DoorOptions['panelFile'];
  way: (memory: Memory) => Way;
  accept: (line: Line, afar: Afar) => Carried;
  /** Whether a window is open somewhere. */
  isWatched: () => boolean;
}

export class Remote {
  private readonly store: Store;
  private readonly way: Way;
  private readonly door: Door;
  private readonly local: LocalPages;
  private readonly pairing = new Pairing(() => this.tell());
  private kept: Kept;
  private computer = '';
  private state: RemoteState['state'] = 'off';
  private address: string | null = null;
  private problem: RemoteProblem | null = null;
  private readonly connected = new Set<string>();
  private told = '';
  private timer: NodeJS.Timeout | undefined;
  /** One look at a time. */
  private looking: Promise<void> | null = null;
  /** Something changed during the look that goes on. */
  private isStale = false;
  private isEnding = false;
  private isClosed = false;

  constructor(private readonly options: RemoteOptions) {
    const { store, files, build, web, panelFile, way, accept } = options;
    this.store = store;
    this.kept = this.read();
    this.way = way({
      get: () => Entry.array().safeParse(parsed(store.setting(ENTRIES))).data ?? [],
      set: (entries) => store.isOpen && store.setSetting(ENTRIES, JSON.stringify(entries)),
    });
    this.door = new Door({
      build,
      web,
      panelFile,
      files,
      accept,
      cookieId: () => this.kept.cookieId,
      deviceWith: (secret) => store.deviceWith(tokenHash(secret)),
      about: (deviceId) => ({ name: store.devices().find(({ id }) => id === deviceId)?.name ?? '', computer: this.computer }),
      remove: (deviceId) => this.remove(deviceId),
      pair: (request, before) => this.pair(request, before),
      isProof: (secret, proof) => isSame(this.proofOf(secret), proof),
      onConnections: (deviceId, count) => this.counted(deviceId, count),
    });
    this.local = new LocalPages({
      way: this.way,
      doorPort: () => this.door.port,
      cookieId: () => this.kept.cookieId,
      hasDevice: (deviceId) => store.devices().some(({ id }) => id === deviceId),
      numbers: {
        get: () => Numbers.safeParse(parsed(store.setting(NUMBERS))).data ?? [],
        set: (numbers) => store.isOpen && store.setSetting(NUMBERS, JSON.stringify(numbers)),
      },
      changed: () => this.tell(),
    });
    if (this.kept.isOn) this.state = 'starting';
    this.told = JSON.stringify(this.shown());
  }

  /** When the engine hears its windows. It goes on by itself, so nothing waits for Tailscale. */
  start() {
    void disk.computerName().then((name) => (this.computer = name));
    if (this.kept.isOn || this.way.isLeft()) this.look();
  }

  /** The engine has to stay: others may come, or something still leads them to this port. */
  get isNeeded(): boolean {
    return this.kept.isOn || this.door.port !== null || this.local.isHolding;
  }

  shown(): RemoteState {
    const devices = this.store.devices().map((one): Device => ({ ...one, isConnected: this.connected.has(one.id) }));
    return { isOn: this.kept.isOn, state: this.state, address: this.address, problem: this.problem, pairingEndsAt: this.pairing.endsAt, devices, localPorts: this.local.shown() };
  }

  /** Asked for what it is already, it looks again how it is, and this settles when it did. */
  set(isOn: boolean): Promise<void> | undefined {
    if (isOn === this.kept.isOn) {
      this.look();
      return this.looking ?? undefined;
    }
    this.keep({ isOn });
    this.become(isOn ? 'starting' : 'off');
    if (!isOn) {
      void this.local.closeAll();
      this.shut();
    }
    this.look();
  }

  /** The code counts for as long as this connection is there: only its window says that there is one. */
  startPairing(window: Window): { code: string; link: string; endsAt: number } {
    const { address } = this;
    if (address === null) throw new ProblemError('remote-off', 'Other devices cannot reach Puffin now, so there is nothing to pair with.', 'Turn it on, and solve what is in the way.');
    if (this.store.devices().length >= MOST_DEVICES) throw FULL;
    const { code, endsAt } = this.pairing.start(window);
    window.onClosed(() => this.pairing.cancel(window, code));
    this.look(); // Whether that address still leads here.
    return { code, link: `${address}/#${PAIR_FRAGMENT}${code}`, endsAt };
  }

  cancelPairing(window: Window, code?: string) {
    this.pairing.cancel(window, code);
  }

  /** A server on localhost, as a page in the browser of the device that asks. Gives the address that signs it in there. */
  async openLocal(window: Window, port: number, path: string): Promise<{ address: string }> {
    if (!window.afar) throw new ProblemError('invalid', 'This is for another device. Here, open localhost itself.');
    if (this.address === null) throw new ProblemError('remote-off', 'Other devices cannot reach Puffin now.', 'Look at Settings, Remote.');
    return { address: await this.local.open(window.afar.deviceId, port, path) };
  }

  closeLocal(port: number): Promise<void> {
    return this.local.close(port);
  }

  rename(deviceId: string, name: string) {
    const device = this.known(deviceId);
    this.checkName(name, deviceId);
    this.store.changeDevice({ ...device, name });
    this.tell();
  }

  remove(deviceId: string) {
    this.known(deviceId);
    this.pairing.end(); // It can know the code, and would come back with it.
    this.store.removeDevice(deviceId); // First, so that it cannot come back in between.
    this.door.removed(deviceId);
    this.local.removed(deviceId);
    this.connected.delete(deviceId);
    this.tell();
  }

  /** When Puffin quits, or makes room for another version: nobody is led to a port where another program could be next. What the user chose stays. */
  async end() {
    this.isEnding = true;
    this.shut();
    void this.local.closeAll();
    const away = (async () => {
      await this.looking;
      await this.way.close();
    })();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((done) => (timer = setTimeout(done, LONGEST_END)));
    await Promise.race([away.catch((error: unknown) => logFault('taking away the address for other devices', error)), late]);
    clearTimeout(timer);
    this.letGo();
  }

  /** Without `end` before it this is like a crash: the next engine puts it in order. */
  close() {
    this.isEnding = true;
    this.shut();
    this.letGo();
  }

  /** Nobody is let in any more. The port stays taken for as long as something leads to it, or another program could take it and hear what the devices send. */
  private shut() {
    clearTimeout(this.timer);
    this.pairing.end();
    this.door.shut();
  }

  private letGo() {
    this.isClosed = true;
    this.door.close();
    this.local.release();
  }

  /** `before` is the device that asks, when it is paired already: it gets another place in the list, and not a second one. */
  private pair({ code, name, kind, wantsToken = false }: Parameters<DoorOptions['pair']>[0], before: string | null): Paired & { secret: string } {
    this.pairing.check(code);
    // Only who has the code hears of other devices. It still counts then.
    this.checkName(name, before);
    if (before === null && this.store.devices().length >= MOST_DEVICES) throw FULL;
    const secret = newToken();
    const id = newId();
    this.pairing.use();
    if (before !== null) this.remove(before);
    try {
      this.store.addDevice({ id, name, kind, pairedAt: Date.now(), lastSeenAt: null }, tokenHash(secret), wantsToken ? 'token' : 'cookie');
    } finally {
      this.tell();
    }
    return { deviceId: id, name, token: wantsToken ? secret : null, proof: wantsToken ? null : this.proofOf(secret), secret };
  }

  /** Nobody can make it out of the cookie alone. */
  private proofOf = (secret: string) => createHmac('sha256', Buffer.from(this.kept.proofKey, 'hex')).update(secret).digest('base64url');

  private checkName(name: string, own: string | null) {
    const isTaken = this.store.devices().some((one) => one.id !== own && one.name.toLowerCase() === name.toLowerCase());
    if (isTaken) throw new ProblemError('invalid', `Another device is called “${name}” already.`, 'Choose another name.');
  }

  private known(deviceId: string) {
    const device = this.store.devices().find(({ id }) => id === deviceId);
    if (!device) throw new ProblemError('not-found', 'This device is not paired any more.');
    return device;
  }

  /** It came with its first connection, or left with its last. */
  private counted(deviceId: string, count: number) {
    if (this.connected.has(deviceId) === count > 0 || !this.store.isOpen) return;
    if (count) this.connected.add(deviceId);
    else this.connected.delete(deviceId);
    const device = this.store.devices().find(({ id }) => id === deviceId);
    if (!device) return; // It was removed.
    this.store.changeDevice({ ...device, lastSeenAt: Date.now() });
    this.tell();
  }

  // ---- The way here ----

  private look() {
    clearTimeout(this.timer);
    if (this.looking) return void (this.isStale = true);
    this.isStale = false;
    this.looking = this.makeRight()
      .catch((error: unknown) => {
        logFault('leading other devices here', error);
        this.fail(new NoWay('other', 'Something went wrong inside Puffin.', 'Puffin tries again by itself. The details are in engine.log in the data folder.').problem);
      })
      .finally(() => {
        this.looking = null;
        if (this.isEnding || !this.store.isOpen) return;
        this.local.sweep();
        if (this.isStale) return this.look();
        const next = this.state === 'on' ? (this.pairing.endsAt === null ? LOOK.on : LOOK.pairing) : this.problem ? (this.options.isWatched() ? LOOK.problem : LOOK.problemUnseen) : null;
        if (next !== null) this.timer = setTimeout(() => this.look(), next).unref();
      });
  }

  /** Makes it as the user chose it. What they chose can change during each step. */
  private async makeRight() {
    try {
      if (!this.kept.isOn) {
        // After a crash too: what is left of before leads to this port.
        if (this.way.isLeft() && this.kept.port !== null) await this.door.listen(this.kept.port);
        if (this.isClosed) return this.door.close();
        await this.way.close();
        if (this.kept.isOn || this.isEnding) return;
        this.door.close();
        this.become('off');
        return;
      }
      const port = await this.door.listen(this.kept.port);
      if (this.isClosed) return this.door.close();
      if (!this.isWanted()) return;
      if (port !== this.kept.port) this.keep({ port });
      const address = await this.way.open(port);
      if (!this.isWanted() || this.isStale) return; // It was turned off, and maybe on again. Then the next look opens the door.
      if (address !== this.kept.address) this.moveTo(address);
      this.door.setAddress(address);
      if (this.way.visit && this.visited !== address) return this.visit(address);
      this.address = address;
      this.become('on');
    } catch (error) {
      if (!(error instanceof NoWay)) throw error;
      const { problem } = error;
      this.fail(this.kept.isOn || problem.code === 'not-undone' ? problem : notUndone(`In the way: ${problem.message}.`).problem);
    }
  }

  /** Nobody is told of an address that does not answer yet. Who knows it from before can come in meanwhile. */
  private visit(address: string) {
    this.become('starting');
    if (this.visiting === address) return;
    this.visiting = address;
    void this.way.visit!(address).catch((error: unknown) => logFault('the first visit to the address', error)).then(() => {
      if (this.visiting !== address) return; // It moved on.
      this.visiting = null;
      this.visited = address;
      if (this.isWanted() && this.store.isOpen) this.look();
    });
  }

  /**
   * Somebody else can be at the address of before now. The link of a code leads there, and a page that is still open goes on sending there what it signs
   * in with. So nothing that was given at that address counts at this one. Kept over a restart, and while there is no address at all.
   */
  private moveTo(address: string) {
    if (this.kept.address !== null) {
      this.pairing.end();
      for (const { id } of this.store.devices()) this.remove(id);
      void this.local.closeAll(); // Their addresses have the name of before.
    }
    this.keep({ address });
  }

  /** The address that answered since this engine began, and the one that it waits for. */
  private visited: string | null = null;
  private visiting: string | null = null;

  private isWanted = () => this.kept.isOn && !this.isEnding;

  private fail(problem: RemoteProblem) {
    if (this.isEnding) return;
    // Who is connected stays, and can still find the door: Tailscale can be back in a moment.
    this.address = null;
    this.problem = problem;
    this.state = this.kept.isOn ? 'problem' : 'off';
    if (this.kept.isOn) this.pairing.end();
    this.tell();
  }

  private become(state: 'off' | 'starting' | 'on') {
    if (this.isEnding) return;
    this.state = state;
    this.problem = null;
    if (state !== 'on') this.address = null;
    this.tell();
  }

  private tell() {
    if (this.isEnding || !this.store.isOpen) return;
    const remote = this.shown();
    const text = JSON.stringify(remote);
    if (text === this.told) return;
    this.told = text;
    this.store.announce({ type: 'remote', remote });
  }

  private keep(change: Partial<Kept>) {
    this.kept = { ...this.kept, ...change };
    if (this.store.isOpen) this.store.setSetting(SETTING, JSON.stringify(this.kept));
  }

  /** What cannot be read is off. */
  private read(): Kept {
    const proofKey = randomBytes(32).toString('hex');
    const stored = parsed(this.store.setting(SETTING));
    const kept = Kept.safeParse(typeof stored === 'object' ? { proofKey, ...stored } : stored).data;
    if (!kept) return { isOn: false, port: null, address: null, cookieId: randomBytes(4).toString('hex'), proofKey };
    // One from before there was a proof. Its pages have to pair again, once.
    if (kept.proofKey === proofKey) this.store.setSetting(SETTING, JSON.stringify(kept));
    return kept;
  }
}

const FULL = new ProblemError('invalid', `${MOST_DEVICES} devices are paired, and that is the most.`, 'Remove one that you do not use any more.');

function isSame(one: string, other: string) {
  const [a, b] = [Buffer.from(one), Buffer.from(other)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function parsed(text: string | null): unknown {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
}
