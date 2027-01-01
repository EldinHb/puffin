import { spawn } from 'node:child_process';
import { connect } from 'node:tls';
import { z } from 'zod';
import { ports, processes, tailscale } from '../../platform/index.ts';
import { findProgram } from '../agents/program.ts';
import { logFault } from '../log.ts';
import { shellEnv } from '../shell-env.ts';
import { besideOthers, dnsOff, failed, httpsOff, noNameNow, notAllowed, notApproved, notInstalled, notRunning, numbersUsedUp, ofOtherAccount, openToAll, portInUse, signedOut, underOtherName } from './problems.ts';
import type { NoWay, Way } from './way.ts';

// `tailscale serve` brings what the user's own devices ask of an address on their network to a port of this computer, with
// a certificate. The list of what it serves belongs to the user. `serve` writes over what is on a port and says nothing
// of it, so Puffin reads that list each time before it changes something, takes a port on which nothing is, and later
// takes away only what is exactly as Puffin made it. One change at a time.

/** For the address of Puffin itself, in this order. The first one needs no number in the address. */
const PORTS = [443, 8443, 10_000, ...Array.from({ length: 20 }, (_, index) => 8444 + index)];
/**
 * For the addresses beside it. None is one of the above, so they can never take the place where the address of Puffin was: devices know that one. There
 * are many, because each stays with the server that had it: a browser keeps what a page saved by its address.
 */
export const SIDE_PORTS = Array.from({ length: 1000 }, (_, index) => 8500 + index);
/** In milliseconds. */
const LONGEST = { look: 15_000, change: 30_000 };
const MOST_SAID = 8 * 1024 * 1024;

/**
 * One that Puffin made, or was about to make: written down before, so that it is found after a crash. Tailscale has a list for each account that is
 * signed in on this computer, and in that by name. So an entry is only the one of Puffin at this name, in the list of this account.
 */
export const Entry = z.object({
  port: z.number(),
  target: z.string(),
  /** What this computer was called then. Without it, as now. */
  host: z.string().nullish(),
  /** Which computer it was for Tailscale, which is another one for each account. Without it, nobody knows. */
  node: z.string().nullish(),
  /** One beside the address of Puffin itself, which `add` made. */
  side: z.boolean().optional(),
});
export type Entry = z.infer<typeof Entry>;

/** Keeps the entries over a restart. */
export interface Memory {
  get(): Entry[];
  set(entries: Entry[]): void;
}

const Status = z.object({
  BackendState: z.string(),
  Self: z.object({ ID: z.string().default(''), DNSName: z.string().default('') }).nullish(),
  CertDomains: z.array(z.string()).nullish(),
  CurrentTailnet: z.object({ MagicDNSEnabled: z.boolean().optional() }).nullish(),
});

const Handler = z.looseObject({ Proxy: z.string().optional() });
const Part = z.object({
  TCP: z.record(z.string(), z.looseObject({ HTTPS: z.boolean().optional() })).nullish(),
  Web: z.record(z.string(), z.object({ Handlers: z.record(z.string(), Handler).nullish() })).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
/** What it serves. `Foreground` has what runs only as long as a terminal of the user is open. */
const Serving = Part.extend({ Foreground: z.record(z.string(), Part).nullish() });
type Serving = z.infer<typeof Serving>;

interface Program {
  path: string;
  env: NodeJS.ProcessEnv;
}

/** Those that can be the one of the user: beside the app there can be a second one that does not reach it. */
async function installed(): Promise<Program[]> {
  const env = { ...(await shellEnv()), ...tailscale.env };
  const found = [findProgram('tailscale', env.PATH), ...tailscale.places().map((place) => findProgram('Tailscale', place.slice(0, place.lastIndexOf('/'))))];
  return [...new Set(found.filter((path) => path !== undefined))].map((path) => ({ path, env }));
}

/**
 * Tailscale only gets the certificate when somebody comes, the first time and after it ran out. That can take longer than a browser waits, which then
 * says that the page is not there. So Puffin comes first. It only opens the connection and asks for nothing.
 */
export async function firstVisit(address: string, longest = 90_000) {
  const { hostname, port } = new URL(address);
  const end = Date.now() + longest;
  while (Date.now() < end) {
    const isThere = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: hostname, port: Number(port) || 443, servername: hostname, timeout: end - Date.now() });
      const done = (is: boolean) => {
        socket.destroy();
        resolve(is);
      };
      socket.once('secureConnect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false)).once('close', () => resolve(false));
    });
    if (isThere) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** Which list of Tailscale it is now, and under which name things are put in it. */
interface Here {
  program: Program;
  host: string;
  node: string | null;
}

export class TailscaleWay implements Way {
  /** What `add` made for this engine, by where it leads. What else it ever made is from before, and goes. */
  private readonly live = new Set<string>();
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly memory: Memory,
    private readonly programs: () => Promise<Program[]> = installed,
    readonly visit?: (address: string) => Promise<void>,
  ) {}

  isLeft = () => this.memory.get().length > 0;

  leadsTo = (port: number) => this.memory.get().some((one) => one.side && one.target === targetOf(port));

  open = (port: number) => this.inTurn(() => this.openNow(port));

  add(port: number, like: number | null, keep: number[]) {
    this.live.add(targetOf(port));
    return this.inTurn(() => this.addNow(targetOf(port), like, keep));
  }

  remove(port: number) {
    this.live.delete(targetOf(port));
    return this.inTurn(() => this.takeAwayNow((one) => !!one.side && one.target === targetOf(port)));
  }

  close() {
    this.live.clear();
    return this.inTurn(() => this.takeAwayNow(() => true));
  }

  /** `tailscale serve` writes the whole list, and so does what is kept of it: two changes at once would lose one. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.turn.then(work);
    this.turn = done.catch(() => {});
    return done;
  }

  private async openNow(port: number): Promise<string> {
    const here = await this.ready();
    const { program, host, node } = here;
    const target = targetOf(port);
    const before = await serving(program);
    const made = this.memory.get();
    const mine = made.filter((one) => isInList(one, here) && !one.side);
    // The one that the devices know stays, as long as nobody else took it.
    const at = [...mine.map((one) => one.port), ...PORTS].find((one) => isFree(before, one, mine, host));
    if (at === undefined) throw portInUse();
    const name = `${host}:${at}`;
    if (before.AllowFunnel?.[name]) throw openToAll();
    const entry: Entry = { port: at, target, host, node };
    if (!isServed(before, name, target)) {
      this.memory.set([entry, ...made.filter((one) => !isSame(one, entry))]);
      const said = await run(program, ['serve', '--bg', `--https=${at}`, target], LONGEST.change);
      if (!isServed(await serving(program), name, target)) throw notServed(said);
    }
    const isLive = (one: Entry) => !!one.side && this.live.has(one.target);
    const others = made.filter((one) => !isLive(one) && !(isInList(one, here) && nameOf(one, host) === name));
    // When that does not work now, the next time does it.
    const { left } = await this.takeAway(here, others).catch((error: unknown) => (logFault('taking away an earlier address', error), { left: others }));
    this.memory.set([entry, ...left, ...made.filter(isLive)]);
    return addressOf(host, at);
  }

  private async addNow(target: string, like: number | null, keep: number[]): Promise<{ address: string; at: number }> {
    const here = await this.ready();
    const { program, host, node } = here;
    const before = await serving(program);
    const made = this.memory.get();
    const there = made.find((one) => one.side && one.target === target && isInList(one, here) && isServed(before, `${host}:${one.port}`, target));
    if (there) {
      if (before.AllowFunnel?.[`${host}:${there.port}`]) throw openToAll();
      return { address: addressOf(host, there.port), at: there.port };
    }
    // Only a port on which nothing is at all, and that no entry of before is still written down for.
    const isOpenTo = (port: number) => SIDE_PORTS.includes(port) && isFree(before, port, [], host) && !made.some((one) => one.port === port);
    const at = [...(like === null ? [] : [like]), ...SIDE_PORTS.filter((port) => !keep.includes(port))].find(isOpenTo);
    if (at === undefined) throw numbersUsedUp();
    this.memory.set([...made, { port: at, target, host, node, side: true }]);
    const said = await run(program, ['serve', '--bg', `--https=${at}`, target], LONGEST.change);
    if (!isServed(await serving(program), `${host}:${at}`, target)) throw notServed(said);
    return { address: addressOf(host, at), at };
  }

  private async takeAwayNow(isMeant: (one: Entry) => boolean): Promise<void> {
    if (!this.memory.get().some(isMeant)) return;
    const { program, status } = await this.answers();
    const host = hostIn(status);
    if (!host) throw noNameNow(); // Then nobody can say which entries are Puffin's.
    const made = this.memory.get();
    const { left, why } = await this.takeAway({ program, host, node: status.Self?.ID || null }, made.filter(isMeant));
    this.memory.set([...made.filter((one) => !isMeant(one)), ...left]);
    if (why) throw why;
  }

  /**
   * Only the part of an entry that Puffin made, so also not what the user put on another path beside it. `tailscale serve … off` only knows the name that this
   * computer has now, and takes what is there, whoever put it there. So what is under another name or in the list of another account is left, and stays known.
   * `why` says what of that can still lead here.
   */
  private async takeAway(here: Here, entries: Entry[]): Promise<{ left: Entry[]; why: NoWay | null }> {
    const { program, host } = here;
    const left: Entry[] = [];
    let why: NoWay | null = null;
    for (const entry of entries) {
      if (!isInList(entry, here)) {
        left.push(entry);
        why ??= ofOtherAccount();
        continue;
      }
      const name = nameOf(entry, host);
      const now = await serving(program);
      if (!isTo(topAt(now, name), entry.target)) continue;
      // When the last name on a port goes, Tailscale closes the port for all names.
      if (name !== `${host}:${entry.port}` || hasOthersOn(now, name, entries, host)) {
        left.push(entry);
        continue;
      }
      const said = await run(program, ['serve', `--https=${entry.port}`, '--set-path=/', 'off'], LONGEST.change);
      if (!isTo(topAt(await serving(program), name), entry.target)) continue;
      left.push(entry);
      why = notServed(said);
    }
    if (!why && left.length) {
      const now = await serving(program);
      const all = left.filter((one) => isServed(now, nameOf(one, host), one.target));
      const isNow = (one: Entry) => (one.host ?? host) === host;
      const stays = all.find(isNow) ?? all[0]; // Devices can come to that one now.
      if (stays) why = isNow(stays) ? besideOthers(nameOf(stays, host)) : underOtherName(nameOf(stays, host));
    }
    return { left, why };
  }

  /** The first program that gives an answer. */
  private async answers(): Promise<{ program: Program; status: z.infer<typeof Status> }> {
    const programs = await this.programs();
    if (!programs.length) throw notInstalled();
    for (const program of programs) {
      const { out } = await run(program, ['status', '--json', '--peers=false'], LONGEST.look);
      const status = Status.safeParse(json(out)).data;
      if (status) return { program, status };
    }
    throw notRunning();
  }

  private async ready(): Promise<Here> {
    const { program, status } = await this.answers();
    switch (status.BackendState) {
      case 'Running':
        break;
      case 'NeedsLogin':
        throw signedOut();
      case 'NeedsMachineAuth':
        throw notApproved();
      default:
        throw notRunning();
    }
    const host = hostIn(status);
    if (status.CurrentTailnet?.MagicDNSEnabled === false || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw dnsOff();
    if (!status.CertDomains?.length) throw httpsOff();
    return { program, host, node: status.Self?.ID || null };
  }
}

/** What the computer is called on the network, or empty. It ends with a dot there. */
const hostIn = (status: z.infer<typeof Status>) => status.Self?.DNSName.replace(/\.$/, '').toLowerCase() ?? '';

/** Whether it is in the list that Tailscale shows now. */
const isInList = ({ node }: Entry, here: Here) => (node ?? here.node) === here.node;
const targetOf = (port: number) => `http://${ports.local}:${port}`;
const addressOf = (host: string, port: number) => `https://${host}${port === 443 ? '' : `:${port}`}`;
const nameOf = ({ host, port }: Entry, hostNow: string) => `${host ?? hostNow}:${port}`;

const isTo = (handler: z.infer<typeof Handler> | undefined, target: string) => handler?.Proxy === target && Object.keys(handler).length === 1;
/** What the address itself leads to, and not for as long as a terminal is open. */
const topAt = (now: Serving, name: string) => now.Web?.[name]?.Handlers?.['/'];

/** The names that have something on this port. There can be several, when the computer had another name before. */
const namesOn = ({ Web }: z.infer<typeof Part>, port: number) => Object.keys(Web ?? {}).filter((name) => name.endsWith(`:${port}`));
/** With what the user put on other paths it is theirs too. Under the name of now that stays when Puffin's goes, but under another one it goes with the port. */
const isMade = (now: Serving, name: string, made: Entry[], host: string) =>
  made.some((one) => nameOf(one, host) === name && isTo(topAt(now, name), one.target)) && (name.startsWith(`${host}:`) || Object.keys(now.Web?.[name]?.Handlers ?? {}).length === 1);

/** Under another name on the same port is something that Puffin did not make. */
const hasOthersOn = (now: Serving, name: string, made: Entry[], host: string) =>
  namesOn(now, Number(name.slice(name.lastIndexOf(':') + 1))).some((one) => one !== name && !isMade(now, one, made, host));

/** Nothing is on it, or only what Puffin made. */
function isFree(now: Serving, port: number, made: Entry[], host: string): boolean {
  if (Object.values(now.Foreground ?? {}).some((part) => part.TCP?.[port] || namesOn(part, port).length)) return false;
  const names = namesOn(now, port);
  if (names.length) return names.every((name) => isMade(now, name, made, host));
  return !now.TCP?.[port] && ![now, ...Object.values(now.Foreground ?? {})].some(({ AllowFunnel }) => Object.entries(AllowFunnel ?? {}).some(([name, isOn]) => isOn && name.endsWith(`:${port}`)));
}

const isServed = (now: Serving, name: string, target: string) => isTo(topAt(now, name), target) && now.TCP?.[name.slice(name.lastIndexOf(':') + 1)]?.HTTPS === true;
const isSame = (one: Entry, other: Entry) => one.port === other.port && one.target === other.target && (one.host ?? null) === (other.host ?? null) && (one.node ?? null) === (other.node ?? null);

async function serving(program: Program): Promise<Serving> {
  const { out, err, code } = await run(program, ['serve', 'status', '--json'], LONGEST.look);
  // Without any it can say "null". What Puffin cannot read is no empty list.
  const now = code === 0 ? Serving.nullable().safeParse(json(out)) : undefined;
  if (!now?.success) throw failed(wordsOf(err));
  return now.data ?? {};
}

interface Said {
  out: string;
  err: string;
  /** Null when it was ended. */
  code: number | null;
}

/** Where the user has to say yes on a page, it gives the address and waits, for as long as that takes. */
const PAGE = /https:\/\/login\.tailscale\.com\/[\w\-./?=&%]+(?=\s)/;

function notServed({ out, err }: Said): NoWay {
  const page = PAGE.exec(`${out}\n${err}\n`)?.[0];
  return page ? notAllowed(page) : failed(wordsOf(err) ?? wordsOf(out));
}

/** The first line of what it said. */
const wordsOf = (text: string) => text.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 300) ?? null;

function run({ path, env }: Program, args: string[], longest: number): Promise<Said> {
  return new Promise((resolve) => {
    // A group of its own: the one on the path can be a script that starts the real one, and that has to end with it.
    const child = spawn(path, args, { cwd: '/', env, stdio: ['ignore', 'pipe', 'pipe'], ...processes.ownGroup });
    const said: Said = { out: '', err: '', code: null };
    const end = () => child.pid !== undefined && processes.end([child.pid], [], 'now');
    const timer = setTimeout(end, longest);
    const hear = (name: 'out' | 'err') => (text: string) => {
      said[name] += text;
      if (said[name].length > MOST_SAID || (args[0] === 'serve' && PAGE.test(said[name]))) end();
    };
    child.stdout.setEncoding('utf8').on('data', hear('out'));
    child.stderr.setEncoding('utf8').on('data', hear('err'));
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ ...said, code });
    };
    child.on('error', () => done(null));
    child.on('close', done);
  });
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
