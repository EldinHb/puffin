import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Other, OtherName, ProblemError } from '../../protocol/index.ts';
import { firstName } from './address.ts';

const DAMAGED = 'others.json-damaged-';

/** As it is in the file. There `isOpen` says whether its window comes back at the next start. */
interface Kept extends Other {
  /** The user chose the name, so what the other Mac says does not change it. */
  isNamed: boolean;
  /** Its page asked there to add this Mac, and nobody knows what came of it. So this Mac can be in the list there. */
  isAsking: boolean;
}

/** The Puffins on other Macs that the user added, in a file in the data folder. It holds no code and nothing to sign in with. */
export class OtherList {
  private readonly file: string;
  private all: Kept[];
  /** False when the file could not be read, now or before, and is still there under another name. Then nobody knows what belongs to one that is not in here. */
  readonly isCertain: boolean;

  constructor(folder: string) {
    this.file = join(folder, 'others.json');
    const read = this.read();
    this.all = read ?? [];
    this.isCertain = read !== null && !readdirSync(folder).some((name) => name.startsWith(DAMAGED));
  }

  /** By name. */
  get others(): readonly Kept[] {
    return [...this.all].sort((a, b) => a.name.localeCompare(b.name));
  }

  find = (id: string) => this.all.find((one) => one.id === id);
  at = (address: string) => this.all.find((one) => one.address === address);

  known(id: string): Kept {
    const one = this.find(id);
    if (!one) throw new ProblemError('not-found', 'This Puffin is not in your list any more.');
    return one;
  }

  add(address: string): Kept {
    const one: Kept = { id: randomUUID(), name: this.free(firstName(address), address, null), address, usedAt: null, isOpen: false, isNamed: false, isAsking: false };
    this.all.push(one);
    this.write();
    return one;
  }

  change(id: string, change: Partial<Pick<Kept, 'usedAt' | 'isOpen' | 'isAsking'>>) {
    const one = this.find(id);
    if (!one) return;
    Object.assign(one, change);
    this.write();
  }

  /** By the user. */
  rename(id: string, given: string) {
    const one = this.known(id);
    const name = OtherName.safeParse(given);
    if (!name.success) throw new ProblemError('invalid', name.error.issues[0]!.message.replace('A device', 'A Puffin'));
    if (this.isTaken(name.data, id)) throw new ProblemError('invalid', `Another one is called “${name.data}” already.`, 'Choose another name.');
    Object.assign(one, { name: name.data, isNamed: true });
    this.write();
  }

  /** What the other Mac says that it is called. It can say anything, so it gets no further than a name. Says whether that is new. */
  calls(id: string, said: string): boolean {
    const one = this.find(id);
    const name = said.replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '').trim().slice(0, 40).trim();
    if (!one || one.isNamed || !name) return false;
    const next = this.free(name, one.address, id);
    if (next === one.name) return false;
    one.name = next;
    this.write();
    return true;
  }

  remove(id: string) {
    this.all = this.all.filter((one) => one.id !== id);
    this.write();
  }

  private isTaken = (name: string, but: string | null) => this.all.some((one) => one.id !== but && one.name.toLowerCase() === name.toLowerCase());

  /** Two Macs can have the same name, and then the address tells them apart. */
  private free(name: string, address: string, but: string | null): string {
    const ways = [name, `${name} (${firstName(address)})`, `${name} (${new URL(address).host})`];
    return ways.find((one) => !this.isTaken(one, but)) ?? address;
  }

  /** Null when it could not be read. It is kept then, because the next write would be over it. */
  private read(): Kept[] | null {
    try {
      const all = parsed(readFileSync(this.file, 'utf8'));
      if (all) return all;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      console.error(error);
    }
    try {
      renameSync(this.file, join(dirname(this.file), `${DAMAGED}${Date.now()}`));
    } catch (error) {
      console.error(error);
    }
    return null;
  }

  private write() {
    try {
      writeFileSync(`${this.file}.new`, JSON.stringify({ others: this.all }), { mode: 0o600 });
      renameSync(`${this.file}.new`, this.file);
    } catch (error) {
      console.error(error); // Such as a full disk. It goes on for as long as the app is open.
    }
  }
}

/** Null when something in it is not as Puffin writes it. */
function parsed(text: string): Kept[] | null {
  try {
    const { others } = JSON.parse(text) as { others: (Record<string, unknown> | null)[] };
    return others.map((one) => ({ ...Other.parse(one), isNamed: one!.isNamed === true, isAsking: one!.isAsking === true }));
  } catch {
    return null;
  }
}
