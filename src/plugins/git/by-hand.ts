import { ProblemError } from '../../protocol/index.ts';
import { named, NotDone, type Address } from './github.ts';
import { isAsSent, notSure, Otherwise, sourceOf, type About } from './outward.ts';
import { askAboutKeys } from './sensitive.ts';
import { projectOf, type Tools } from './shared.ts';
import { askFull, WATCH_QUESTIONS } from './watch-questions.ts';

// What the user does themselves in a thread on GitHub, also while pull requests are paused.

/** Not the mark of an agent: what the user writes is a word of theirs, after which the agent leaves the thread alone. */
const markOf = (sendId: string) => `<!-- puffin-user:${sendId} -->`;

interface Place {
  at: Address;
  number: number;
  repositoryId: string;
}

export class ByHand {
  constructor(private readonly tools: Tools, private readonly placeOf: (url: string) => Promise<Place>) {}

  /** No chat: they did it on the page of the pull request. */
  private aboutOf(url: string, { at, number, repositoryId }: Place): About {
    return { projectId: projectOf(this.tools.host.projects(), repositoryId)?.id ?? null, source: sourceOf({ url, repository: named(at), number }), url };
  }

  async reply({ url, threadId, sendId, text, isMeant }: { url: string; threadId: string; sendId: string; text: string; isMeant?: boolean }): Promise<{ url: string }> {
    const { github, host, out } = this.tools;
    await askAboutKeys(host, [text], isMeant);
    const place = await this.placeOf(url);
    const { at, number } = place;
    const threads = async () => (await askFull(github, at, number)).talks;
    const thread = (await threads()).find(({ id }) => id === threadId);
    const mark = markOf(sendId);
    if (thread && thread.kind !== 'thread') throw new ProblemError('invalid', 'This is not a thread on code, so it takes no reply here.', 'Write on the website.');
    const replyTo = thread?.replyTo;
    if (!thread || !replyTo) throw new ProblemError('not-found', 'This thread is not on GitHub any more.');
    const body = `${text.trim()}\n\n${mark}`;
    const sent = await out.send({
      id: `reply:${sendId}`, what: 'reply', url, by: 'user', about: this.aboutOf(url, place), shown: (there) => ({ url: there }), words: body,
      find: async () => {
        const there = (await threads()).flatMap(({ said }) => said).find(({ isMine, raw }) => isMine && raw.includes(mark));
        if (there && !isAsSent(there.raw, body)) throw new Otherwise('reply', there.url);
        return there?.url ?? null;
      },
      go: async (ticket) => (await github.send<{ html_url: string }>(ticket, at, 'POST', `repos/${named(at)}/pulls/${number}/comments/${replyTo}/replies`, { body })).html_url,
    }).catch(orNotSure('your reply'));
    return { url: sent };
  }

  async solve({ url, threadId, isSolved }: { url: string; threadId: string; isSolved: boolean }) {
    const { github, out } = this.tools;
    const place = await this.placeOf(url);
    const { at, number } = place;
    const find = async () => {
      const thread = (await askFull(github, at, number)).talks.find(({ id, kind }) => id === threadId && kind === 'thread');
      if (!thread) throw new ProblemError('not-found', 'This thread is not on GitHub any more.');
      return thread.isResolved === isSolved || null;
    };
    const what = isSolved ? 'solve' : 'reopen';
    const thing = `${what}:${threadId}`;
    if (await find()) return out.isThere(thing);
    await out.send({
      thing, what, url, by: 'user', about: this.aboutOf(url, place), find,
      go: (ticket) => github.change(ticket, at, isSolved ? WATCH_QUESTIONS.resolve : WATCH_QUESTIONS.reopen, { thread: threadId }).then(() => true as const),
    }).catch(orNotSure('this'));
  }
}

const orNotSure = (what: string) => (error: unknown): never => {
  throw error instanceof NotDone && !error.isCertain ? notSure(what) : error;
};
