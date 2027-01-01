import { lstat, readFile, readlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { EngineHalf, Host, TopicValue } from '../../plugin-api/index.ts';
import { ProblemError, toProblem, visible, type FileDiff, type Problem } from '../../protocol/index.ts';
import { decode, withPlainEnds } from '../files/text.ts';
import { Glance } from '../glance.ts';
import { looking, type Looking } from '../looking.ts';
import { isMissing, locate } from '../paths.ts';
import { statusOf } from '../status.ts';
import { watched } from '../watched.ts';
import { git as contract, manifest, type Findable, type GitState } from './contract.ts';
import { OwnGit } from './own.ts';
import { isSame, GitHub, named, type Address } from './github.ts';
import { isOfGitHub, placesOf } from './address.ts';
import { AllPulls, LIST_PACES, type ListPaces, type Worker } from './all-pulls.ts';
import type { Facts } from './pull-facts.ts';
import { Approvals } from './approvals.ts';
import { ByHand } from './by-hand.ts';
import { Ended } from './ended.ts';
import { Merges } from './merges.ts';
import { Others } from './others.ts';
import { Outward } from './outward.ts';
import { Pulls } from './pulls.ts';
import { askAccount, askIssues, askOne, askPulls, allAsText, findIn, findOne, readLink } from './questions.ts';
import { Reviews } from './review.ts';
import { askAboutKeys } from './sensitive.ts';
import { AtOnce, projectOf } from './shared.ts';
import { Trial } from './trial.ts';
import { Watching, WATCH_PACES, type WatchPaces } from './watch.ts';
import { doPush, idOf, messagesOf, planOf, shownPlan, withoutPassword } from './push.ts';
import { ask, backTo, busyIn, logOf, stateOf, upstreamOf, type Git } from './state.ts';

/** In bytes, of one side of a diff. */
const LARGEST = 1024 * 1024;
/** Rounds and reviews together that agents do by themselves at the same time. */
const MOST_AT_ONCE = 2;

export interface Paces {
  /** Between two looks at GitHub for what is on the screen, in milliseconds. */
  look: number;
  /** While something is wrong that the user can solve, such as a login. */
  again: number;
  /** For GitHub to show what it just took. */
  pause: number;
  watch?: WatchPaces;
  list?: ListPaces;
}

/** The user's own repositories, and their GitHub. What replaces files goes through `host.moves`. */
export const gitWith = (paces: Paces) => ({
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    const own = new OwnGit(host);
    const github = new GitHub(host);
    let hasStopped = false;
    /** What goes on now, in words. Two repositories can do the same at once. */
    const busy = new Set<{ what: string }>();
    /** Of the repositories on the screen. */
    const shown = new Set<Looking>();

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
        for (const { again } of shown) again(); // It is known that something is different, so no event has to say it.
        host.acted();
      }
    }
    const change = <T>(repositoryId: string, what: string, work: (top: string) => Promise<T>) => during(what, () => host.inTurn(repositoryId, async () => work(await topOf(repositoryId))));

    const tools = {
      host, github, own, topOf, during, out: new Outward(host, paces.pause),
      goOn: (work: Promise<void>) => void work.catch((error: unknown) => {
        if (!hasStopped) host.fault('work of Git that goes on by itself', error);
      }),
    };
    const pullRequests = new Pulls(tools);
    const reviews = new Reviews(tools, () => pulls.forAll().signature ?? '', (url) => {
      if (pulls.find(url)?.facts.isMine === false) others.now(url);
    }, (url) => pulls.find(url)?.facts, () => pulls.changed());
    const atOnce = new AtOnce(MOST_AT_ONCE);
    const watching = new Watching(tools, paces.watch ?? WATCH_PACES, () => pulls, atOnce);
    const trial: Trial = new Trial(tools, (repositoryId) => pulls.settingsOf(repositoryId), () => pulls.changed());
    const others: Others = new Others(tools, reviews, () => pulls, atOnce, trial, paces.again, (url) => approvals.look(url));
    const approvals: Approvals = new Approvals(tools, reviews, () => others, trial, () => pulls);
    const ended: Ended = new Ended(tools, () => pulls, (url) => placeOfLink(url), { madeIn: (url) => pullRequests.madeIn(url), foldersOf: (at) => oursAt(at).then((all) => all, () => []) });
    const removals = { of: (url: string) => pulls.find(url) !== undefined && ended.afterOf(pulls.find(url)!.facts, pulls.find(url)!.place.repositoryId).removes, check: (url: string) => ended.checkRemovable(url), clicks: ended.clicksOf, set: ended.setWith, reopened: (url: string, at: number | null) => ended.reopened(url, at) };
    const merges: Merges = new Merges(tools, () => pulls, watching, removals);

    const seenOf = ({ branch, number, url, head }: Facts, state: 'open' | 'merged' | 'closed') => ({ branch, number, url, state, head });
    /** The chats that made these pull requests say how they are. */
    const forChats: Worker = {
      doing: () => null,
      seen: ({ repositoryId }, all) => host.pullsSeen(repositoryId, all.filter(({ isMine }) => isMine).map((one) => seenOf(one, 'open'))),
      gone: ({ repositoryId }, facts, state) => host.pullsSeen(repositoryId, [seenOf(facts, state)]),
    };
    const pulls: AllPulls = new AllPulls(tools, paces.list ?? LIST_PACES, [watching, others, trial, approvals, merges, ended, forChats], (url) => pullRequests.madeBy(url), { stopsOf: trial.stopsOf, mergeOf: merges.mergeOf, standingOf: merges.standingOf, blockedOf: merges.blockedOf, autoOf: merges.autoOf, hasAuto: merges.auto.isIn, mergedAt: merges.mergedAt, afterOf: ended.afterOf, isAwaited: ended.isAwaited });
    async function placeOfLink(url: string) {
      const known = pulls.find(url);
      if (known) return { at: known.place.at, number: known.facts.number, repositoryId: known.place.repositoryId };
      const wanted = readLink(url, null);
      return { ...wanted, repositoryId: (await oursAt(wanted.at))[0] };
    }
    const byHand = new ByHand(tools, placeOfLink);

    const baseOf = async (repositoryId: string) => (await placesOf(host, await topOf(repositoryId))).base.address;
    /**
     * The user's own folders with this repository, of these or of all. Before anything is asked there: whoever
     * wrote an address can name any computer in it, and `gh` would contact that one.
     */
    async function oursAt(at: Address, among?: string[]): Promise<[string, ...string[]]> {
      const some = host.repositories().filter(({ id }) => !among || among.includes(id));
      const all = await Promise.all(some.map(async ({ id }) => (await baseOf(id).then((one) => isSame(one, at), () => false) ? [id] : [])));
      const [first, ...others] = all.flat();
      if (first) return [first, ...others];
      throw new ProblemError('invalid', `${visible(`${at.host}/${named(at)}`.slice(0, 200))} is not a repository of ${among ? 'this project' : 'your projects'}, so Puffin did not look there.`, 'Add its folder to a project first, or open the address in your browser.');
    }

    async function find(repositoryIds: string[], text: string): Promise<{ found: Findable[]; problem: Problem | null }> {
      const problems: Problem[] = [];
      const orNothing = <T>(none: T) => (error: unknown): T => {
        if (!(error instanceof ProblemError)) throw error;
        problems.push(toProblem(error));
        return none;
      };
      const places = (await Promise.all(repositoryIds.map((id) => baseOf(id).then((at) => [at], orNothing([]))))).flat().filter((at, index, all) => all.findIndex((one) => isSame(one, at)) === index);
      const hosts = Object.values(Object.groupBy(places, ({ host }) => host)) as Address[][];
      let wanted: { at: Address; number: number } | null = null;
      try {
        wanted = readLink(text, places[0] ?? null);
      } catch {
        // Then these are words.
      }
      const isNumber = /^#?\d+$/.test(text.trim());
      // An address of elsewhere finds nothing.
      const [byNumber, byWords] = await Promise.all([
        Promise.all((wanted ? places.filter((at) => isNumber || isSame(at, wanted.at)) : []).map((at) => findOne(github, at, wanted!.number).catch(orNothing(null)))),
        wanted && !isNumber ? [] : Promise.all(hosts.map((some) => findIn(github, some, text).catch(orNothing([])))),
      ]);
      const newest = byWords.flat().sort((a, b) => b.updatedAt - a.updatedAt);
      const all = [...byNumber.flatMap((one) => one ?? []), ...newest];
      return { found: [...new Map(all.map((one) => [one.source.url, one])).values()], problem: problems[0] ?? null };
    }

    /** Asks now, and again for as long as somebody looks. A problem goes along with what there was. */
    function repeated<T extends { problem: Problem | null }>(none: T, look: () => Promise<Omit<T, 'problem'>>) {
      return (send: (value: T) => void, refuse: (error: unknown) => void) => {
        let hasEnded = false;
        let timer: NodeJS.Timeout | undefined;
        let last = none;
        let told = '';
        const go = async () => {
          try {
            last = { ...last, ...(await look()), problem: null };
          } catch (error) {
            if (!(error instanceof ProblemError)) return refuse(error);
            last = { ...last, problem: error.problem };
          }
          if (hasEnded) return;
          const text = JSON.stringify(last);
          if (text !== told) send(last);
          told = text;
          timer = setTimeout(() => void go(), last.problem && !/fewer questions/.test(last.problem.message) ? paces.again : paces.look);
        };
        void go();
        return () => {
          hasEnded = true;
          clearTimeout(timer);
        };
      };
    }

    async function checkSolved(top: string) {
      await checkFinished(top);
      if (await ask(gitIn(top), 'ls-files', '--unmerged')) throw new ProblemError('invalid', 'Two versions still clash here.', 'Solve that and tick it, or go back to before it.');
    }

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
      const folders = (await gitIn(top)('rev-parse', '--absolute-git-dir', '--git-common-dir')).trimEnd().split('\n').map((one) => resolve(top, one));
      let last = '';
      let hasEnded = false;
      const glance = new Glance(host, top);
      const tell = async () => {
        await glance.begin();
        const state = { ...(await stateOf(host, top)), saved: host.moves.saved(repositoryId), discarded: host.moves.discarded(repositoryId) };
        await glance.end(state.files.map(({ path }) => path));
        const text = JSON.stringify(state);
        if (text !== last && !hasEnded) send(state);
        last = text;
      };
      const look = looking(host, tell, () => {
        // Something else can be in the middle of a change. When the folder is gone there is nothing to wait for.
        topOf(repositoryId).then((now) => now === top && !hasEnded && setTimeout(again, 1000), refuse);
      }, (isAsked) => glance.sees(isAsked));
      const { again } = look;
      shown.add(look);
      const stops = [look.end, () => glance.close(), () => void shown.delete(look), host.moves.onSaved(again)];
      const stop = () => {
        hasEnded = true;
        for (const one of stops) one();
      };
      try {
        for (const one of new Set([top, ...folders.filter((folder) => !folder.startsWith(`${top}/`))])) stops.push(watched(one, again));
      } catch (error) {
        stop();
        throw error;
      }
      again();
      return stop;
    }

    return {
      read: async (sources, room) => {
        const all = sources.map(({ url }) => readLink(url, null));
        // All of them first, so that none is asked for when one is of elsewhere.
        await Promise.all(all.map(({ at }) => at).filter((at, index, every) => every.findIndex((one) => isSame(one, at)) === index).map((at) => oursAt(at)));
        return allAsText(await Promise.all(all.map(({ at, number }) => askOne(github, at, number))), room);
      },
      tools: (chatId) => [...pullRequests.toolsFor(chatId), ...reviews.toolsFor(chatId), ...watching.toolsFor(chatId)],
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
          await checkSolved(top);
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
        forgetSaved: ({ repositoryId }) => {
          host.moves.forgetSaved(repositoryId);
          return {};
        },
        log: async ({ repositoryId, after, branch }) => logOf(gitIn(await topOf(repositoryId)), branch, after),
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
          const commit = await ask(git, 'rev-parse', '--verify', '--quiet', ref);
          if (!commit) throw new ProblemError('not-found', `There is no branch ${branch} here any more.`);
          await host.moves.checkFree(top, branch, 'remove it again');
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
          await checkSolved(top);
          await fetch(own, gitIn, top);
          const branch = await ask(git, 'symbolic-ref', '--quiet', '--short', 'HEAD');
          const from = branch && (await upstreamOf(git, branch));
          if (!from) throw new ProblemError('invalid', branch ? `${branch} is only on this computer, so there is nothing to pull.` : 'No branch is open, so there is nothing to pull into.', branch ? 'Push it first.' : 'Switch to a branch first.');
          const before = await ask(git, 'rev-parse', 'HEAD');
          const { saved, leftOut } = await host.moves.goTo(repositoryId, from.commit, how, from.name);
          if ((await ask(git, 'rev-parse', 'HEAD')) !== before) await own.hook(top, 'post-merge', ['0']);
          return { saved, leftOut };
        }),
        giveUp: ({ repositoryId }) => change(repositoryId, 'a change in git', async (top) => {
          const git = gitIn(top);
          const at = (await git('rev-parse', '--absolute-git-dir')).trimEnd();
          const what = busyIn(at) ?? ((await ask(git, 'ls-files', '--unmerged')) ? 'clash' : null);
          if (!what) throw new ProblemError('invalid', 'Nothing is unfinished here any more.');
          if (what === 'bisect') throw new ProblemError('invalid', 'Puffin does not end a bisect.', 'Run `git bisect reset` in a terminal.');
          const { changed } = await statusOf(host, top);
          const about = { to: await backTo(git, at, what), changed: changed.flatMap(({ path, from }) => [path, ...(from ? [from] : [])]), what: `Your files from before Puffin ended a ${what}: in old as they were, in staged as they were in the index.` };
          const commits = await host.moves.goBack(top, about, async () => {
            await own.run(top, what === 'clash' ? ['reset', '--merge'] : [what === 'git am' ? 'am' : what, '--abort']).catch((error: unknown) => {
              const path = /Entry '(.+)' not uptodate/.exec(error instanceof Error ? error.message : '')?.[1];
              throw path ? new ProblemError('invalid', `You changed ${path} again after you staged it, and git does not go back then. Nothing was changed.`, 'Stage it again, or undo that last change. Then go back.') : error;
            });
          });
          return { commits };
        }),
        planPush: async ({ repositoryId }) => {
          const top = await topOf(repositoryId);
          await checkFinished(top);
          const plan = await planOf(host, top);
          return plan && shownPlan(host, top, repositoryId, plan);
        },
        push: ({ repositoryId, planId, isMeant }) => change(repositoryId, 'a push', async (top) => {
          // The number is of exactly this. After a push, or any other change, there is no such plan any more.
          const plan = await planOf(host, top);
          if (!plan || idOf(repositoryId, plan) !== planId) throw new ProblemError('too-late', 'Something changed since you saw what this push would do. Nothing was pushed.', 'Look at it again.');
          await askAboutKeys(host, [await messagesOf(host, top, plan)], isMeant);
          const { remote, target, branch, commit } = plan;
          await tools.out.send({
            thing: `push:${repositoryId}:${remote}:${target}:${commit}`, what: 'push', url: null, by: 'user',
            about: { projectId: projectOf(host.projects(), repositoryId)?.id ?? null, about: branch, commit, facts: [`It went to ${withoutPassword(plan.address)}.`] },
            find: async () => ((await own.run(top, ['ls-remote', '--quiet', remote, target])).split(/\s/)[0] === commit ? commit : null),
            go: () => doPush(own, host, top, plan).then(() => commit),
          });
          return {};
        }),
        find: ({ repositoryIds, text }) => find(repositoryIds, text),
        read: async ({ repositoryId, link, among }) => {
          const { at, number } = readLink(link, repositoryId === null ? null : await baseOf(repositoryId));
          const repositoryIds = await oursAt(at, among);
          const { source, author, isMine, at: openedAt, text, threads, notShown } = await askOne(github, at, number);
          return { source, repositoryId: repositoryIds[0], repositoryIds, author, isMine, at: openedAt, text, threads, notShown };
        },
        draftPulls: (id) => pullRequests.draft(id),
        openPulls: (given) => pullRequests.open(given),
        draftBranchPulls: ({ chatId, places }) => pullRequests.draftOf(chatId, places),
        pushToPull: (given) => during('a push', () => pullRequests.pushTo(given)),
        startReview: (given) => reviews.start(given),
        postReview: (given) => reviews.post(given),
        readChange: (id) => reviews.change(id),
        drop: (id) => (host.chats.item(id.itemId)?.kind === 'review' ? reviews : pullRequests).drop(id),
        watch: (given) => during('starting to watch a pull request', () => watching.start(given)),
        endWatch: ({ url }) => {
          watching.end(url);
          return {};
        },
        answerWatch: async (given) => {
          await watching.answer(given);
          return {};
        },
        setPulls: ({ repositoryId, ...change }) => {
          pulls.set(repositoryId, change);
          return {};
        },
        setPullsForAll: (change) => {
          pulls.setForAll(change);
          return {};
        },
        setPull: ({ url, ...change }) => {
          pulls.setOne(url, change);
          return {};
        },
        pausePulls: ({ isPaused }) => {
          pulls.pause(isPaused);
          return {};
        },
        takeBefore: (given) => {
          watching.takeBefore(given);
          return {};
        },
        setRules: ({ repositoryId, ...change }) => {
          // First, so that Puffin never approves by rules to which nobody said yes.
          if (trial.isOther(repositoryId, change)) approvals.rulesChanged(repositoryId);
          trial.setRules(repositoryId, change);
          return {};
        },
        mergePull: (given) => merges.merge(given).then(() => ({})),
        setAutoMerge: (given) => merges.auto.set(given).then(() => ({})),
        setRemoves: ({ url, removes }) => {
          ended.setRemoves(url, removes);
          return {};
        },
        removeMerged: ({ url, sides }) => ended.removeMerged(url, sides).then(() => ({})),
        readyPull: (given) => merges.ready(given).then(() => ({})),
        updatePull: (given) => merges.update(given).then(() => ({})),
        refreshPull: async ({ url }) => {
          merges.refresh(url);
          await ended.refresh(url);
          return {};
        },
        leaveMerge: ({ url, commit }) => {
          merges.leave(url, commit);
          return {};
        },
        reviewPull: ({ url }) => {
          others.now(url);
          return {};
        },
        reply: (given) => during('a reply on GitHub', () => byHand.reply(given)),
        solve: async (given) => {
          await during('solving a thread on GitHub', () => byHand.solve(given));
          pulls.lookNow();
          return {};
        },
      },
      topics: {
        state: ({ repositoryId }, send, refuse) => follow(repositoryId, send, refuse),
        account: ({ repositoryId }, send, refuse) => {
          let isOnGitHub = false; // Known before `gh` answers, or does not.
          const look = async () => {
            const at = await baseOf(repositoryId);
            isOnGitHub = isOfGitHub(at);
            return askAccount(github, at);
          };
          return repeated<Omit<TopicValue<typeof contract, 'account'>, 'isOnGitHub'>>({ repository: null, login: null, problem: null }, look)((value) => send({ ...value, isOnGitHub: isOnGitHub || value.repository !== null }), refuse);
        },
        issues: ({ repositoryId, text }, send, refuse) => repeated<TopicValue<typeof contract, 'issues'>>({ issues: [], problem: null }, async () => ({ issues: await askIssues(github, await baseOf(repositoryId), text) }))(send, refuse),
        pulls: ({ repositoryId }, send, refuse) => repeated<TopicValue<typeof contract, 'pulls'>>({ pulls: [], problem: null }, async () => ({ pulls: await askPulls(github, await baseOf(repositoryId), repositoryId) }))(send, refuse),
        watches: (_, send) => watching.follow(send),
        allPulls: (_, send) => pulls.follow(send),
        endedPulls: ({ chatId }, send) => ended.follow(chatId, send),
        trial: ({ repositoryId }, send) => trial.follow(repositoryId, send),
      },
      running: () => [...new Set([...busy].map(({ what }) => what)), ...watching.running(), ...pulls.running()],
      pullOf: (repositoryId, branch, url, first) => pullRequests.of(repositoryId, branch, url, first),
      pullsOf: (repositoryId, remote, branches) => pullRequests.ofMany(repositoryId, remote, branches),
      withOther: (chatId, to) => watching.withOther(chatId, to) || others.withOther(chatId, to),
      inProject: (projectId) => [...watching.inProject(projectId), ...pulls.inProject(projectId), ...merges.auto.inProject(projectId)],
      onProject: (projectId, change) => {
        watching.onProject(projectId, change);
        pulls.onProject(projectId, change);
        merges.auto.onProject(projectId, change);
      },
      waits: () => {
        const watched = watching.waiting(); // One sign-in is enough for both.
        return [...(watched.length ? watched : pulls.waiting()), ...pulls.forUser()];
      },
      stop: () => {
        hasStopped = true;
        tools.out.stop();
        watching.stop();
        others.stop();
        approvals.stop();
        merges.stop();
        ended.stop();
        pulls.stop();
        github.stop();
        own.stop();
      },
    };
  },
});

export const gitPlugin = gitWith({ look: 2 * 60_000, again: 15_000, pause: 3000 });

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
