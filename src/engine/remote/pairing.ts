import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { ProblemError } from '../../protocol/index.ts';

// The code with which a new device shows that it is the user's, and what a device signs in with after that.

/** Without letters that look like a number or like each other. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 5 bits each, so 50 together. */
const LENGTH = 10;
/** In milliseconds. */
export const PAIRING = { lasts: 5 * 60_000 };
/** Wrong ones, before the code does not count any more. Somebody who guesses has no chance with these. */
const TRIES = 10;
/** Of all together: what comes through Tailscale and from this computer itself looks the same. */
const PER_MINUTE = 30;

const hashOf = (text: string) => createHash('sha256').update(text).digest();

/** For the database, instead of the token itself. It needs no salt: the token is random and long. */
export const tokenHash = (token: string) => hashOf(token).toString('hex');
export const newToken = () => randomBytes(32).toString('base64url');

/** As the user can type it. */
const plain = (code: string) => code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

export class Pairing {
  private open: { /** Who asked for it. */ by: object; hash: Buffer; endsAt: number; triesLeft: number; timer: NodeJS.Timeout } | null = null;
  private tried: number[] = [];

  /** `onChange` hears each time that `endsAt` is another one, but not of `use`: who calls that has more to tell. */
  constructor(private readonly onChange: () => void) {}

  get endsAt(): number | null {
    return this.open?.endsAt ?? null;
  }

  /** A new code for `by`, which is a connection. The one before does not count any more. */
  start(by: object): { code: string; endsAt: number } {
    this.forget();
    const letters = Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');
    const endsAt = Date.now() + PAIRING.lasts;
    this.open = { by, hash: hashOf(letters), endsAt, triesLeft: TRIES, timer: setTimeout(() => this.end(), PAIRING.lasts).unref() };
    this.onChange();
    return { code: `${letters.slice(0, LENGTH / 2)}-${letters.slice(LENGTH / 2)}`, endsAt };
  }

  end() {
    if (this.forget()) this.onChange();
  }

  /** Only the code that this one asked for, and with `code` only that one: another one can have taken its place meanwhile. */
  cancel(by: object, code: string | null = null) {
    if (this.open?.by === by && (code === null || timingSafeEqual(hashOf(plain(code)), this.open.hash))) this.end();
  }

  /** Throws when the code is not right, and never says whether there is one at all. `use` ends it when it is. */
  check(code: string) {
    const now = Date.now();
    this.tried = this.tried.filter((at) => at > now - 60_000 && at <= now);
    if (this.tried.length >= PER_MINUTE) throw new ProblemError('too-many', 'There were too many tries.', 'Wait a minute, then try again.');
    this.tried.push(now);
    const { open } = this;
    // Compared also when there is none, so that this takes as long.
    const isRight = timingSafeEqual(hashOf(plain(code)), open?.hash ?? randomBytes(32));
    if (open && isRight && now < open.endsAt) return;
    if (open && (--open.triesLeft <= 0 || now >= open.endsAt)) this.end();
    throw new ProblemError('wrong-code', 'This code is not right, or it does not count any more.', 'Look at the code again, or make a new one in the settings of Puffin.');
  }

  use() {
    this.forget();
  }

  private forget(): boolean {
    if (!this.open) return false;
    clearTimeout(this.open.timer);
    this.open = null;
    return true;
  }
}
