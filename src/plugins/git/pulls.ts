import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentTool, BranchPulls, Contract, EngineHalf } from '../../plugin-api/index.ts';
import { ProblemError, toProblem, visible, type PullRequestItem, type Source } from '../../protocol/index.ts';
import { isNoGitHub, isOfGitHub, placesOf } from './address.ts';
import { SIGNATURE, WRITE_PULLS, writePullOf } from './contract.ts';
import { isSame, named, NotDone, type Address } from './github.ts';
import { doPush, messagesOf } from './push.ts';
import { askAboutKeys } from './sensitive.ts';
import { noRepository } from './questions.ts';
import { commitUrl, Otherwise, sourceOf, type About } from './outward.ts';
import { findItem, OnePerItem, openItem, projectOf, signed, type ItemId, type Tools } from './shared.ts';
import { ask, type Git } from './state.ts';

const LONGEST_TITLE = 200;
const LONGEST_TEXT = 60_000;
const LONGEST_TEMPLATE = 10_000;
/** In a text on GitHub nobody sees it. By this Puffin knows that the links are there. */
const LINKS = '<!-- puffin: links -->';

export const QUERIES = {
  target: `query Target($owner: String!, $name: String!, $ref: String!) { repository(owner: $owner, name: $name) { nameWithOwner isArchived defaultBranchRef { name } ref(qualifiedName: $ref) { name } } }`,
  ofBranch: `query OfBranch($owner: String!, $name: String!, $branch: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    pullRequests(last: 20, headRefName: $branch) { nodes { number url title state headRefOid headRepository { nameWithOwner } } } } }`,
  body: 'query Body($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { body } } }',
};

/** How many branches one question about pull requests is for. */
const AT_ONCE = 25;

/** How many pages of open pull requests from branches of one name are looked through for one of the user's. */
const MOST_PAGES = 10;
const FROM_BRANCH = 'nodes { number url state headRefOid baseRefName mergeCommit { oid } headRepository { nameWithOwner } }';
/** The newest last, with where the ones before them begin. */
const OPEN_FROM = `pageInfo { hasPreviousPage startCursor } ${FROM_BRANCH}`;

/**
 * For each branch under its own names: those from it, and the open ones into it. The open ones from it are asked for on their own too: forks can have many
 * pull requests from a branch of the same name, and they must not push an open one of the user's out of the newest.
 */
const ofBranches = (count: number) => {
  const all = Array.from({ length: count }, (_, at) => at);
  return `query PullsOfBranches($owner: String!, $name: String!, ${all.map((at) => `$b${at}: String!`).join(', ')}) { repository(owner: $owner, name: $name) { nameWithOwner parent { nameWithOwner }
    ${all.map((at) => `from${at}: pullRequests(last: 10, headRefName: $b${at}) { ${FROM_BRANCH} }
    open${at}: pullRequests(last: 100, states: OPEN, headRefName: $b${at}) { ${OPEN_FROM} }
    into${at}: pullRequests(last: 5, states: OPEN, baseRefName: $b${at}) { nodes { number url } }`).join('\n    ')} } }`;
};
/** The open ones from a branch before those that were seen. */
const OLDER_OPEN = `query OlderPullsOfBranch($owner: String!, $name: String!, $branch: String!, $before: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    pullRequests(last: 100, states: OPEN, headRefName: $branch, before: $before) { ${OPEN_FROM} } } }`;

interface FromBranch {
  pageInfo?: { hasPreviousPage: boolean; startCursor: string | null };
  nodes: ((Found & { baseRefName: string; mergeCommit: { oid: string } | null }) | null)[];
}

interface Part {
  repositoryId: string;
  own: Address;
  remote: string;
  at: Address;
  /** As GitHub writes it. */
  repository: string;
  branch: string;
  base: string;
  commit: string;
  /** What Puffin takes when the agent writes nothing. */
  title: string;
  text: string;
  template: string | null;
  /** For a branch as a whole: where its commits begin, and what they are. */
  from?: string;
  commits?: { count: number; subjects: string[] };
}

interface Job {
  chatId: string;
  /** The result that was accepted. */
  resultId: string;
  /** The item with the drafts. It is there when `isShown`. */
  itemId: string;
  parts: Part[];
  isShown: boolean;
  /** The message that asks the agent for the texts. An earlier version did not write it down. */
  askedBy?: string;
}

type Drafts = PullRequestItem['drafts'];
type PullNow = NonNullable<Awaited<ReturnType<NonNullable<EngineHalf<Contract>['pullOf']>>>>;
interface Found {
  number: number;
  url: string;
  title: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  headRefOid: string;
  headRepository: { nameWithOwner: string } | null;
}

/** Pull requests for work that was accepted into a new branch: the agent writes, the user decides, and Puffin pushes and opens. */
export class Pulls {
  private readonly turns = new OnePerItem();
  private readonly tools: Tools;
  constructor(tools: Tools) {
    this.tools = tools;
    // The agent was still writing when the engine ended.
    for (const { key, value } of tools.host.store.list('draft:')) {
      const job = value as Job;
      if (!tools.host.chats.get(job.chatId)) tools.host.store.write({ [key]: undefined });
      else if (!job.isShown) tools.goOn(this.show(job));
    }
  }

  private jobs = () => this.tools.host.store.list('draft:').map(({ value }) => value as Job);
  private put = (job: Job) => this.tools.host.store.write({ [`draft:${job.resultId}`]: job });

  /** The chat with the work of this pull request. Null when it was made elsewhere, or the chat is gone. */
  madeBy(url: string): string | null {
    return this.openedAt(url).find(({ chatId }) => this.tools.host.chats.get(chatId)?.removedAt === null)?.chatId ?? null;
  }

  /** The folder of the user that it was opened from, also when its chat is gone. Null when it was made elsewhere. */
  madeIn(url: string): string | null {
    return this.openedAt(url)[0]?.repositoryId ?? null;
  }

  private openedAt(url: string) {
    return this.jobs().flatMap(({ chatId, itemId }) => {
      const item = this.tools.host.chats.item(itemId);
      const draft = item?.kind === 'pull-request' ? item.drafts.find(({ opened }) => opened?.url === url) : undefined;
      return draft ? [{ chatId, repositoryId: draft.repositoryId }] : [];
    });
  }

  /** While the agent has to write one. */
  toolsFor(chatId: string): AgentTool[] {
    const job = this.jobs().find((one) => one.chatId === chatId && !one.isShown);
    // At a limit the question for it waits, and an agent that works meanwhile does not know of it.
    if (!job || this.tools.host.chats.get(chatId)?.waiting.some(({ id }) => id === job.askedBy)) return [];
    const names = job.parts.map(({ repository }) => repository);
    const issues = this.issuesOf(chatId);
    const templates = job.parts.flatMap(({ repository, template }) => (template ? [`${repository} has a template for the text. Fill it in:\n${template}`] : []));
    return [{
      name: 'propose_pull_request',
      description: [
        'Proposes the title and text of a pull request with your work, for people who did not see this chat. The user sees it, can change it, and opens it. Nothing is sent now. Call it once for each repository. Say what changes and why, how you know that it works, and what a reviewer should look at. Do not say who or what wrote it: Puffin adds that. When this chat is about an issue of the same repository and your work solves it, end with “Fixes #” and its number.',
        ...(issues.length > 1 ? [`This chat is about these issues: ${issues.map((one) => one.url).join(', ')}. Name each of them in the text: with “Fixes #” and its number, on a line of its own, when your work solves it and it is of the same repository, and otherwise as “owner/name#number” with what your work does for it.`] : []),
        ...templates,
      ].join('\n\n'),
      input: {
        title: z.string().trim().min(1).max(LONGEST_TITLE).describe('One line that says what changes.'),
        text: z.string().max(LONGEST_TEXT).describe('Markdown.'),
        ...(names.length > 1 && { repository: z.enum(names) }),
      },
      call: ({ title, text, repository = names[0]! }: { title: string; text: string; repository?: string }) => {
        const now = this.jobs().find((one) => one.itemId === job.itemId);
        if (!now || now.isShown) throw new ProblemError('too-late', 'The user has the pull request already.');
        this.put({ ...now, parts: now.parts.map((part) => (part.repository === repository ? { ...part, title: oneLine(title), text: visible(text).trim() } : part)) });
        return Promise.resolve('The user sees this proposal, and can change it. Do not repeat it in your answer. Nothing was sent.');
      },
    }];
  }

  async draft(id: ItemId) {
    const { host } = this.tools;
    const result = findItem(host, id, 'result');
    const accepted = result.repositories.flatMap((one) => (one.accepted && this.isMade(id.chatId, one.repositoryId, one.accepted) ? [{ ...one, accepted: one.accepted }] : []));
    if (!accepted.length) throw new ProblemError('invalid', 'There is no new branch to open a pull request from.', 'Accept into a new branch first.');
    const opened = accepted.flatMap(({ repositoryId, accepted: { branch } }) => this.openedFrom(id.chatId, repositoryId, branch).filter(({ item }) => this.jobs().find(({ itemId }) => itemId === item)?.resultId !== result.id).map(() => branch));
    if (opened.length) throw new ProblemError('already-answered', `${opened.join(' and ')} has a pull request already.`, 'Push this work to that one.');
    return this.turns.run(result.id, async () => {
      const before = this.jobs().find(({ resultId }) => resultId === result.id);
      const shown = before && host.chats.item(before.itemId);
      if (before && (!before.isShown || (shown?.kind === 'pull-request' && shown.state === 'open'))) return {};
      if (shown?.kind === 'pull-request' && shown.state === 'done') throw new ProblemError('already-answered', 'The pull request of this work is open already.');
      const parts: Part[] = [];
      for (const { repositoryId, accepted: { branch } } of accepted) await this.checkHasNone(id.chatId, repositoryId, branch);
      for (const { repositoryId, accepted: { commit, branch }, message } of accepted) parts.push(await this.partFor(id.chatId, repositoryId, commit, branch, message));
      return this.write(id.chatId, result.id, parts, before, parts.length > 1 ? WRITE_PULLS.many : WRITE_PULLS.one);
    });
  }

  /** For all that is on a branch of the chat now, also when the chat went on elsewhere. */
  async draftOf(chatId: string, places: { repositoryId: string; branch: string }[]) {
    const { host, topOf } = this.tools;
    const chat = host.chats.get(chatId);
    if (!chat) throw new ProblemError('not-found', 'This chat does not exist any more.');
    if (new Set(places.map(({ repositoryId }) => repositoryId)).size < places.length) throw new ProblemError('invalid', 'Choose one branch in each repository.');
    const key = `branches:${chatId}:${places.map(({ repositoryId, branch }) => `${repositoryId}:${branch}`).sort().join(',')}`;
    return this.turns.run(key, async () => {
      const before = this.jobs().find(({ resultId }) => resultId === key);
      const shown = before && host.chats.item(before.itemId);
      if (before && (!before.isShown || (shown?.kind === 'pull-request' && shown.state === 'open'))) return {};
      const parts: Part[] = [];
      for (const { repositoryId, branch } of places) {
        if (!this.branchesOf(chatId, repositoryId).some(({ name }) => name === branch)) throw new ProblemError('not-found', `${visible(branch)} is not a branch of this chat.`);
        await this.checkHasNone(chatId, repositoryId, branch);
        const top = await topOf(repositoryId);
        const git: Git = (...args) => host.git(top, args);
        const commit = await ask(git, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`);
        if (!commit) throw new ProblemError('not-found', `The branch ${branch} is not there any more.`);
        const message = await git('log', '-1', '--format=%B', commit);
        const part = await this.partFor(chatId, repositoryId, commit, branch, message);
        const at = await this.baseIn(git, part);
        if (!at) throw new ProblemError('not-found', `Puffin does not know the branch ${part.base} on this computer, so it cannot say what would go in.`, 'Fetch first.');
        const range = [commit, `^${at}`];
        const [count, subjects] = await Promise.all([git('rev-list', '--count', ...range), git('log', '--format=%s', '--max-count=20', ...range)]);
        if (!Number(count)) throw new ProblemError('no-commits', `${branch} has nothing that ${part.base} does not have.`);
        parts.push({ ...part, from: at, commits: { count: Number(count), subjects: subjects.split('\n').filter(Boolean).map((one) => visible(one)) } });
      }
      return this.write(chatId, key, parts, before, writePullOf(parts.map((part) => ({ ...part, from: part.from! }))));
    });
  }

  /** Before the agent writes one: somebody can have opened one on GitHub, or with `gh`. */
  private async checkHasNone(chatId: string, repositoryId: string, branch: string) {
    const now = await this.of(repositoryId, branch, undefined, this.branchesOf(chatId, repositoryId).find(({ name }) => name === branch)?.first);
    if (now?.state === 'open') throw new ProblemError('already-answered', `Pull request ${now.number} of ${branch} is open already.`, `Push this work to pull request ${now.number}.`);
    if (now?.state === 'merged') throw new ProblemError('too-late', `Pull request ${now.number} of ${branch} is merged already.`, 'Put new work on the default branch, then accept it into a new branch.');
  }

  /** Where the commits of a pull request begin. */
  private async baseIn(git: Git, { base, commit, remote }: Part) {
    for (const name of [`refs/remotes/${remote}/${base}`, `refs/heads/${base}`]) if (await ask(git, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`)) return ask(git, 'merge-base', name, commit);
    return null;
  }

  /** The agent begins, and the item follows. */
  private write(chatId: string, resultId: string, parts: Part[], before: Job | undefined, text: string) {
    const { host } = this.tools;
    // Two can only wait together at the limit of the chat. In one turn nobody could tell for which of them a text is.
    if (this.jobs().some((one) => one.chatId === chatId && one.resultId !== resultId && !one.isShown)) throw new ProblemError('busy', 'The agent still has to write another pull request of this chat.', 'Wait for that one, or take back its message.');
    const job: Job = { chatId, resultId, itemId: randomUUID(), parts, isShown: false, askedBy: randomUUID() };
    this.put(job);
    try {
      host.chats.ask(chatId, text, job.askedBy);
    } catch (error) {
      host.store.write({ [`draft:${resultId}`]: before });
      throw error;
    }
    this.tools.goOn(this.show(job));
    return {};
  }

  private async partFor(chatId: string, repositoryId: string, commit: string, branch: string, message: string): Promise<Part> {
    const { host, github, topOf } = this.tools;
    const top = await topOf(repositoryId);
    const git: Git = (...args) => host.git(top, args);
    const { own, base: { address: at } } = await placesOf(host, top);
    // One that was merged into another is done with, so what it went into comes in its place.
    const known = this.branchesOf(chatId, repositoryId);
    const baseOf = (name: string | null | undefined) => known.find((one) => one.name === name);
    let from = baseOf(branch)?.base;
    for (let below = baseOf(from), left = known.length; below?.pull?.wasMerged && left > 0; below = baseOf(from), left--) from = below.base;
    const { repository } = await github.ask<{ repository: { nameWithOwner: string; isArchived: boolean; defaultBranchRef: { name: string } | null; ref: { name: string } | null } | null }>(at, QUERIES.target, { owner: at.owner, name: at.name, ref: `refs/heads/${from ?? ''}` });
    if (!repository) throw noRepository(at);
    if (repository.isArchived) throw new ProblemError('invalid', `${repository.nameWithOwner} is archived on GitHub, so it takes no pull requests.`);
    const base = repository.ref && from && from !== branch ? from : repository.defaultBranchRef?.name;
    if (!base) throw new ProblemError('no-commits', `${repository.nameWithOwner} has no branch on GitHub yet.`, 'Push the main branch first.');
    const [title, ...rest] = message.trim().split('\n');
    return { repositoryId, own: own.address, remote: own.remote, at, repository: repository.nameWithOwner, branch, base, commit, title: oneLine(title || branch).slice(0, LONGEST_TITLE), text: rest.join('\n').trim(), template: await templateIn(git, commit) };
  }

  private issuesOf = (chatId: string) => this.tools.host.chats.linked(chatId).filter(({ kind }) => kind === 'issue');

  /** After the agent wrote them, or did not. */
  private async show({ chatId, resultId, itemId, askedBy }: Job) {
    const { host } = this.tools;
    await host.chats.afterTurn(chatId, askedBy);
    const job = this.jobs().find((one) => one.resultId === resultId && one.itemId === itemId);
    if (!job) return;
    // The user took the question back before the agent had it.
    if (askedBy && host.chats.tookBack(askedBy)) return host.store.write({ [`draft:${resultId}`]: undefined });
    const issues = this.issuesOf(chatId);
    host.chats.addItem(chatId, {
      kind: 'pull-request', problem: null, state: 'open',
      drafts: job.parts.map(({ repositoryId, repository, branch, base, title, text, commits }) => ({ repositoryId, repository, branch, base, ...(commits && { commits }), title, text: signed(withIssues(text, repository, issues), SIGNATURE), opened: null })),
    }, itemId);
    this.put({ ...job, isShown: true });
  }

  open({ drafts, isMeant, ...id }: ItemId & { drafts: { repositoryId: string; title: string; text: string; isDraft: boolean }[]; isMeant?: boolean }) {
    const { host, during } = this.tools;
    return this.turns.run(id.itemId, () => during('opening a pull request', async () => {
      openItem(host, id, 'pull-request');
      const job = this.jobs().find(({ itemId }) => itemId === id.itemId);
      if (!job) throw new ProblemError('not-found', 'Puffin does not know any more where this belongs.', 'Open it with `gh pr create` in a terminal.');
      const change = (next: (drafts: Drafts) => Drafts) => host.chats.changeItem(id.itemId, { drafts: next(openItem(host, id, 'pull-request').drafts), problem: null });
      // What the user wrote stays, also when it cannot go now.
      change((all) => all.map((one) => ({ ...one, ...(!one.opened && pick(drafts.find(({ repositoryId }) => repositoryId === one.repositoryId))) })));
      try {
        // Of all of them, before the first one goes.
        const messages = await Promise.all(job.parts.filter((part) => drafts.some(({ repositoryId }) => repositoryId === part.repositoryId)).map((part) => this.messagesOf(part)));
        await askAboutKeys(host, [...drafts.flatMap(({ title, text }) => [title, text]), ...messages], isMeant);
        const waiting = drafts.filter(({ repositoryId }) => !openItem(host, id, 'pull-request').drafts.find((one) => one.repositoryId === repositoryId)?.opened);
        // One can be there by now. Of all of them, before the first one goes.
        if (waiting.length > 1) for (const { repositoryId } of waiting) {
          const part = job.parts.find((one) => one.repositoryId === repositoryId);
          if (part && !this.tools.out.hasTried(errandOf(id, repositoryId))) this.checkFree(part, await this.find(part));
        }
        let isOtherwise = false;
        for (const { repositoryId, title, text, isDraft } of drafts) {
          const part = job.parts.find((one) => one.repositoryId === repositoryId);
          const now = openItem(host, id, 'pull-request').drafts.find((one) => one.repositoryId === repositoryId);
          if (!part || !now || now.opened) continue;
          const words = { title, body: text, draft: isDraft };
          const errand = errandOf(id, repositoryId);
          // Open since an earlier try, of which nobody knew whether it came.
          const isChanged = this.tools.out.hadOthers(errand, JSON.stringify(words));
          const { number, url, title: name, isNew } = await this.openOne(part, words, errand, id.chatId);
          if (isChanged && !isNew) isOtherwise = true;
          change((all) => all.map((one) => (one.repositoryId === repositoryId ? { ...one, opened: { kind: 'pull-request', url, repository: part.repository, number, title: oneLine(name) } } : one)));
        }
        const all = openItem(host, id, 'pull-request').drafts;
        if (!all.every(({ opened }) => opened)) return {};
        if (all.length > 1) for (const part of job.parts) await this.link(part, all, id.chatId);
        host.chats.changeItem(id.itemId, { state: 'done', ...(isOtherwise && { problem: new Otherwise('open', null).problem }) });
      } catch (error) {
        if (!(error instanceof ProblemError)) throw error;
        host.chats.changeItem(id.itemId, { problem: toProblem(error) });
      }
      return {};
    }));
  }

  /** Of the commits that go along. One that is gone cannot go: the push says so. */
  private async messagesOf(part: Part) {
    const { host, topOf } = this.tools;
    const top = await topOf(part.repositoryId);
    return (await ask((...args) => host.git(top, args), 'cat-file', '-e', `${part.commit}^{commit}`)) === null ? '' : messagesOf(host, top, { ...part, known: null });
  }

  /** The user would open one with their own title and text, and there is one that somebody made elsewhere: then nothing goes, and they can send the work to that one. */
  private checkFree(part: Part, there: Found | null) {
    if (!there) return;
    this.seen(part, there);
    const { number, headRefOid: head } = there;
    const state = stateIn(there);
    const what = `Pull request ${number} of ${part.branch}`;
    if (state !== 'open') throw new ProblemError('already-answered', `${what} has this work already, and is ${state}. Nothing was sent.`, state === 'closed' ? 'Open it again on GitHub.' : 'Put new work on the default branch, then accept it into a new branch.');
    throw new ProblemError('already-answered', `${what} is open already. Nothing was sent, and it does not have the title and text from here.`, head === part.commit ? 'It has this work already. Change its title and text on GitHub.' : `Push this work to pull request ${number}.`);
  }

  /** The chats with this branch show it from here on. */
  private seen = ({ repositoryId, branch }: Part, there: Found) =>
    this.tools.host.pullsSeen(repositoryId, [{ branch, number: there.number, url: there.url, state: stateIn(there), head: there.headRefOid }]);

  private branchesOf = (chatId: string, repositoryId: string) => this.tools.host.chats.get(chatId)?.repositories.find((one) => one.repositoryId === repositoryId)?.branches ?? [];

  /** Whether the chat made this branch, also in an earlier result. */
  private isMade = (chatId: string, repositoryId: string, { branch, isNewBranch }: { branch: string; isNewBranch?: boolean }) => isNewBranch || this.branchesOf(chatId, repositoryId).some(({ name }) => name === branch);

  private openedFrom(chatId: string, repositoryId: string, branch: string) {
    return this.jobs().flatMap(({ chatId: of, itemId }) => {
      const item = of === chatId ? this.tools.host.chats.item(itemId) : undefined;
      return item?.kind === 'pull-request' && item.drafts.some((one) => one.repositoryId === repositoryId && one.branch === branch && one.opened) ? [{ item: itemId }] : [];
    });
  }

  /** For a list of old branches of the remote `remote` of the user. */
  async ofMany(repositoryId: string, remote: string, branches: string[]): Promise<BranchPulls[] | null> {
    const { host, github, topOf } = this.tools;
    const top = await topOf(repositoryId);
    // A branch is removed where a push goes, which is what `placesOf` calls the user's own.
    const places = await placesOf(host, top).catch((error: unknown) => {
      if (error instanceof ProblemError) return null; // Not on GitHub, or without a remote.
      throw error;
    });
    if (places?.own.remote !== remote) return null;
    const own = places.own.address;
    const base = places.base.address;
    const found = new Map<string, BranchPulls>(branches.map((branch) => [branch, { branch, from: [], into: [] }]));
    interface Asked {
      repository: ({ nameWithOwner: string; parent: { nameWithOwner: string } | null } & Record<string, FromBranch>) | null;
    }
    const keep = (one: BranchPulls, pulls: FromBranch['nodes'], from: string) => {
      for (const pull of pulls) {
        if (pull?.headRepository?.nameWithOwner.toLowerCase() !== from.toLowerCase() || one.from.some(({ url }) => url === pull.url)) continue;
        one.from.push({ number: pull.number, url: pull.url, state: stateIn(pull), head: pull.headRefOid, base: pull.baseRefName, merge: pull.mergeCommit?.oid ?? null });
      }
    };
    // Those of the same name from forks can fill a page, so it goes back until one of the user's own is there.
    const seekOpen = async (at: Address, one: BranchPulls, page: FromBranch, from: string) => {
      let { pageInfo } = page;
      for (let pages = 1; pageInfo?.hasPreviousPage && !one.from.some(({ state }) => state === 'open'); pages++) {
        if (pages === MOST_PAGES) {
          one.isCut = true;
          return;
        }
        const { repository } = await github.ask<{ repository: { pullRequests: FromBranch } | null }>(at, OLDER_OPEN, { owner: at.owner, name: at.name, branch: one.branch, before: pageInfo.startCursor }, true);
        if (!repository) throw noRepository(at);
        keep(one, repository.pullRequests.nodes, from);
        ({ pageInfo } = repository.pullRequests);
      }
    };
    let answered = false;
    try {
      // Where the pull requests from a branch are: in the original of a fork. Those into it are in the repository that has the branch.
      // The list can grow: a fork names its original, also when no remote of the user does. A pull request never goes from one GitHub to
      // another, and the names of the user's branches are not for another one to read.
      const asked = isSame(own, base) || base.host !== own.host ? [own] : [base, own];
      for (const at of asked) {
        for (let first = 0; first < branches.length; first += AT_ONCE) {
          const some = branches.slice(first, first + AT_ONCE);
          const { repository } = await github.ask<Asked>(at, ofBranches(some.length), { owner: at.owner, name: at.name, ...Object.fromEntries(some.map((branch, index) => [`b${index}`, branch])) }, true);
          if (!repository) throw noRepository(at);
          answered = true;
          if (isSame(own, at) && repository.parent) {
            const [owner = '', name = ''] = repository.parent.nameWithOwner.split('/');
            const original = { host: own.host, owner, name };
            if (!asked.some((one) => isSame(one, original))) asked.push(original);
          }
          const from = isSame(own, at) ? repository.nameWithOwner : named(own);
          for (const [index, branch] of some.entries()) {
            const one = found.get(branch)!;
            keep(one, [...repository[`from${index}`]!.nodes, ...repository[`open${index}`]!.nodes], from);
            await seekOpen(at, one, repository[`open${index}`]!, from);
            if (isSame(own, at)) one.into.push(...(repository[`into${index}`]!.nodes as ({ number: number; url: string } | null)[]).flatMap((pull) => (pull ? [{ number: pull.number, url: pull.url }] : [])));
          }
        }
      }
    } catch (error) {
      // A GitHub of a company can have any name, and `gh` can be signed out of it. Only a computer that answers otherwise has no pull requests
      // to lose, and not one that gave an answer before, or turned a login away.
      const isTurnedAway = error instanceof NotDone && (error.status === 401 || error.status === 403);
      if (!answered && !isTurnedAway && !isOfGitHub(own) && (await isNoGitHub(own.host))) return null;
      throw error;
    }
    for (const { from } of found.values()) from.sort((a, b) => a.number - b.number);
    return [...found.values()];
  }

  /** The pull request of a branch: the open one, the one that the chat knows, or the last one that ended with work of this branch. */
  async of(repositoryId: string, branch: string, url: string | undefined, first: string | undefined): Promise<PullNow | null> {
    const { host, topOf } = this.tools;
    const top = await topOf(repositoryId);
    const git: Git = (...args) => host.git(top, args);
    const places = await placesOf(host, top).catch((error: unknown) => {
      if (error instanceof ProblemError) return null; // Not on GitHub, or without a remote.
      throw error;
    });
    if (!places) return null;
    const { own, base } = places;
    // Another GitHub than the one of the branch has no pull request from it, and is not told its name.
    const at = base.address.host === own.address.host ? base.address : own.address;
    const all = await this.allOf({ own: own.address, at, branch });
    const shown = (one: Found): PullNow => ({ number: one.number, url: one.url, state: stateIn(one), remote: own.remote }); // `allOf` has only those that come from there.
    const known = all.find((one) => one.state === 'OPEN') ?? all.find((one) => one.url === url);
    if (known) return shown(known);
    // An old one with the same name can be about something else. After its merge every newer branch has its commits.
    const isAbout = ({ headRefOid: head }: Found) => (first ? ask(git, 'merge-base', '--is-ancestor', first, head) : ask(git, 'merge-base', '--is-ancestor', head, `refs/heads/${branch}`));
    for (const one of all.toReversed()) if ((await isAbout(one)) !== null) return shown(one);
    return null;
  }

  /** Sends the commits to the pull request that the user saw, after their click. */
  pushTo({ chatId, turnId, itemId, branch: asked, repositoryId, url, commit, count, isMeant }: { chatId: string; turnId?: string; itemId?: string; branch?: string; repositoryId: string; url: string; commit: string; count: number; isMeant?: boolean }) {
    const { host, own: ownGit, topOf } = this.tools;
    return this.turns.run(`${repositoryId}:${url}`, async () => {
      const top = await topOf(repositoryId);
      const branch = turnId && itemId ? this.acceptedOn({ chatId, turnId, itemId }, repositoryId, commit) : await this.lastOf(chatId, repositoryId, top, asked, commit);
      const { own, base } = await placesOf(host, top);
      const pull = (await this.allOf({ own: own.address, at: base.address, branch })).find((one) => one.url === url);
      if (!pull) throw new ProblemError('not-found', `This pull request does not come from ${branch}. Nothing was sent.`, 'Look at the branches of this chat again.');
      if (pull.state !== 'OPEN') throw new ProblemError('too-late', `Pull request ${pull.number} is ${pull.state === 'MERGED' ? 'merged' : 'closed'} by now. Nothing was sent.`, pull.state === 'MERGED' ? 'Put this work on the default branch, then accept it into a new branch.' : 'Open it again on GitHub first.');
      const { remote } = own;
      const git: Git = (...args) => host.git(top, args);
      const target = `refs/heads/${branch}`;
      const tip = async () => (await ownGit.run(top, ['ls-remote', '--quiet', remote, target])).split(/\s/)[0] || null;
      const part = { own: own.address, branch, commit };
      await host.inTurn(repositoryId, async () => {
        const there = await tip();
        if (there === commit) return this.tools.out.isThere(pushOf(part));
        if (!there) throw new ProblemError('not-found', `The remote has no branch ${branch} any more. Nothing was sent.`, 'Look at the pull request on GitHub.');
        const isOlder = (await ask(git, 'cat-file', '-e', `${there}^{commit}`)) !== null && (await ask(git, 'merge-base', '--is-ancestor', there, commit)) !== null;
        if (!isOlder) throw new ProblemError('diverged', `Somebody pushed to pull request ${pull.number} since. Nothing was sent.`, `Bring them together with \`git pull\` on ${branch}, then push again.`);
        const now = Number(await git('rev-list', '--count', commit, `^${there}`));
        if (now !== count) throw new ProblemError('too-late', `This would send ${now} ${now === 1 ? 'commit' : 'commits'}, and not the ${count} that you saw. Nothing was sent.`, 'Look at the branches of this chat again.');
        await askAboutKeys(host, [await messagesOf(host, top, { commit, known: there, remote })], isMeant);
        await this.tools.out.send({
          thing: pushOf(part), what: 'push', url: null, by: 'yes',
          about: { ...this.aboutOf({ repositoryId, repository: named(base.address) }, chatId), about: branch, commit, url: commitUrl(own.address, commit), facts: ['You sent it to the pull request in the chat.', `It went to pull request ${pull.number} of ${named(base.address)}.`] },
          find: async () => ((await tip()) === commit ? commit : null),
          go: async () => {
            await doPush(ownGit, host, top, { remote, address: '', branch, commit, target, tracking: `refs/remotes/${remote}/${branch}`, known: there });
            return commit;
          },
        });
      });
      return {};
    });
  }

  /** The branch of this work. */
  private acceptedOn(id: ItemId, repositoryId: string, commit: string): string {
    const accepted = findItem(this.tools.host, id, 'result').repositories.find((one) => one.repositoryId === repositoryId)?.accepted;
    if (!accepted || accepted.commit !== commit) throw new ProblemError('invalid', 'This is not the work that was accepted. Nothing was sent.', 'Look at the result again.');
    return accepted.branch;
  }

  /** The user, or another chat, made the last commit there. */
  private async lastOf(chatId: string, repositoryId: string, top: string, branch: string | undefined, commit: string): Promise<string> {
    if (!branch || !this.branchesOf(chatId, repositoryId).some(({ name }) => name === branch)) throw new ProblemError('not-found', `${branch ? visible(branch) : 'This'} is not a branch of this chat. Nothing was sent.`);
    if ((await ask((...args) => this.tools.host.git(top, args), 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)) !== commit) throw new ProblemError('too-late', `${branch} has another last commit by now than the one that you saw. Nothing was sent.`, 'Look at the branches of this chat again.');
    return branch;
  }

  /** What is there already, also from before a break, is not made again. */
  private async openOne(part: Part, texts: { title: string; body: string; draft: boolean }, id: string, chatId: string): Promise<Pick<Found, 'number' | 'url' | 'title'> & { isNew?: boolean }> {
    const { github, host, topOf, out } = this.tools;
    const top = await topOf(part.repositoryId);
    const { own, base } = await placesOf(host, top);
    if (!isSame(own.address, part.own) || !isSame(base.address, part.at)) throw new ProblemError('too-late', `This repository belongs to another address now than when the pull request was written. Nothing was sent for ${part.repository}.`, 'Put the remote back, or open it with `gh pr create` in a terminal.');
    const before = await this.find(part);
    const isOurs = out.hasTried(id);
    if (!isOurs) this.checkFree(part, before);
    const shown = ({ url, number }: Pick<Found, 'url' | 'number'>) => ({ url, source: sourceOf({ url, repository: part.repository, number }) });
    if (before) out.isThere(id, shown(before));
    // Of exactly this work. It can be merged by now, and its branch gone, so it is not pushed again.
    if (before?.headRefOid === part.commit) {
      out.isThere(pushOf(part));
      return before;
    }
    await this.push(top, { ...part, remote: own.remote }, chatId);
    if (before) return before;
    const isFork = !isSame(part.own, part.at);
    return out.send<Pick<Found, 'number' | 'url' | 'title'> & { isNew?: boolean }>({
      id, what: 'open', url: null, by: 'yes', about: this.aboutOf(part, chatId), shown, find: () => this.find(part), words: JSON.stringify(texts),
      go: async (ticket) => {
        const { number, html_url: url, title } = await github.send<{ number: number; html_url: string; title: string }>(ticket, part.at, 'POST', `repos/${named(part.at)}/pulls`, { ...texts, head: isFork ? `${part.own.owner}:${part.branch}` : part.branch, base: part.base });
        return { number, url, title, isNew: true };
      },
    }).catch(async (error: unknown) => {
      // GitHub refuses a second one for the same branch, so it can be there after all.
      const made = error instanceof NotDone && error.status === 422 && (await this.find(part).catch(() => null));
      if (made && !isOurs) {
        this.seen(part, made);
        // It comes from this branch, so it got the commits of the push right before this.
        throw new ProblemError('already-answered', `Somebody just opened pull request ${made.number} from ${part.branch}. Your commits are in it, and your title and text are not.`, 'Change its title and text on GitHub.');
      }
      if (made) {
        out.isThere(id, shown(made));
        return made;
      }
      throw error;
    });
  }

  private aboutOf = ({ repositoryId, repository }: Pick<Part, 'repositoryId' | 'repository'>, chatId: string): About => ({
    projectId: this.tools.host.chats.get(chatId)?.projectId ?? projectOf(this.tools.host.projects(), repositoryId)?.id ?? null, chatId, about: repository, facts: [YES],
  });

  /** The commit that was accepted, and nothing that came on that branch later. */
  private async push(top: string, part: Part, chatId: string) {
    const { repositoryId, remote, branch, commit, repository } = part;
    const { host, own, out } = this.tools;
    const git: Git = (...args) => host.git(top, args);
    const target = `refs/heads/${branch}`;
    await host.inTurn(repositoryId, async () => {
      const tip = async () => (await own.run(top, ['ls-remote', '--quiet', remote, target])).split(/\s/)[0] || null;
      const there = await tip();
      if (there === commit) return out.isThere(pushOf(part));
      if (there) {
        if ((await ask(git, 'merge-base', '--is-ancestor', commit, there)) !== null) return out.isThere(pushOf(part));
        // It was pushed before, and this only adds to it.
        if ((await ask(git, 'merge-base', '--is-ancestor', there, commit)) === null) throw new ProblemError('diverged', `GitHub has a branch ${branch} already, with other work. Nothing was sent for ${repository}.`, 'Rename or remove that branch on GitHub, then try again.');
      }
      if ((await ask(git, 'cat-file', '-e', `${commit}^{commit}`)) === null) throw new ProblemError('not-found', `The commit of ${branch} is not in your repository any more.`);
      await out.send({
        thing: pushOf(part), what: 'push', url: null, by: 'yes',
        about: { ...this.aboutOf(part, chatId), about: branch, commit, url: commitUrl(part.own, commit), facts: [YES, `It went to ${named(part.own)}.`] }, find: async () => ((await tip()) === commit ? commit : null),
        go: async () => {
          await doPush(own, host, top, { remote, address: '', branch, commit, target, tracking: `refs/remotes/${remote}/${branch}`, known: there });
          return commit;
        },
      });
    });
  }

  /** One from a fork can have a branch with the same name. An old one with the same name has other commits. */
  private async find(part: Part): Promise<Found | null> {
    const all = await this.allOf(part);
    return all.find(({ state }) => state === 'OPEN') ?? all.find(({ headRefOid }) => headRefOid === part.commit) ?? null;
  }

  /** The last ones that come from this branch, the oldest first. */
  private async allOf(part: Pick<Part, 'own' | 'at' | 'branch'>): Promise<Found[]> {
    const { github } = this.tools;
    const { repository } = await github.ask<{ repository: { nameWithOwner: string; pullRequests: { nodes: (Found | null)[] } } | null }>(part.at, QUERIES.ofBranch, { owner: part.at.owner, name: part.at.name, branch: part.branch });
    if (!repository) throw noRepository(part.at);
    const from = isSame(part.own, part.at) ? repository.nameWithOwner : named(part.own);
    return repository.pullRequests.nodes.filter((one): one is Found => one?.headRepository?.nameWithOwner.toLowerCase() === from.toLowerCase());
  }

  /** Each names the others. Once: what is there says so itself. */
  private async link(part: Part, all: Drafts, chatId: string) {
    const { github, out } = this.tools;
    const { number, url } = all.find(({ repositoryId }) => repositoryId === part.repositoryId)!.opened!;
    const bodyNow = async () => (await github.ask<{ repository: { pullRequest: { body: string } | null } | null }>(part.at, QUERIES.body, { owner: part.at.owner, name: part.at.name, number })).repository?.pullRequest?.body;
    const body = await bodyNow();
    if (body?.includes(LINKS)) out.isThere(`link:${url}`);
    if (body === undefined || body.includes(LINKS)) return;
    const others = all.filter(({ repositoryId }) => repositoryId !== part.repositoryId).map(({ opened }) => `- ${opened!.url}`).join('\n');
    const isSigned = body.trimEnd().endsWith(SIGNATURE);
    const text = isSigned ? body.trimEnd().slice(0, -SIGNATURE.length).trimEnd() : body.trimEnd();
    const next = signed([text, `${LINKS}\nBelongs together with:\n${others}`].filter(Boolean).join('\n\n'), isSigned ? SIGNATURE : '');
    await out.send({
      thing: `link:${url}`, what: 'link', url, by: 'yes', about: { ...this.aboutOf(part, chatId), url, source: sourceOf({ url, repository: part.repository, number }) }, find: async () => ((await bodyNow())?.includes(LINKS) ? true : null),
      go: (ticket) => github.send(ticket, part.at, 'PATCH', `repos/${named(part.at)}/pulls/${number}`, { body: next }).then(() => true),
    });
  }

  drop(id: ItemId) {
    return this.turns.run(id.itemId, () => {
      openItem(this.tools.host, id, 'pull-request');
      this.tools.host.chats.changeItem(id.itemId, { state: 'dropped', problem: null });
      return Promise.resolve({});
    });
  }
}

const errandOf = ({ itemId }: ItemId, repositoryId: string) => `open:${itemId}:${repositoryId}`;
const stateIn = ({ state }: Found): PullNow['state'] => (state === 'OPEN' ? 'open' : state === 'MERGED' ? 'merged' : 'closed');
const YES = 'You opened the pull request in the chat.';
const pushOf = ({ own, branch, commit }: Pick<Part, 'own' | 'branch' | 'commit'>) => `push:${own.host}/${named(own)}:${branch}:${commit}`;
const oneLine = (text: string) => visible(text.replace(/\s+/g, ' ').trim());
const pick = (one: { title: string; text: string } | undefined) => one && { title: one.title, text: one.text };

/** The text that the repository wants to be filled in, where GitHub looks for it. */
/** With the issues that the chat is about and that the agent did not name. Not as solved: nobody said so. */
function withIssues(text: string, repository: string, issues: Source[]): string {
  const left = issues.flatMap(({ repository: other, number, url }) => {
    const isSame = other.toLowerCase() === repository.toLowerCase();
    const name = `${isSame ? '' : other}#${number}`;
    const after = (words: string) => new RegExp(`(^|[^\\w/])${words.replace(/[.]/g, '\\.')}(?!\\d)`, 'i');
    const isNamed = after(name).test(text) || after(`${other}#${number}`).test(text) || after(url).test(text);
    return isNamed ? [] : [name];
  });
  return left.length ? [text, `About ${new Intl.ListFormat('en-GB').format(left)}.`].filter(Boolean).join('\n\n') : text;
}

async function templateIn(git: Git, commit: string): Promise<string | null> {
  const names = (await ask(git, 'ls-tree', '-z', '--name-only', commit, './', '.github/', 'docs/'))?.split('\0') ?? [];
  const found = names.find((name) => /^(\.github\/|docs\/)?pull_request_template\.(md|txt)$/i.test(name));
  const text = found && (await ask(git, 'cat-file', 'blob', `${commit}:${found}`));
  return text ? visible(text).slice(0, LONGEST_TEMPLATE) : null;
}
