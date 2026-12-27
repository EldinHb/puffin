import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { ProblemError, tokenHost, visible, type GivenAccount, type Manifest, type PluginOrigin } from '../protocol/index.ts';
import { logFault } from './log.ts';
import type { SentKey } from './plugin-net.ts';
import { answerIn, clientOf, formForCode, formForRefresh, sitesOf, start, tokensIn, type Chosen, type Refusal, type Started, type Tokens } from './sign-in.ts';

// The accounts that the user signed in to for plugins. In the file the tokens are encrypted with a key of their own, and only
// the app can open that key, with the Keychain. This engine has it in memory and so can write new tokens while no window is
// open. Nobody but `toSend` gives a token away, and only to the code that makes the request.

type Problem = NonNullable<GivenAccount['problem']>;
const Kept = z.object({
  pluginId: z.string(),
  accountId: z.string(),
  binding: z.string(),
  since: z.number(),
  /** The key that only the app can open, and what is encrypted with it. Null when the service did not renew it: then nothing is left. */
  secret: z.object({ sealed: z.string(), iv: z.string(), data: z.string() }).nullable(),
});
type Kept = z.infer<typeof Kept>;
const Inside = z.object({
  access: z.string(),
  refresh: z.string().nullable(),
  endsAt: z.number().nullable(),
  more: z.array(z.string()),
  as: z.string().nullable(),
  /** From before the last renewals. A service can say one back as long as it works. */
  before: z.array(z.string()),
});
type Inside = z.infer<typeof Inside>;
/** What the app encrypts with the Keychain. It says itself what it is for. */
const Sealed = z.object({ binding: z.string(), key: z.string() });

export const TIMES = {
  /** Of a sign-in. */
  longest: 10 * 60_000,
  /** So long before its end a token is renewed. */
  early: 5 * 60_000,
  /** After a service that did not answer, and twice as long each time. */
  again: 5000,
  mostAgain: 10 * 60_000,
  /** A 401 leads to one renewal in this time. */
  refused: 60_000,
  opening: 5000,
};
const MOST_BEFORE = 6;

/** What an account is signed in for. With anything else it is another one. */
export const bindingOf = (pluginId: string, { kind, address }: PluginOrigin, chosen: Chosen) => {
  const { account: { id, scopes, hosts, parameters, loopback }, isPlain } = chosen;
  const { authorize, token } = sitesOf(chosen);
  return JSON.stringify([pluginId, kind, address, id, authorize, token, clientOf(chosen), loopback, isPlain, Object.entries(parameters).sort(), [...scopes].sort(), [...hosts].sort()]);
};

interface Which {
  pluginId: string;
  accountId: string;
}
/** Neither can have a space. */
const nameOf = ({ pluginId, accountId }: Which) => `${pluginId} ${accountId}`;

interface Open extends Inside {
  key: Buffer;
  /** What is in memory is on the disk too. */
  isKept: boolean;
}

interface Going extends Which, Started {
  id: string;
  chosen: Chosen;
  binding: string;
  key: Buffer;
  timer: NodeJS.Timeout;
  /** Its answer came, and the tokens are on their way. */
  hasAnswer: boolean;
}

/** Asks a token site. Only what it said and its number come back. */
export type AskToken = (address: string, form: Record<string, string>) => Promise<{ status: number; body: string }>;

export class PluginAccounts {
  private all: Kept[];
  /** Null when the app could not open it. */
  private readonly opened = new Map<string, Open | null>();
  private readonly onOpened = new Set<() => void>();
  private going: Going | null = null;
  private readonly problems = new Map<string, Problem>();
  private readonly renewing = new Map<string, Promise<void>>();
  /** After a service that did not answer: when to try again, and how long it was this time. */
  private readonly notBefore = new Map<string, { at: number; wait: number }>();
  private readonly refusedAt = new Map<string, number>();
  /** Something that the page of this plugin shows is different. */
  onChange: (pluginId: string) => void = () => {};

  constructor(
    private readonly path: string,
    private readonly ask: AskToken,
  ) {
    this.all = read(path);
  }

  stateOf(which: Which): Pick<GivenAccount, 'state' | 'problem' | 'as' | 'since' | 'more'> {
    const one = this.find(which);
    const name = nameOf(which);
    const open = this.opened.get(name);
    const problem = this.problems.get(name) ?? null;
    if (this.going && nameOf(this.going) === name) return { state: 'signing-in', problem: null, as: null, since: null, more: [] };
    if (!one) return { state: 'out', problem, as: null, since: null, more: [] };
    if (!one.secret) return { state: 'again', problem, as: null, since: one.since, more: [] };
    return { state: open === undefined ? 'locked' : open === null ? 'lost' : 'in', problem, as: open?.as ?? null, since: one.since, more: open?.more ?? [] };
  }

  // ---- Signing in ----

  /** One at a time, in all of Puffin. `toSeal` is for the app alone: it encrypts it with the Keychain. */
  begin(which: Which, chosen: Chosen, binding: string, port: number): { signInId: string; address: string; toSeal: string } {
    if (this.going) throw new ProblemError('busy', 'You are signing in somewhere else already.', 'Finish or cancel that first.');
    const started = start(chosen, port);
    const key = randomBytes(32);
    const id = randomUUID();
    const timer = setTimeout(() => this.over(id, { kind: 'late', code: null }), TIMES.longest);
    timer.unref();
    this.going = { ...which, ...started, id, chosen, binding, key, timer, hasAnswer: false };
    this.problems.delete(nameOf(which));
    this.onChange(which.pluginId);
    return { signInId: id, address: started.address, toSeal: JSON.stringify({ binding, key: key.toString('base64') } satisfies z.infer<typeof Sealed>) };
  }

  /** False when this is not the answer to this sign-in. Then it goes on: anybody can send something to the port. */
  answer(signInId: string, address: string, sealed: string): boolean {
    const { going } = this;
    if (going?.id !== signInId || going.hasAnswer) return false;
    const answer = answerIn(address, going, going.chosen.account);
    if (!answer) return false;
    going.hasAnswer = true; // It counts once.
    if ('kind' in answer) this.over(signInId, answer);
    else void this.exchange(going, answer.code, sealed);
    return true;
  }

  cancel(signInId?: string) {
    if (this.going && (signInId === undefined || this.going.id === signInId)) this.over(this.going.id, null);
  }

  private async exchange(going: Going, code: string, sealed: string) {
    const { chosen, nonce } = going;
    let tokens: Tokens | Refusal;
    try {
      tokens = tokensIn(await this.ask(sitesOf(chosen).token, formForCode(chosen, going, code)), chosen, nonce);
    } catch (error) {
      tokens = { kind: 'failed', code: null };
      if (!(error instanceof ProblemError)) logFault('signing in for a plugin', new Error('The token site could not be asked'));
    }
    if (this.going !== going) return; // Cancelled meanwhile, or the plugin is another one now. Then nothing is kept.
    if ('kind' in tokens) return this.over(going.id, tokens);
    const { pluginId, accountId, binding, key } = going;
    const open: Open = { ...tokens, before: [], key: Buffer.from(key), isKept: true };
    try {
      this.write([...this.all.filter((one) => nameOf(one) !== nameOf(going)), { pluginId, accountId, binding, since: Date.now(), secret: { sealed, ...locked(open, binding) } }]);
    } catch (error) {
      logFault('keeping a sign-in for a plugin', error);
      open.key.fill(0);
      return this.over(going.id, { kind: 'failed', code: null });
    }
    this.letGo(nameOf(going));
    this.opened.set(nameOf(going), open);
    this.over(going.id, null);
  }

  private over(signInId: string, problem: Problem | null) {
    const { going } = this;
    if (going?.id !== signInId) return;
    clearTimeout(going.timer);
    going.key.fill(0);
    this.going = null;
    if (problem) this.problems.set(nameOf(going), problem);
    this.onChange(going.pluginId);
  }

  // ---- Keeping ----

  /** Signs out here. What is on its way for it writes nothing any more. */
  remove(which: Which) {
    if (this.going && nameOf(this.going) === nameOf(which)) this.cancel();
    this.problems.delete(nameOf(which));
    this.keep((one) => nameOf(one) !== nameOf(which));
  }

  /** Deletes what this plugin has no use for any more: all when it is gone, or what would be for something else now. */
  settle(pluginId: string, bindings: string[]) {
    if (this.going?.pluginId === pluginId && !bindings.includes(this.going.binding)) this.cancel();
    if (!bindings.length) for (const name of [...this.problems.keys()]) if (name.startsWith(`${pluginId} `)) this.problems.delete(name);
    this.keep((one) => one.pluginId !== pluginId || bindings.includes(one.binding));
  }

  keepOnly(pluginIds: string[]) {
    this.keep(({ pluginId }) => pluginIds.includes(pluginId));
  }

  /** For the app. Also those that it could not open before. */
  closed = () => this.all.flatMap((one) => (one.secret && !this.opened.get(nameOf(one)) ? [{ pluginId: one.pluginId, accountId: one.accountId, sealed: one.secret.sealed }] : []));

  /** What the app made of them. */
  open(given: { pluginId: string; accountId: string; sealed: string; text: string | null }[]) {
    const changed = new Set<string>();
    for (const { sealed, text, ...which } of given) {
      const one = this.find(which);
      const name = nameOf(which);
      if (!one?.secret || one.secret.sealed !== sealed || this.opened.get(name)) continue;
      changed.add(one.pluginId);
      if (text === null) {
        this.opened.set(name, null);
        continue;
      }
      const open = unlocked(one, text);
      if (open) this.opened.set(name, open);
      else this.keep((other) => other !== one); // Somebody changed the file.
    }
    for (const go of [...this.onOpened]) go();
    for (const id of changed) this.onChange(id);
  }

  // ---- Using ----

  /** The token for a request to this address. It renews it first when it has to. */
  async toSend(pluginId: string, { name, accounts }: Manifest, id: string, address: string, chosen: Chosen | null, stopped: AbortSignal): Promise<SentKey> {
    const account = accounts.find((one) => one.id === id);
    if (!account) throw new ProblemError('no-access', `${name} did not ask for an account “${visible(id).slice(0, 40)}”.`, 'Its author can name it in “accounts” of plugin.json, and then you decide.');
    const host = URL.canParse(address) ? new URL(address).hostname : '';
    if (!account.hosts.includes(host)) throw new ProblemError('no-access', `Your account ${account.name} is not for ${visible(host).slice(0, 100) || 'this address'}.`, 'Its author can name that site in “hosts” of this account, and then you decide.');
    const which = { pluginId, accountId: id };
    if (this.stateOf(which).state === 'locked') await this.nextOpening(stopped);
    const { state } = this.stateOf(which);
    const page = `on the page of ${name}, under Plugins.`;
    if (!chosen || state === 'fill' || state === 'out') throw new ProblemError('no-account', `${name} needs you to sign in to ${account.name}.`, `Do that ${page}`);
    if (state === 'signing-in') throw new ProblemError('no-account', `You are signing in to ${account.name} just now.`, 'Try it again when that is done.');
    if (state === 'lost') throw new ProblemError('no-account', `The keychain of this Mac did not open, so Puffin cannot use your account ${account.name}.`, `Open Puffin again, or sign in again ${page}`);
    if (state === 'locked') throw new ProblemError('busy', `Puffin is still opening your account ${account.name}.`, 'Try again in a moment.');
    if (state === 'again') throw this.again(account.name, page);
    const open = this.opened.get(nameOf(which))!;
    const lasts = open.endsAt === null ? Infinity : open.endsAt - Date.now();
    if (!open.isKept || lasts < TIMES.early) await this.renew(which, chosen, account.name, page, lasts > 0 && open.isKept);
    const now = this.opened.get(nameOf(which));
    if (!now) throw this.again(account.name, page);
    return { host, header: 'authorization', prefix: 'Bearer ', value: now.access, isWhole: true };
  }

  /** The service did not take this token. True when there is a newer one to try once more with. */
  async refused(which: Which, token: string, { name, accounts }: Manifest, chosen: Chosen | null): Promise<boolean> {
    const key = nameOf(which);
    const open = this.opened.get(key);
    if (!open || !chosen) return false;
    if (open.access !== token) return true;
    if (Date.now() - (this.refusedAt.get(key) ?? -Infinity) < TIMES.refused && !this.renewing.has(key)) return false;
    this.refusedAt.set(key, Date.now());
    await this.renew(which, chosen, accounts.find(({ id }) => id === which.accountId)!.name, `on the page of ${name}, under Plugins.`, false).catch(() => {});
    return this.opened.get(key)?.access !== undefined && this.opened.get(key)!.access !== token;
  }

  /** Those of one plugin, to take them out of what it gets. */
  of = (pluginId: string) => this.all.flatMap((one) => {
    const open = one.pluginId === pluginId ? this.opened.get(nameOf(one)) : null;
    return open ? [open.access, ...(open.refresh ? [open.refresh] : []), ...open.before] : [];
  });

  private again = (account: string, page: string) => new ProblemError('no-account', `Sign in to ${account} again: it did not renew your sign-in.`, `Do that ${page}`);

  /** One at a time for each account. With `canWait` the token that there is still works, so a service that is away is no problem yet. */
  private async renew(which: Which, chosen: Chosen, account: string, page: string, canWait: boolean) {
    const name = nameOf(which);
    if (!this.renewing.has(name)) {
      const work = this.renewOnce(which, chosen, account, page).finally(() => this.renewing.delete(name));
      this.renewing.set(name, work);
    }
    try {
      await this.renewing.get(name);
    } catch (error) {
      if (!canWait || !this.opened.get(name)) throw error;
    }
  }

  private async renewOnce(which: Which, chosen: Chosen, account: string, page: string) {
    const name = nameOf(which);
    const open = this.opened.get(name)!;
    const { binding } = this.find(which)!;
    // It got new ones that the disk did not take. The service may have withdrawn the old ones.
    if (!open.isKept) return this.keepNew(which, open);
    const isOver = () => this.opened.get(name) !== open || this.find(which)?.binding !== binding;
    if (open.refresh === null) {
      this.forget(which);
      throw this.again(account, page);
    }
    const later = this.notBefore.get(name);
    const away = () => new ProblemError('command-failed', `${tokenHost(chosen.account)} did not renew your sign-in just now.`, 'Look whether you are online. Puffin tries it again by itself.');
    if (later && Date.now() < later.at) throw away();
    let tokens: Tokens | Refusal;
    try {
      tokens = tokensIn(await this.ask(sitesOf(chosen).token, formForRefresh(chosen, open.refresh)), chosen, null);
    } catch {
      tokens = { kind: 'failed', code: null };
    }
    if (isOver()) throw this.again(account, page); // Signed out meanwhile. Nothing is written.
    if ('kind' in tokens) {
      if (tokens.kind === 'failed') {
        const wait = Math.min(TIMES.mostAgain, later ? later.wait * 2 : TIMES.again);
        this.notBefore.set(name, { at: Date.now() + wait, wait });
        throw away();
      }
      this.problems.set(name, tokens);
      this.forget(which);
      throw this.again(account, page);
    }
    this.notBefore.delete(name);
    const before = [open.access, ...(tokens.refresh && open.refresh !== tokens.refresh ? [open.refresh] : []), ...open.before].slice(0, MOST_BEFORE);
    Object.assign(open, { access: tokens.access, refresh: tokens.refresh ?? open.refresh, endsAt: tokens.endsAt, more: tokens.more, before, isKept: false });
    this.keepNew(which, open);
    this.onChange(which.pluginId);
  }

  /** Before anybody uses it. When the disk does not take it, no request goes, and the next one tries this first. */
  private keepNew(which: Which, open: Open) {
    const one = this.find(which)!;
    try {
      this.write(this.all.map((other) => (other === one ? { ...one, secret: { sealed: one.secret!.sealed, ...locked(open, one.binding) } } : other)));
    } catch (error) {
      logFault('keeping a new sign-in of a plugin', error);
      throw new ProblemError('command-failed', 'Puffin could not save your renewed sign-in, so it did not use it.', 'Make room on your disk, then try again.');
    }
    open.isKept = true;
  }

  /** The tokens go, and the page says that the user has to sign in again. */
  private forget(which: Which) {
    this.write(this.all.map((one) => (nameOf(one) === nameOf(which) ? { ...one, secret: null } : one)));
    this.letGo(nameOf(which));
    this.onChange(which.pluginId);
  }

  private letGo(name: string) {
    this.opened.get(name)?.key.fill(0);
    for (const map of [this.opened, this.notBefore, this.refusedAt]) map.delete(name);
  }

  private find = (which: Which) => this.all.find((one) => nameOf(one) === nameOf(which));

  private nextOpening(stopped: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.onOpened.delete(done);
        stopped.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, TIMES.opening);
      this.onOpened.add(done);
      stopped.addEventListener('abort', done, { once: true });
    });
  }

  private keep(stays: (one: Kept) => boolean) {
    const left = this.all.filter(stays);
    if (left.length === this.all.length) return;
    // From memory first: what is on its way sees that, also when the disk refuses.
    for (const one of this.all) if (!left.includes(one)) this.letGo(nameOf(one));
    this.write(left);
  }

  /** As a whole, or not at all. */
  private write(all: Kept[]) {
    const part = `${this.path}.part`;
    writeFileSync(part, JSON.stringify(all), { mode: 0o600, flush: true });
    renameSync(part, this.path);
    this.all = all;
  }
}

/** AES-256-GCM, each time with a new IV: twice the same with one key gives both away. What it is for goes along, so it opens nowhere else. */
function locked({ access, refresh, endsAt, more, as, before, key }: Open, binding: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(binding));
  const data = Buffer.concat([cipher.update(JSON.stringify({ access, refresh, endsAt, more, as, before } satisfies Inside)), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString('base64'), data: data.toString('base64') };
}

function unlocked({ binding, secret }: Kept, text: string): Open | null {
  try {
    const sealed = Sealed.parse(JSON.parse(text));
    if (sealed.binding !== binding) return null;
    const key = Buffer.from(sealed.key, 'base64');
    const data = Buffer.from(secret!.data, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(secret!.iv, 'base64'), { authTagLength: 16 }).setAAD(Buffer.from(binding)).setAuthTag(data.subarray(-16));
    return { ...Inside.parse(JSON.parse(Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString())), key, isKept: true };
  } catch {
    return null;
  }
}

function read(path: string): Kept[] {
  try {
    return z.array(Kept).parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logFault('reading the accounts of plugins', error);
    return [];
  }
}
