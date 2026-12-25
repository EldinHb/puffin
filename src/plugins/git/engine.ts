import { lstat, readFile, readlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { EngineHalf, Host } from '../../plugin-api/index.ts';
import { ProblemError, type FileDiff, type Problem } from '../../protocol/index.ts';
import { decode, withPlainEnds } from '../files/text.ts';
import { isMissing, locate } from '../paths.ts';
import { statusOf } from '../status.ts';
import { oneAtATime, watched } from '../watched.ts';
import { git as contract, manifest, type GitState } from './contract.ts';
import { OwnGit } from './own.ts';
import { doPush, idOf, planOf, shownPlan } from './push.ts';
import { ask, busyIn, stateOf, upstreamOf, type Git } from './state.ts';

/** In bytes, of one side of a diff. */
const LARGEST = 1024 * 1024;

const NOT_YET = new ProblemError('github-unavailable', 'Puffin cannot do this with GitHub yet.', 'Use the website, or `gh` in a terminal.');
const notYet = () => {
  throw NOT_YET;
};
const problem: Problem = NOT_YET.problem;

/** The user's own repositories. What replaces files goes through `host.moves`; GitHub comes later. */
export const gitPlugin = {
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    const own = new OwnGit(host);
    /** What goes on now, in words. Two repositories can do the same at once. */
    const busy = new Set<{ what: string }>();

    async function topOf(repositoryId: string): Promise<string> {
      const { folder } = await host.folderOf({ kind: 'own', repositoryId });
      const top = await host.git(folder, ['rev-parse', '--show-toplevel']).catch(() => null);
      if (!top) throw new ProblemError('no-git', 'This folder is not in a git repository.', 'Run `git init` in the folder to make one.');
      return top.replace(/\n$/, '');
    }
    const gitIn = (top: string): Git => (...args) => host.git(top, args);

    /** The engine stays for this, also when all windows are closed. */
    async function during<T>(what: string, work: () => Promise<T>): Promise<T> {
      const one = { what };
      busy.add(one);
      host.changed();
      try {
        return await work();
      } finally {
        busy.delete(one);
        host.changed();
      }
    }
    const change = <T>(repositoryId: string, what: string, work: (top: string) => Promise<T>) => during(what, () => host.inTurn(repositoryId, async () => work(await topOf(repositoryId))));

    async function checkFinished(top: string) {
      const what = busyIn((await gitIn(top)('rev-parse', '--absolute-git-dir')).trimEnd());
      if (what) throw new ProblemError('invalid', `A ${what} is not finished here.`, what === 'bisect' ? 'Finish it in a terminal.' : 'Finish it in a terminal, or go back to before it.');
    }

    /** With the old name of a file that was renamed: both sides belong to one change. */
    async function withOldNames(top: string, paths: string[]) {
      for (const path of paths) await locate(top, path).catch((error: unknown) => {
        if (!isMissing(error)) throw error; // All of its folder can be gone.
      });
      const { changed } = await statusOf(host, top);
      const wanted = new Set(paths);
      return [...new Set(changed.flatMap(({ path, from }) => (wanted.has(path) ? [path, ...(from ? [from] : [])] : [])))];
    }

    async function follow(repositoryId: string, send: (state: GitState) => void, refuse: (error: unknown) => void) {
      const top = await topOf(repositoryId);
      let last = '';
      let hasEnded = false;
      const tell = async () => {
        const began = Date.now();
        const state = await stateOf(host, top);
        const text = JSON.stringify(state);
        if (text !== last && !hasEnded) send(state);
        last = text;
        await new Promise((go) => setTimeout(go, Date.now() - began)); // In a very large repository, git gets no more than half of the time.
      };
      const again = oneAtATime(tell, () => {
        // Something else can be in the middle of a change. When the folder is gone there is nothing to wait for.
        topOf(repositoryId).then((now) => now === top && !hasEnded && setTimeout(again, 1000), refuse);
      });
      const folders = (await gitIn(top)('rev-parse', '--absolute-git-dir', '--git-common-dir')).trimEnd().split('\n').map((one) => resolve(top, one));
      const stops = [watched(top, again), ...[...new Set(folders)].filter((one) => !one.startsWith(`${top}/`)).map((one) => watched(one, again))];
      again();
      return () => {
        hasEnded = true;
        for (const stop of stops) stop();
      };
    }

    return {
      calls: {
        diff: async ({ repositoryId, path, part }) => {
          const top = await topOf(repositoryId);
          const { changed } = await statusOf(host, top);
          const from = changed.find((one) => one.path === path)?.from ?? path;
          const [before, after] = part === 'commit' ? [await blobOf(host, top, `HEAD:${from}`), await blobOf(host, top, `:${path}`)] : [await blobOf(host, top, `:${path}`), await contentOf(top, path)];
          return diffOf(before, after);
        },
        stage: ({ repositoryId, paths, isStaged }) => change(repositoryId, 'a change in git', async (top) => {
          const all = await withOldNames(top, paths);
          if (!all.length) return {};
          const input = all.map((path) => `${path}\0`).join('');
          const list = ['--pathspec-from-file=-', '--pathspec-file-nul'];
          const hasCommits = (await ask(gitIn(top), 'rev-parse', '--verify', '--quiet', 'HEAD')) !== null;
          const args = isStaged ? ['add', '--all', ...list] : hasCommits ? ['reset', '--quiet', ...list] : ['rm', '--cached', '--quiet', ...list];
          await own.run(top, ['--literal-pathspecs', ...args], input);
          return {};
        }),
        commit: ({ repositoryId, message }) => change(repositoryId, 'a commit', async (top) => {
          await checkFinished(top);
          const git = gitIn(top);
          const before = await ask(git, 'rev-parse', '--verify', '--quiet', 'HEAD');
          await own.run(top, ['commit', '--quiet', '--file=-'], `${message}\n`);
          const commit = (await git('rev-parse', 'HEAD')).trim();
          if (commit === before) throw new ProblemError('command-failed', 'Git made no commit.');
          return { commit };
        }),
        discard: ({ repositoryId, paths }) => during('a change in git', async () => {
          const top = await topOf(repositoryId);
          const all = await withOldNames(top, paths);
          const inner = all.find((path) => path.endsWith('/'));
          if (inner) throw new ProblemError('invalid', `${inner.slice(0, -1)} is a repository of its own. Nothing was changed.`, 'Remove it under Files, or in a terminal.');
          if (!all.length) throw new ProblemError('invalid', 'There is nothing to discard in these files any more.');
          return host.moves.discard(repositoryId, all);
        }),
        bringBack: ({ repositoryId, undo }) => during('a change in git', async () => {
          await topOf(repositoryId);
          return { saved: await host.moves.bringBack(repositoryId, undo) };
        }),
        branches: async ({ repositoryId }) => {
          const git = gitIn(await topOf(repositoryId));
          const format = '--format=%(refname)%00%(committerdate:unix)%00%(symref)';
          const [all, merged] = await Promise.all([git('for-each-ref', format, 'refs/heads', 'refs/remotes'), ask(git, 'for-each-ref', '--merged=HEAD', '--format=%(refname)', 'refs/heads', 'refs/remotes')]);
          const isMerged = new Set(merged?.split('\n'));
          const list = all.split('\n').filter(Boolean).map((line) => line.split('\0')).filter(([, , leadsTo]) => !leadsTo);
          const here = new Set(list.flatMap(([ref]) => (ref!.startsWith('refs/heads/') ? [ref!.slice('refs/heads/'.length)] : [])));
          const branches = list.flatMap(([ref, at]) => {
            const isHere = ref!.startsWith('refs/heads/');
            const name = ref!.slice(isHere ? 'refs/heads/'.length : 'refs/remotes/'.length);
            return !isHere && here.has(withoutRemote(name)) ? [] : [{ name, isHere, isMerged: isMerged.has(ref!), at: Number(at) * 1000 }];
          });
          return { branches: branches.sort((a, b) => b.at - a.at || (a.name < b.name ? -1 : 1)) };
        },
        switchTo: ({ repositoryId, branch, isNew }) => during('a switch of branch', async () => {
          const top = await topOf(repositoryId);
          const git = gitIn(top);
          if (isNew) {
            await host.inTurn(repositoryId, async () => {
              await checkFinished(top);
              if ((await ask(git, 'check-ref-format', '--branch', branch)) !== branch) throw new ProblemError('invalid', `Git does not take “${branch}” as the name of a branch.`, 'Choose another name, without spaces.');
              if (await ask(git, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)) throw new ProblemError('invalid', `There is a branch ${branch} already.`, 'Choose another name.');
              await own.run(top, ['switch', '--quiet', '--no-track', '--create', branch]); // No file changes.
            });
            return { saved: [] };
          }
          const before = await ask(git, 'rev-parse', '--verify', '--quiet', 'HEAD');
          const commitOf = (ref: string) => ask(git, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
          let name = branch;
          let made: string | null = null;
          if (!(await commitOf(`refs/heads/${branch}`)) && (await commitOf(`refs/remotes/${branch}`))) {
            name = withoutRemote(branch);
            if (!(await commitOf(`refs/heads/${name}`))) {
              await host.inTurn(repositoryId, () => git('branch', '--quiet', '--track', name, `refs/remotes/${branch}`));
              made = await commitOf(`refs/heads/${name}`);
            }
          }
          const saved = await host.moves.switchTo(repositoryId, name).catch(async (error: unknown) => {
            if (made) await dropBranch(git, name, made).catch(() => {});
            throw error;
          });
          await own.hook(top, 'post-checkout', [before ?? '', (await commitOf('HEAD')) ?? '', '1']);
          return { saved };
        }),
        removeBranch: ({ repositoryId, branch }) => change(repositoryId, 'a change in git', async (top) => {
          const git = gitIn(top);
          const ref = `refs/heads/${branch}`;
          const [commit, place] = ((await ask(git, 'for-each-ref', '--format=%(objectname)%00%(worktreepath)', ref)) ?? '').split('\0');
          if (!commit) throw new ProblemError('not-found', `There is no branch ${branch} here any more.`);
          if (place) throw new ProblemError('invalid', `${branch} is open in ${place}.`, 'Switch to another branch there first.');
          const others = (await git('for-each-ref', `--contains=${commit}`, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags')).split('\n').filter((one) => one && one !== ref);
          if (!others.length) throw new ProblemError('invalid', `${branch} has commits that are nowhere else. It stays.`, `Merge or push it first. To lose them, run \`git branch -D ${branch}\` in a terminal.`);
          await dropBranch(git, branch, commit);
          return {};
        }),
        fetch: ({ repositoryId }) => during('a fetch', async () => {
          await fetch(own, gitIn, await topOf(repositoryId));
          return {};
        }),
        pull: ({ repositoryId, how }) => during('a pull', async () => {
          const top = await topOf(repositoryId);
          const git = gitIn(top);
          await checkFinished(top);
          await fetch(own, gitIn, top);
          const branch = await ask(git, 'symbolic-ref', '--quiet', '--short', 'HEAD');
          const from = branch && (await upstreamOf(git, branch));
          if (!from) throw new ProblemError('invalid', branch ? `${branch} is only on this computer, so there is nothing to pull.` : 'No branch is open, so there is nothing to pull into.', branch ? 'Push it first.' : 'Switch to a branch first.');
          const before = await ask(git, 'rev-parse', 'HEAD');
          const saved = await host.moves.goTo(repositoryId, from.commit, how, from.name);
          if ((await ask(git, 'rev-parse', 'HEAD')) !== before) await own.hook(top, 'post-merge', ['0']);
          return { saved };
        }),
        giveUp: ({ repositoryId }) => change(repositoryId, 'a change in git', async (top) => {
          const what = busyIn((await gitIn(top)('rev-parse', '--absolute-git-dir')).trimEnd());
          if (!what) throw new ProblemError('invalid', 'Nothing is unfinished here any more.');
          if (what === 'bisect') throw new ProblemError('invalid', 'Puffin does not end a bisect.', 'Run `git bisect reset` in a terminal.');
          const { changed } = await statusOf(host, top);
          await host.moves.keepCopies(top, changed.flatMap(({ path, from }) => [path, ...(from ? [from] : [])]), `Your files from before Puffin ended a ${what}.`);
          await own.run(top, [what, '--abort']);
          return {};
        }),
        planPush: async ({ repositoryId }) => {
          const top = await topOf(repositoryId);
          await checkFinished(top);
          const plan = await planOf(host, top);
          return plan && shownPlan(host, top, repositoryId, plan);
        },
        push: ({ repositoryId, planId }) => change(repositoryId, 'a push', async (top) => {
          // The number is of exactly this. After a push, or any other change, there is no such plan any more.
          const plan = await planOf(host, top);
          if (!plan || idOf(repositoryId, plan) !== planId) throw new ProblemError('too-late', 'Something changed since you saw what this push would do. Nothing was pushed.', 'Look at it again.');
          await doPush(own, host, top, plan);
          return {};
        }),
        read: notYet, draftPulls: notYet, openPulls: notYet, startReview: notYet, postReview: notYet, watch: notYet, endWatch: notYet, answerWatch: notYet,
      },
      topics: {
        state: ({ repositoryId }, send, refuse) => follow(repositoryId, send, refuse),
        account: (_, send) => (send({ repository: null, login: null, problem }), () => {}),
        issues: (_, send) => (send({ issues: [], problem }), () => {}),
        pulls: (_, send) => (send({ pulls: [], problem }), () => {}),
        watches: (_, send) => (send({ watches: [], means: [], notWith: [] }), () => {}),
      },
      running: () => [...new Set([...busy].map(({ what }) => what))],
      stop: () => own.stop(),
    };
  },
};

/** `origin/feature/x` is `feature/x` here. */
const withoutRemote = (name: string) => name.slice(name.indexOf('/') + 1);

/** Only as long as it is still at this commit. */
async function dropBranch(git: Git, branch: string, commit: string) {
  await git('update-ref', '-d', `refs/heads/${branch}`, commit);
  await ask(git, 'config', '--local', '--remove-section', `branch.${branch}`);
}

async function fetch(own: OwnGit, gitIn: (top: string) => Git, top: string) {
  if (!(await ask(gitIn(top), 'remote'))) throw new ProblemError('invalid', 'This repository has no remote, so there is nothing to fetch.', 'Add one in a terminal with `git remote add origin <address>`.');
  await own.run(top, ['fetch', '--quiet', '--no-recurse-submodules']);
}

type Side = Buffer | 'too-large' | null;

async function blobOf(host: Host, top: string, name: string): Promise<Side> {
  const size = await host.git(top, ['cat-file', '-s', name]).catch(() => null);
  if (size === null) return null;
  return Number(size) > LARGEST ? 'too-large' : Buffer.from(await host.git(top, ['cat-file', 'blob', name], { isBytes: true }), 'latin1');
}

async function contentOf(top: string, path: string): Promise<Side> {
  try {
    const { full } = await locate(top, path);
    const about = await lstat(full);
    if (about.isSymbolicLink()) return Buffer.from(await readlink(full));
    if (!about.isFile()) return null;
    return about.size > LARGEST ? 'too-large' : await readFile(full);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function diffOf(before: Side, after: Side): FileDiff {
  if (before === 'too-large' || after === 'too-large') return { before: null, after: null, omitted: 'too-large' };
  const [old, now] = [before, after].map((side) => side && decode(side));
  // The content of a large file (LFS) is not in git, only its number.
  if ((before && !old) || (after && !now) || [old, now].some((one) => one?.text.startsWith('version https://git-lfs.github.com/spec/v1\n'))) return { before: null, after: null, omitted: 'binary' };
  // Git can keep other line ends than the file has. When those are all that differs, they are the change.
  const [a, b] = [old?.text ?? null, now?.text ?? null];
  const [plainA, plainB] = [a, b].map((text) => text && withPlainEnds(text));
  return a !== null && b !== null && plainA === plainB ? { before: a, after: b, omitted: null } : { before: plainA!, after: plainB!, omitted: null };
}
