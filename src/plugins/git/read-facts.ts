import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import type { Address, GitHub } from './github.ts';
import { ask, type Git } from './state.ts';

// What is in a pull request, as git here says it of the exact commit that the agent read. The rules for what
// is safe to approve go by this, and by no word of the agent or of who wrote it.

/** With more than this, nobody approves it by a rule. */
const MOST_FILES = 3000;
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
}

/** Null when there are more files than anybody would judge by a rule. */
export async function filesRead(host: Host, top: string, base: string, commit: string): Promise<ReadFile[] | null> {
  const git: Git = (...args) => host.git(top, args);
  const raw = (await git('diff-tree', '-r', '-z', '-M', '--no-commit-id', '--raw', base, commit)).split('\0');
  const files: ReadFile[] = [];
  for (let at = 0; raw[at]?.startsWith(':'); ) {
    const [oldMode, mode, , , state] = raw[at++]!.slice(1).split(' ') as [string, string, string, string, string];
    const oldPath = raw[at++]!;
    const path = /^[RC]/.test(state) ? raw[at++]! : oldPath;
    files.push({ path, oldPath, mode, oldMode, added: null, removed: null, isInLfs: false });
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
  return files;
}
