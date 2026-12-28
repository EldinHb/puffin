// The name that Puffin fills in for a new branch. The user sees it first, and can type another one.

/** So that it is easy to read, and fits in a folder name. */
export const LONGEST_NAME = 60;
/** When there are no words to make one of. */
const NO_WORDS = 'work';
/** Of words that nobody chose as a name. */
const MOST_OF_WORDS = 40;

/** Only plain characters, so that it is the same in a terminal, a file and an address. Git takes all of these. */
const PLAIN = /^[a-z0-9](?:[\w.-]*[a-z0-9])?(?:\/[a-z0-9](?:[\w.-]*[a-z0-9])?)*$/i;
const NOT_IN_GIT = /\.\.|\.lock(?:\/|$)/i;
/** A branch can have such a name, and then git and the user no longer mean the same with it. */
export const GIT_WORDS = /^(@|stash|([a-z]+_)*head|(refs|heads|tags|remotes)\/.*|[0-9a-f]{40}|[0-9a-f]{64})$/i;
/** The branch of a copy, which an agent sees as the one that it is on. */
const OF_A_COPY = /^puffin[/-][0-9a-f]{8,}/;
/** Also where the repository has another one: nobody means these for one piece of work. */
const MAIN = ['main', 'master'];

/** What a repository has already, as `freeName` compares it. */
export interface KnownNames {
  /** Branches, those of remotes as far as known, tags, and what else git would read as such a name. */
  taken: string[];
  /** The branches that everything goes to. */
  main: string[];
}

/** The same for `a` and `A`, and for both ways to write `é`: on most Macs those are one file. */
export const plainOf = (name: string) => name.normalize('NFC').toLowerCase();

/** Without the name of the remote that it is on. */
const onRemote = (ref: string) => ref.replace(/^refs\/remotes\/[^/]+\//, '');

/** From all branches and tags of a repository, with where each leads when it is only a name for another. */
export function knownFrom(refs: Iterable<[ref: string, leadsTo: string]>): KnownNames {
  const known: KnownNames = { taken: [], main: [] };
  for (const [ref, leadsTo] of refs) {
    // In all the ways in which git and the user can mean it.
    known.taken.push(ref.replace(/^refs\//, ''), ref.replace(/^refs\/(heads|tags|remotes)\//, ''), onRemote(ref));
    if (/^refs\/remotes\/.*\/HEAD$/.test(ref) && leadsTo) known.main.push(onRemote(leadsTo));
  }
  return known;
}

const MOST_SHOWN = 8;

/** How branches are called here, newest first, so that an agent can follow it. Only plain names: they stand between words of Puffin. */
export function styleOf(refs: string[]): string[] {
  const names = refs.map((ref) => onRemote(ref).replace(/^refs\/heads\//, ''));
  return [...new Set(names)].filter((name) => isPlainName(name) && !OF_A_COPY.test(name) && !MAIN.includes(plainOf(name))).slice(0, MOST_SHOWN);
}

export const isPlainName = (name: string) => name.length <= LONGEST_NAME && PLAIN.test(name) && !NOT_IN_GIT.test(name) && !GIT_WORDS.test(name);

/** With one of these at its end, a name that was cut stops in the middle of a sentence. */
const SMALL_WORDS = /(?:-(?:a|an|and|as|at|because|but|by|for|from|if|in|into|is|of|on|or|so|than|that|the|their|this|to|when|where|while|with|without))+$/;

/** "Fix the date!" as the name of a branch. Empty when nothing plain is in it. */
export function nameFrom(text: string): string {
  const all = text
    .trim()
    .split('\n')[0]!
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (all.length <= MOST_OF_WORDS) return all;
  // Between two words, or in one that is too long itself.
  const cut = new RegExp(`^(.{0,${MOST_OF_WORDS}})-`).exec(all)?.[1];
  return cut ? cut.replace(SMALL_WORDS, '') : all.slice(0, LONGEST_NAME).replace(/-+$/, '');
}

/** The first of these that can be a name, with a number behind it when one of the repositories has it already. */
export function freeName(wishes: string[], known: KnownNames[]): string {
  const taken = known.flatMap((one) => one.taken.map(plainOf));
  const main = [...MAIN, ...known.flatMap((one) => one.main.map(plainOf))];
  const wish = wishes.find((name) => isPlainName(name) && !OF_A_COPY.test(name) && !main.includes(plainOf(name))) ?? NO_WORDS;
  // Git cannot have `fix` and `fix/frost` beside each other, whatever number is behind the second one.
  const base = taken.some((other) => plainOf(wish).startsWith(`${other}/`)) ? wish.replaceAll('/', '-') : wish;
  const isFree = (name: string) => !taken.some((other) => other === plainOf(name) || other.startsWith(`${plainOf(name)}/`));
  let name = base;
  for (let count = 2; !isFree(name); count++) name = `${base.slice(0, LONGEST_NAME - `-${count}`.length).replace(/[^a-z0-9]+$/i, '')}-${count}`;
  return name;
}
