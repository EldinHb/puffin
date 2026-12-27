import { ProblemError } from '../../protocol/index.ts';
import { named, NotDone, type Address } from './github.ts';
import { isAsSent, notSure, otherwise } from './outward.ts';
import { askAboutKeys } from './sensitive.ts';
import type { Tools } from './shared.ts';
import { askFull, WATCH_QUESTIONS } from './watch-questions.ts';

// What the user does themselves in a thread on GitHub, also while pull requests are paused.

/** Not the mark of an agent: what the user writes is a word of theirs, after which the agent leaves the thread alone. */
const markOf = (sendId: string) => `<!-- puffin-user:${sendId} -->`;

export class ByHand {
  constructor(private readonly tools: Tools, private readonly placeOf: (url: string) => { at: Address; number: number }) {}

  async reply({ url, threadId, sendId, text, isMeant }: { url: string; threadId: string; sendId: string; text: string; isMeant?: boolean }): Promise<{ url: string }> {
    const { github, host, out } = this.tools;
    await askAboutKeys(host, [text], isMeant);
    const { at, number } = this.placeOf(url);
    const threads = async () => (await askFull(github, at, number)).talks;
    const thread = (await threads()).find(({ id }) => id === threadId);
    const mark = markOf(sendId);
    if (thread && thread.kind !== 'thread') throw new ProblemError('invalid', 'This is not a thread on code, so it takes no reply here.', 'Write on the website.');
    const replyTo = thread?.replyTo;
    if (!thread || !replyTo) throw new ProblemError('not-found', 'This thread is not on GitHub any more.');
    const body = `${text.trim()}\n\n${mark}`;
    const sent = await out.send({
      id: `reply:${sendId}`, what: 'reply', url, isByHand: true, words: body,
      find: async () => {
        const there = (await threads()).flatMap(({ said }) => said).find(({ isMine, raw }) => isMine && raw.includes(mark));
        if (there && !isAsSent(there.raw, body)) throw otherwise('reply');
        return there?.url ?? null;
      },
      go: async (ticket) => (await github.send<{ html_url: string }>(ticket, at, 'POST', `repos/${named(at)}/pulls/${number}/comments/${replyTo}/replies`, { body })).html_url,
    }).catch(orNotSure('your reply'));
    return { url: sent };
  }

  async solve({ url, threadId, isSolved }: { url: string; threadId: string; isSolved: boolean }) {
    const { github, out } = this.tools;
    const { at, number } = this.placeOf(url);
    const find = async () => {
      const thread = (await askFull(github, at, number)).talks.find(({ id, kind }) => id === threadId && kind === 'thread');
      if (!thread) throw new ProblemError('not-found', 'This thread is not on GitHub any more.');
      return thread.isResolved === isSolved || null;
    };
    if (await find()) return;
    await out.send({
      what: isSolved ? 'solve' : 'reopen', url, isByHand: true, find,
      go: (ticket) => github.change(ticket, at, isSolved ? WATCH_QUESTIONS.resolve : WATCH_QUESTIONS.reopen, { thread: threadId }).then(() => true as const),
    }).catch(orNotSure('this'));
  }
}

const orNotSure = (what: string) => (error: unknown): never => {
  throw error instanceof NotDone && !error.isCertain ? notSure(what) : error;
};
