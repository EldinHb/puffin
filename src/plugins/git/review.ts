import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { AgentTool } from '../../plugin-api/index.ts';
import { ProblemError, toProblem, visible, type ReviewItem, type Source } from '../../protocol/index.ts';
import { placesOf } from './address.ts';
import { SIGNATURE } from './contract.ts';
import { linesIn, type Line } from './diff-lines.ts';
import { named, NotDone, type Address } from './github.ts';
import { askOne, asText, noRepository } from './questions.ts';
import { OnePerItem, openItem, signed, type ItemId, type Tools } from './shared.ts';
import { ask, type Git } from './state.ts';

const MOST_COMMENTS = 50;
const LONGEST = 10_000;
const LONGEST_CODE = 300;
const MOST_NAMED = 10;

export const REVIEW_QUERIES = {
  reviews: `query Reviews($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviews(last: 100) { nodes { url body viewerDidAuthor } } } } }`,
};

interface Record {
  repositoryId: string;
  at: Address;
  source: Source;
  commit: string;
  base: string;
  /** What the agent said last, until the user sees it. */
  proposed: { itemId: string; text: string; comments: ReviewItem['comments'] } | null;
  /** The item that the user has now. */
  itemId: string | null;
}

const EVENTS = { comment: 'COMMENT', approve: 'APPROVE', 'ask-changes': 'REQUEST_CHANGES' } as const;

/** Reviews of the pull requests of others: the agent proposes, the user chooses, and Puffin posts it as one. */
export class Reviews {
  private readonly turns = new OnePerItem();
  /** The chats of which the end of the turn is awaited. */
  private readonly waiting = new Set<string>();
  private readonly tools: Tools;
  constructor(tools: Tools) {
    this.tools = tools;
    for (const { key, value } of tools.host.store.list('review:')) {
      const chatId = key.slice('review:'.length);
      if (!tools.host.chats.get(chatId)) tools.host.store.write({ [key]: undefined });
      else if ((value as Record).proposed) this.showLater(chatId);
    }
  }

  private of = (chatId: string) => this.tools.host.store.get(`review:${chatId}`) as Record | undefined;
  private put = (chatId: string, record: Record) => this.tools.host.store.write({ [`review:${chatId}`]: record });

  async start({ repositoryId, number, ...chat }: { repositoryId: string; number: number; projectId: string; agentId: string; modelId: string; effortId: string | null }) {
    const { host, github, own, topOf, during } = this.tools;
    return during('fetching a pull request', async () => {
      const top = await topOf(repositoryId);
      const git: Git = (...args) => host.git(top, args);
      const { base: { remote, address: at } } = await placesOf(host, top);
      const read = await askOne(github, at, number);
      const { source, pull } = read;
      if (!pull) throw new ProblemError('invalid', `${number} is an issue, and not a pull request.`);
      if (pull.state !== 'OPEN') throw new ProblemError('invalid', `This pull request is ${pull.state === 'MERGED' ? 'merged' : 'closed'} already.`);
      const refs = ['head', 'base'].map((name) => `refs/puffin/pulls/${number}/${name}`);
      const [commit, tip] = await host.inTurn(repositoryId, async () => {
        await own.run(top, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', remote, `+refs/pull/${number}/head:${refs[0]!}`, `+refs/heads/${pull.base}:${refs[1]!}`]);
        return (await git('rev-parse', ...refs.map((ref) => `${ref}^{commit}`))).trim().split('\n');
      });
      const base = await ask(git, 'merge-base', tip!, commit!);
      if (!base) throw new ProblemError('invalid', `This pull request has no history in common with ${pull.base}, or this repository has only a part of it.`, 'Run `git fetch --unshallow` in a terminal when it was cloned in part.');
      const chatId = await host.chats.start({ ...chat, repositories: [{ repositoryId, access: 'read' }], text: `Review pull request ${number}`, source }, { said: asText(read), ofOthers: { commit: commit!, base } });
      this.put(chatId, { repositoryId, at, source, commit: commit!, base, proposed: null, itemId: null });
      // The chat keeps the commit itself once it has its copy.
      this.tools.goOn(host.chats.afterTurn(chatId).then(async () => {
        if (host.chats.get(chatId)?.repositories[0]?.worktree) for (const [index, ref] of refs.entries()) await ask(git, 'update-ref', '-d', ref, [commit, tip][index]!);
      }));
      return { chatId };
    });
  }

  toolsFor(chatId: string): AgentTool[] {
    if (!this.tools.host.chats.get(chatId)?.repositories[0]?.ofOthers) return [];
    return [{
      name: 'propose_review',
      description: 'Proposes a review of the pull request that this chat is about. The user sees it, chooses and changes what goes, and posts it under their own name. Nothing is sent now. Call it once, at the end, with everything; a later call takes its place. Comment only on what matters: what is wrong, what is missing, what will hurt later. Be concrete and kind, and say how you know it. Leave out praise and what a formatter does. When nothing is wrong, say so in the text, without comments. Do not say who or what wrote it: Puffin adds that.',
      input: {
        text: z.string().max(LONGEST).describe('About the pull request as a whole, short.'),
        comments: z.array(z.object({
          path: z.string().min(1).describe('From the top of the repository.'),
          line: z.number().int().positive().describe('Its number in the file. Only a line that the pull request changes, or one at most three lines from it.'),
          side: z.enum(['new', 'old']).default('new').describe('“old” for a line that the pull request takes away, with its number in the old file.'),
          text: z.string().trim().min(1).max(LONGEST).describe('Markdown.'),
        })).max(MOST_COMMENTS),
      },
      call: async ({ text, comments }: { text: string; comments: { path: string; line: number; side: 'new' | 'old'; text: string }[] }) => {
        const record = this.of(chatId);
        if (!record) throw new ProblemError('not-found', 'Puffin does not know any more which pull request this is. Say what you found in your answer.');
        if (!text.trim() && !comments.length) throw new ProblemError('invalid', 'There is nothing in it.');
        const { host, topOf } = this.tools;
        const lines = await linesIn(host, await topOf(record.repositoryId), record.base, record.commit);
        const found = comments.map((one) => ({ one, at: lines.get(one.path)?.find(({ line, side }) => line === one.line && side === one.side) }));
        const wrong = found.filter(({ at }) => !at).slice(0, MOST_NAMED).map(({ one: { path, line, side } }) => `${path}:${line} (${side}): ${near(lines.get(path)?.filter((it) => it.side === side), line)}`);
        if (wrong.length) throw new ProblemError('invalid', `GitHub takes comments only beside what changed. Nothing was proposed. These are not there:\n${wrong.join('\n')}`, 'Take another line, or say it in the text.');
        this.put(chatId, { ...this.of(chatId)!, proposed: { itemId: randomUUID(), text: visible(text).trim(), comments: found.map(({ one, at }) => ({ id: randomUUID(), path: one.path, line: one.line, side: one.side, code: visible(at!.text).slice(0, LONGEST_CODE), text: visible(one.text) })) } });
        this.showLater(chatId);
        return 'The user sees this review after your turn, or when your team is done if you have one, and decides what is posted. Do not repeat it in your answer. Nothing was sent.';
      },
    }];
  }

  private showLater(chatId: string) {
    if (this.waiting.has(chatId)) return;
    this.waiting.add(chatId);
    this.tools.goOn(this.show(chatId).finally(() => this.waiting.delete(chatId)));
  }

  /** After the turn, so that a review that the agent proposed again is there once. */
  private async show(chatId: string) {
    const { host } = this.tools;
    await host.chats.afterTurn(chatId);
    const { proposed, itemId, source } = this.of(chatId)!;
    if (!proposed) return;
    const { itemId: next, text, comments } = proposed;
    const before = itemId && itemId !== next ? itemId : null;
    // What is being posted now is finished first.
    if (before) await this.turns.run(before, () => {
      const item = host.chats.item(before);
      if (item?.kind === 'review' && item.state === 'open') host.chats.changeItem(before, { state: 'dropped' });
      return Promise.resolve();
    });
    host.chats.addItem(chatId, { kind: 'review', source, text: signed(text, SIGNATURE), comments, problem: null, posted: null, state: 'open' }, next);
    const now = this.of(chatId)!;
    const isNewer = now.proposed?.itemId !== next; // Another one came meanwhile.
    this.put(chatId, { ...now, proposed: isNewer ? now.proposed : null, itemId: next });
    if (isNewer) await this.show(chatId);
  }

  post({ says, text, comments, ...id }: ItemId & { says: keyof typeof EVENTS; text: string; comments: { id: string; text: string }[] }): Promise<{ url: string }> {
    const { host, github, during, pause } = this.tools;
    return this.turns.run(id.itemId, () => during('posting a review', async () => {
      const item = openItem(host, id, 'review');
      const record = this.of(id.chatId);
      if (!record) throw new ProblemError('not-found', 'Puffin does not know any more where this belongs.', 'Copy it to the website.');
      const chosen = comments.map((one) => {
        const known = item.comments.find((other) => other.id === one.id);
        if (!known) throw new ProblemError('invalid', 'One of these comments is not in this review.');
        return { ...known, text: one.text };
      });
      if (new Set(comments.map((one) => one.id)).size !== comments.length) throw new ProblemError('invalid', 'One of these comments is there twice.');
      if (!text.trim() && !(chosen.length || says === 'approve')) throw new ProblemError('invalid', 'There is nothing in this review.', 'Write a text, or tick a comment.');
      const { at, source: { number }, commit } = record;
      const key = `sent:${id.itemId}`;
      const done = (url: string) => {
        host.chats.changeItem(id.itemId, { text, comments: item.comments.map((one) => chosen.find((other) => other.id === one.id) ?? one), posted: { url, comments: chosen.map((one) => one.id) }, problem: null, state: 'done' });
        host.store.write({ [key]: undefined });
        return { url };
      };
      const find = async (mark: string) => {
        const { repository } = await github.ask<{ repository: { pullRequest: { reviews: { nodes: ({ url: string; body: string; viewerDidAuthor: boolean } | null)[] } } | null } | null }>(at, REVIEW_QUERIES.reviews, { owner: at.owner, name: at.name, number });
        if (!repository?.pullRequest) throw noRepository(at);
        return repository.pullRequest.reviews.nodes.find((one) => one?.viewerDidAuthor && one.body.includes(mark))?.url ?? null;
      };
      /** GitHub can need a moment to show what it took. */
      const findTwice = async (mark: string) => {
        const first = await find(mark);
        if (first) return first;
        await sleep(pause);
        return find(mark);
      };
      try {
        // It went out before, and nobody knows whether it arrived.
        const before = host.store.get(key) as string | undefined;
        const there = before && (await findTwice(before));
        if (there) return done(there);
        const mark = before ?? `<!-- puffin: review ${randomUUID()} -->`;
        host.store.write({ [key]: mark });
        try {
          const { html_url: url } = await github.send<{ html_url: string }>(at, 'POST', `repos/${named(at)}/pulls/${number}/reviews`, {
            commit_id: commit, event: EVENTS[says], body: signed(text, mark),
            comments: chosen.map((one) => ({ path: one.path, line: one.line, side: one.side === 'new' ? 'RIGHT' : 'LEFT', body: one.text })),
          });
          return done(url);
        } catch (error) {
          if (!(error instanceof NotDone)) throw error;
          if (error.isCertain) {
            host.store.write({ [key]: undefined });
            throw error;
          }
          const url = await findTwice(mark).catch(() => null);
          if (url) return done(url);
          throw new ProblemError('github-unavailable', 'GitHub did not say whether it took the review.', 'Try again. Puffin first looks whether it is there, so it does not come twice.');
        }
      } catch (error) {
        if (error instanceof ProblemError) host.chats.changeItem(id.itemId, { problem: toProblem(error) });
        throw error;
      }
    }));
  }

  drop(id: ItemId) {
    return this.turns.run(id.itemId, () => {
      openItem(this.tools.host, id, 'review');
      this.tools.host.chats.changeItem(id.itemId, { state: 'dropped', problem: null });
      return Promise.resolve({});
    });
  }
}

/** The lines that would do, the nearest first. */
function near(lines: Line[] | undefined, wanted: number): string {
  if (!lines?.length) return 'nothing changed there';
  const numbers = lines.map(({ line }) => line).sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted)).slice(0, 5);
  return `the nearest are ${numbers.sort((a, b) => a - b).join(', ')}`;
}
