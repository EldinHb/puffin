import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import type { Address, GitHub } from './github.ts';
import { hiddenIn, kindOf, runsIn } from './rules.ts';
import { keyInCode } from './sensitive.ts';
import { ask, type Git } from './state.ts';

// What is in a pull request, as git here says it of the exact commit that the agent read. The rules for what
// is safe to approve go by this, and by no word of the agent or of who wrote it.

/** With more than this, nobody approves it by a rule. */
const MOST_FILES = 3000;
/** So many changed lines, or characters of them, Puffin looks through. No rule allows more. */
const MOST_LINES = 1000;
const MOST_TEXT = 2_000_000;
const LFS = '^version https://git-lfs';

export const ACCOUNTS_QUESTIONS = {
  accounts: `query Accounts($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefName headRepository { nameWithOwner }
    commits(last: 100) { totalCount nodes { commit { oid author { user { login } } committer { user { login } } signature { isValid } } } } } } }`,
};

/** Behind which account each commit and each push is. Null where GitHub does not know one, or does not say it. */
export interface Accounts {
  /** The newest hundred, the newest last. */
  commits: { commit: string; author: string | null; committer: string | null; isSigned: boolean }[];
  hasMore: boolean;
  /** Of the branch, the newest first. Null when GitHub does not show them, such as of a fork that is closed for the user. */
  pushes: { commit: string; by: string | null; at: number }[] | null;
}

interface Answer {
  repository: { pullRequest: { headRefName: string; headRepository: { nameWithOwner: string } | null; commits: { totalCount: number; nodes: ({ commit: { oid: string; author: Named; committer: Named; signature: { isValid: boolean } | null } } | null)[] } } | null } | null;
}
type Named = { user: { login: string } | null } | null;

/** Null when GitHub does not say it now. A rule that needs it does not hold then. */
export async function askAccounts(github: GitHub, at: Address, number: number): Promise<Accounts | null> {
  const unlessRefused = (error: unknown) => {
    if (error instanceof ProblemError) return null;
    throw error;
  };
  const pull = (await github.ask<Answer>(at, ACCOUNTS_QUESTIONS.accounts, { owner: at.owner, name: at.name, number }).catch(unlessRefused))?.repository?.pullRequest;
  if (!pull) return null;
  const { headRepository, headRefName, commits: { totalCount, nodes } } = pull;
  const said = headRepository && (await github.text(at, `repos/${headRepository.nameWithOwner}/activity?per_page=100&ref=${encodeURIComponent(`refs/heads/${headRefName}`)}`).catch(unlessRefused));
  const commits = nodes.flatMap((one) => (one ? [{ commit: one.commit.oid, author: one.commit.author?.user?.login ?? null, committer: one.commit.committer?.user?.login ?? null, isSigned: one.commit.signature?.isValid ?? false }] : []));
  return { commits, hasMore: totalCount > nodes.length, pushes: said ? pushesIn(said) : null };
}

function pushesIn(text: string): Accounts['pushes'] {
  try {
    return (JSON.parse(text) as { after: string; actor: { login: string } | null; timestamp: string }[]).map(({ after, actor, timestamp }) => ({ commit: after, by: actor?.login ?? null, at: Date.parse(timestamp) }));
  } catch {
    return null;
  }
}

export interface ReadFile {
  /** Both are the same when it has no other name now. */
  path: string;
  oldPath: string;
  /** As git writes it, such as 100755 for a program, 120000 for a link and 160000 for a submodule. 000000 when it is not there. */
  mode: string;
  oldMode: string;
  /** Null for one that is no text. */
  added: number | null;
  removed: number | null;
  /** The file itself is somewhere else, and only its name for it is here. */
  isInLfs: boolean;
  /** Something in the lines that came in. "unread": Puffin did not look through them. */
  sign: 'unseen' | 'mixed' | 'key' | 'runs' | 'unread' | null;
}

/**
 * What a merge of this commit brings, as `base` is where it left the trunk (`onlyBase`). Null when there are more files than anybody
 * would judge by a rule.
 */
export async function filesRead(host: Host, top: string, base: string, commit: string): Promise<ReadFile[] | null> {
  const git: Git = (...args) => host.git(top, args);
  const raw = (await git('diff-tree', '-r', '-z', '-M', '--no-commit-id', '--raw', base, commit)).split('\0');
  const files: ReadFile[] = [];
  const states: string[] = [];
  for (let at = 0; raw[at]?.startsWith(':'); ) {
    const [oldMode, mode, , , state] = raw[at++]!.slice(1).split(' ') as [string, string, string, string, string];
    const oldPath = raw[at++]!;
    const path = /^[RC]/.test(state) ? raw[at++]! : oldPath;
    files.push({ path, oldPath, mode, oldMode, added: null, removed: null, isInLfs: false, sign: null });
    states.push(state[0]!);
    if (files.length > MOST_FILES) return null;
  }
  const byPath = new Map(files.map((one) => [one.path, one]));
  const counted = (await git('diff-tree', '-r', '-z', '-M', '--no-commit-id', '--numstat', base, commit)).split('\0');
  for (let at = 0; counted[at]; at++) {
    const [added, removed, name] = counted[at]!.split('\t') as [string, string, string];
    const path = name || counted[(at += 2)]!; // With two names both come after it.
    const file = byPath.get(path);
    if (file && added !== '-') Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  // `git grep` ends with 1 when it finds nothing.
  const inLfs = ((await ask(git, 'grep', '-z', '-l', '-I', '-e', LFS, commit, '--')) ?? '').split('\0').filter(Boolean).map((one) => one.slice(commit.length + 1));
  for (const path of inLfs) if (byPath.has(path)) byPath.get(path)!.isInLfs = true;
  const added = await addedIn(git, files, states, base, commit);
  const env = await host.env();
  for (const [index, file] of files.entries()) {
    const lines = added?.[index];
    file.sign = !lines ? 'unread' : keyInCode(lines.join('\n'), env) !== null ? 'key' : (lines.map((line) => hiddenIn(line, kindOf(file.path))).find((one) => one !== null) ?? (lines.some((line) => runsIn(line, kindOf(file.path))) ? 'runs' : null));
  }
  return files;
}

/** Where this commit left the trunk. Null when there are more of those places: then what a merge brings can be more than what differs from one of them. */
export async function onlyBase(git: Git, trunk: string, commit: string): Promise<string | null> {
  const all = await basesOf(git, trunk, commit);
  return all.length === 1 ? all[0]! : null;
}
export const basesOf = async (git: Git, trunk: string, commit: string): Promise<string[]> => ((await ask(git, 'merge-base', '--all', trunk, commit)) ?? '').split('\n').filter(Boolean);

/** The lines that came in, for each file. Null when that is too much, or when it is not sure which file they are of. */
async function addedIn(git: Git, files: ReadFile[], states: string[], base: string, commit: string): Promise<string[][] | null> {
  if (files.reduce((sum, { added, removed }) => sum + (added ?? 0) + (removed ?? 0), 0) > MOST_LINES) return null;
  // What a setting of the repository calls no text is here as text too. The files have the order of before.
  const diff = await git('diff-tree', '-r', '-p', '-M', '--text', '--no-commit-id', '--no-ext-diff', '--no-textconv', '--unified=0', base, commit);
  if (diff.length > MOST_TEXT) return null;
  const parts: string[][] = [];
  let isHeader = true;
  for (const line of diff.split('\n')) {
    // A line of a file never begins like one of these two.
    if (line.startsWith('diff --git ')) {
      parts.push([]);
      isHeader = true;
    } else if (line.startsWith('@@ ')) isHeader = false;
    else if (!isHeader && line.startsWith('+')) parts.at(-1)!.push(line.slice(1));
  }
  // A file that becomes a link is there twice: once gone, once new.
  if (parts.length !== states.reduce((sum, state) => sum + partsOf(state), 0)) return null;
  return states.map((state) => parts.splice(0, partsOf(state)).flat());
}
const partsOf = (state: string) => (state === 'T' ? 2 : 1);
