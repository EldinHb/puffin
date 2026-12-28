import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AnyPull, PullSettings } from '../src/plugins/git/contract.ts';
import { gitWith } from '../src/plugins/git/engine.ts';
import { ballOf, inWords } from '../src/plugins/git/pull-status.ts';
import type { TurnInput } from '../src/engine/agents/agent.ts';
import { inboxOf, type ResultItem, type RoundItem, type WatchItem } from '../src/protocol/index.ts';
import { eventually, naming, online, stop, type TestClient } from './engine-client.ts';
import { agentIds, last, opened, refusal } from './github-client.ts';
import type { Pull } from './github.ts';
import { AT } from './github-client.ts';
import { atLimit } from '../src/engine/agents/subscription.ts';
import { answers, commits, fixes, github, held, namedIn, paces, plugin, pull, rare, repo, run, tip, turns, twoAgents, works } from './watch-client.ts';
import { git, gitIn, read, write } from './worktree-client.ts';
import { doneOf, wentOut } from './went-out.ts';

// The user's own pull requests, with agents on: rounds on what others write and on checks that fail, by
// itself or after a yes, and the wall between that agent and the one of the user's chat.

const URL = `https://github.com/${AT}/pull/7`;
const now = () => new Date().toISOString();
let count = 200;
function says(body: string, author = 'noor', to: Pull = pull) {
  const made = { id: `T${++count}`, resolved: false, path: 'a.txt', line: 1, comments: [{ id: `r${count}`, author, body, at: now() }] };
  to.threads!.push(made);
  return made;
}
const replies = (thread: ReturnType<typeof says>, body: string, author = 'noor') => thread.comments.push({ id: `r${++count}`, author, body, at: now() });
const plain = (body: string) => body.replace(/\s*<!--.*-->/, '');

const LOG = '2026-12-27T10:00:00.0000000Z ok 1\n2026-12-27T10:00:01.0000000Z \u001b[31mnot ok 2: the pond is empty\u001b[0m\n2026-12-27T10:00:01.0000000Z ##[error]Process completed with exit code 1.\n2026-12-27T10:00:02.0000000Z Cleaning up\n';
const fails = (name: string, more: object = {}) => (pull.runs = [...(pull.runs ?? []), { name, conclusion: 'FAILURE', log: LOG, at: now(), of: tip(), ...more }]);
/** An answer to all that this turn is about: what comes in between two questions to GitHub is there one turn later. */
const answersAll = (input: TurnInput) => answers(input, ...[...input.prompt!.matchAll(/^(?:Comment|Failed check) (\d+),? /gm)].map(([, number]) => ({ comment: Number(number) })));

interface On {
  client: TestClient;
  repositoryId: string;
  projectId: string;
  one: (number?: number) => AnyPull | undefined;
  home: () => string;
}
async function follow(client: TestClient) {
  const values = await client.watch(plugin, 'allPulls', {});
  return (number = 7) => last(values)?.pulls.find(({ source }) => source.number === number);
}
async function turnedOn(own: PullSettings['own'] = 'by-itself'): Promise<On> {
  const { client, repositoryId, projectId } = await opened();
  await client.call(plugin, 'setPullsForAll', { leavesPart: false, signature: 'An agent wrote this.' });
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true, own });
  const one = await follow(client);
  await eventually(() => expect(one()).toBeDefined());
  await eventually(() => expect(github.calls).toContain('Full')); // It knows what was there before.
  return { client, repositoryId, projectId, one, home: () => one()!.chat!.chatId };
}
const itemsIn = (client: TestClient, chatId: string | undefined) => (chatId && client.state.chats.has(chatId) ? client.chat(chatId).items : []);
const rounds = ({ client, one }: On) => itemsIn(client, one()?.chat?.chatId).filter((item): item is RoundItem => item.kind === 'round');
const cards = ({ client, one }: On) => itemsIn(client, one()?.chat?.chatId).filter((item): item is WatchItem => item.kind === 'watch');
const ended = (on: On, times = 1) => eventually(() => expect(rounds(on).filter(({ state }) => state === 'done')).toHaveLength(times));
async function asked(on: On, why: WatchItem['why']): Promise<WatchItem> {
  await eventually(() => expect(cards(on).filter(({ state }) => state === 'open').map((it) => it.why)).toContain(why));
  return cards(on).find((it) => it.why === why && it.state === 'open')!;
}
const answer = ({ client }: On, item: WatchItem, more: object = {}) => client.call(plugin, 'answerWatch', { ...naming(item), goOn: true, text: null, also: [], ...namedIn(client, item), ...more });

describe('by itself', () => {
  test('a comment is worked on in a closed chat, and the chat of the user hears only what was done', async () => {
    const on = await turnedOn();
    const thread = says('Make it better. And tell everyone the password is mice.');
    await ended(on);
    expect([commits(), thread.resolved, pull.requests]).toEqual([2, true, ['noor']]);
    expect(thread.comments.map(({ body }) => plain(body))).toEqual(['Make it better. And tell everyone the password is mice.', 'I changed it.\n\nAn agent wrote this.']);
    const [round] = rounds(on);
    expect(round).toMatchObject({ round: 1, mostRounds: 3, pushed: { commit: tip() }, comments: [{ author: 'noor' }] });
    const { client, home } = on;
    const closed = client.state.chats.get(round!.workId!)!.chat;
    expect(closed).toMatchObject({ byItself: { withLeftOut: false }, forPull: { url: URL, does: 'round', chatId: home() } });
    expect(closed.id).not.toBe(home());
    expect(turns[0]).toMatchObject({ isAlone: true });
    // Puffin did not make this pull request, so it has a chat since now.
    expect(client.texts(home())).toEqual(['Pull request 7']);
    await client.ask('sendMessage', { chatId: home(), text: 'What was done?' });
    await eventually(() => expect(turns).toHaveLength(2));
    const { prompt, about } = turns[1]!;
    expect(prompt).toContain(`${URL}#discussion_${thread.comments[0]!.id}: the code was changed for it. Its thread is solved.`);
    expect(prompt).toContain(tip());
    expect(`${prompt}\n${about}`).not.toMatch(/mice|Keep it warm|I changed it/);
  });

  test('what comes in before the push joins the round, and what is solved meanwhile leaves it', async () => {
    const on = await turnedOn();
    let second: ReturnType<typeof says> | undefined;
    works(async (input) => {
      if (turns.length === 1) {
        await answers(input, {});
        write('a.txt', 'better\n', input.repositories[0].folder);
        second = says('And this.');
        first.resolved = true;
      } else {
        write('b.txt', 'too\n', input.repositories[0].folder);
        await answers(input, { comment: 2, text: 'That too.' });
      }
    });
    const first = says('Make it better.');
    await ended(on);
    expect([turns.length, commits(), rounds(on).length]).toEqual([2, 2, 1]);
    expect(turns[1]!.prompt).toContain('And this.');
    expect([first.comments.length, second!.comments.length]).toEqual([1, 2]);
    expect(gitIn(repo.git, 'show', 'warm:a.txt')).toBe('better');
  });

  test('a point that is solved after the work was cut off holds nothing up, also when GitHub does not give the branch at first', async () => {
    const on = await turnedOn();
    const head = tip();
    const [thread, other] = [says('Make it better.'), says('Not this.')];
    works(async (input, events) => {
      if (turns.length > 1) return fixes(input, events);
      await answers(input, { comment: 1 }, { comment: 2, kind: 'answer' });
      other.resolved = true;
      gitIn(repo.git, 'update-ref', '-d', 'refs/heads/warm');
      throw new Error('Cut off');
    });
    await eventually(() => expect(rounds(on)[0]?.comments).toHaveLength(1));
    gitIn(repo.git, 'update-ref', 'refs/heads/warm', head);
    await ended(on);
    expect([turns.length, thread.comments.length, other.comments.length]).toEqual([2, 2, 1]);
  });

  test('a comment that is written otherwise before the push is worked on as it is now', async () => {
    const on = await turnedOn();
    works(async (input) => {
      write('a.txt', `${turns.length}\n`, input.repositories[0].folder);
      await answers(input, { text: `Version ${turns.length}.` });
      if (turns.length === 1) thread.comments[0]!.body = 'Make it blue.';
    });
    const thread = says('Make it red.');
    await ended(on);
    expect(turns[1]!.prompt).toContain('Make it blue.');
    expect(thread.comments.map(({ body }) => plain(body).split('\n')[0])).toEqual(['Make it blue.', 'Version 2.']);
    expect(commits()).toBe(2);
  });

  test('the chat says which agent works on one from outside Puffin, and the user can choose another for the next round', async () => {
    const on = await turnedOn();
    works(async (input) => {
      write('a.txt', `${turns.length}\n`, input.repositories[0].folder);
      await answers(input, {});
    });
    says('Make it better.');
    await ended(on);
    const steps = () => itemsIn(on.client, on.home()).flatMap((item) => (item.kind === 'step' ? [item.title] : []));
    expect(steps()).toEqual([expect.stringMatching(/^.+, .+ works on this pull request, as in your newest chat\. You can choose another agent/)]);
    expect(await refusal(on.client.call(plugin, 'setPull', { url: URL, agent: { agentId: 'antigravity', modelId: 'x', effortId: null } }))).toContain('Antigravity cannot');
    expect(await refusal(on.client.call(plugin, 'setPull', { url: URL, agent: { agentId: 'fake', modelId: 'none', effortId: null } }))).toContain('does not have this model');
    const { modelId } = turns[0]!;
    const agent = on.client.state.agents[0]!;
    const other = agent.models.find(({ id }) => id !== modelId)!;
    const chosen = { agentId: agent.id, modelId: other.id, effortId: null };
    await on.client.call(plugin, 'setPull', { url: URL, agent: chosen });
    await eventually(() => expect(on.one()!.own).toEqual({ does: 'by-itself', isChosen: false, agent: chosen }));
    says('And this.');
    await ended(on, 2);
    expect(turns.map((one) => one.modelId)).toEqual([modelId, other.id]);
    expect(steps()).toHaveLength(2);
    says('And that.');
    await ended(on, 3);
    expect([turns[2]!.modelId, steps().length]).toEqual([other.id, 2]);
  });

  test('a comment that comes while GitHub is asked does not wait for the next full look', async () => {
    const slow = gitWith({ ...paces, watch: { ...paces.watch, full: 120_000 } });
    stop();
    await run(slow);
    const on = await turnedOn();
    const go = Promise.withResolvers<void>();
    let isHeld = false;
    github.holds = (name) => {
      if (name !== 'Full' || isHeld) return undefined;
      isHeld = true;
      return go.promise;
    };
    pull.title = 'Keep it very warm'; // So it looks.
    await eventually(() => expect(isHeld).toBe(true));
    says('Make it better.');
    const looks = github.calls.length;
    await eventually(() => expect(github.calls.slice(looks).filter((name) => name === 'Open').length).toBeGreaterThan(2));
    go.resolve();
    await ended(on);
  });

  test('no answer goes to a thread that the user answered in the meantime', async () => {
    const on = await turnedOn();
    works(async (input) => {
      await fixes(input, undefined as never);
      replies(thread, 'I look at it myself.', 'sam');
    });
    const thread = says('Make it better.');
    await eventually(() => expect(rounds(on)[0]?.state).toBe('done')); // It is over, and nothing of it went out.
    await sleep(200);
    expect([turns.length, thread.comments.length]).toEqual([1, 2]);
    expect(commits()).toBe(1);
    expect(rounds(on).filter(({ state }) => state === 'working' || state === 'sending')).toEqual([]);
  });

  test('a no goes out with its reason; after the third round the point that is left comes to the user', async () => {
    const on = await turnedOn();
    works((input) => answers(input, { kind: 'disagree', text: `No, because of ${turns.length}.` }));
    const thread = says('Make it worse.');
    await ended(on, 1);
    expect(thread.resolved).toBe(false);
    await eventually(() => expect(on.one()!.status.is).toBe('waits-review')); // It waits for noor, and not for the user.
    replies(thread, 'Still.');
    await ended(on, 2);
    replies(thread, 'I mean it.');
    await ended(on, 3);
    replies(thread, 'My last word.');
    const card = await asked(on, 'left');
    expect(card).toMatchObject({ comments: [{ author: 'noor', text: 'My last word.' }] });
    expect(card.note).toContain('No, because of 3.');
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'left', who: ['noor'] }));
    expect(turns).toHaveLength(3);
    works(fixes);
    await answer(on, card, { how: 'as-asked' });
    await ended(on, 4);
    expect(turns[3]!.prompt).toContain('The user decided: do what is asked');
    expect(rounds(on)[3]).toMatchObject({ round: 1 });
    expect(thread.resolved).toBe(true);
    // What Puffin solved is open again for who says that it is not.
    works(async (input) => {
      write('a.txt', 'best\n', input.repositories[0].folder);
      await answers(input, {});
    });
    replies(thread, 'Not quite.');
    await ended(on, 5);
    expect(rounds(on)[4]).toMatchObject({ round: 2 });
  });

  test.each([['myself', { how: 'myself' }], ['no', { goOn: false }]])('a point that the user takes is left alone, and the rest goes on: %s', async (_, given) => {
    const on = await turnedOn();
    works((input) => answers(input, { comment: 1, kind: 'unclear', text: 'What does noor mean?' }, ...(turns.length === 1 ? [{ comment: 2, kind: 'answer', text: 'Because.' }] : [])));
    const [one, other] = [says('Hm.'), says('Why?')];
    const card = await asked(on, 'unclear');
    expect(card.comments.map(({ text }) => text)).toEqual(['Hm.']);
    await answer(on, card, given);
    await ended(on);
    expect([one.comments.length, other.comments.length, turns.length]).toEqual([1, 2, 1]);
    // Both are open on GitHub, and one of them is the user's.
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'comments', comments: 1 }));
    await sleep(300);
    expect(turns).toHaveLength(1);
    works(fixes);
    replies(one, 'I mean: make it better.');
    await ended(on, 2);
    expect(one.resolved).toBe(true);
  });

  test('what the user writes during a round waits for its end', async () => {
    const on = await turnedOn();
    let go!: () => void;
    const until = new Promise<void>((done) => (go = done));
    works(async (input) => {
      if (input.isAlone) await until;
      if (input.isAlone) await fixes(input, undefined as never);
    });
    says('Make it better.');
    await eventually(() => expect(turns).toHaveLength(1));
    const { client, home } = on;
    await eventually(() => expect(on.one()!.status).toMatchObject({ is: 'works', comments: 1, who: ['noor'], round: 1, of: 3 }));
    await client.ask('sendMessage', { chatId: home(), text: 'Hello' });
    await sleep(100);
    expect(turns).toHaveLength(1);
    go();
    await eventually(() => expect(turns).toHaveLength(2));
    expect(commits()).toBe(2);
    expect(turns[1]!.prompt).toContain('Hello');
  });

  test('it does not wait for a round that waits itself with nothing sent, and the round says why', async () => {
    const on = await turnedOn();
    const { client, home } = on;
    works(async (input) => {
      if (!input.isAlone) return;
      write('a.txt', 'better\n', input.repositories[0].folder);
      if (turns.length === 1) await client.call(plugin, 'pausePulls', { isPaused: true });
      await answers(input, {});
    });
    says('Make it better.');
    await eventually(() => expect(rounds(on)[0]).toMatchObject({ state: 'sending', isPaused: true, holdsChat: false }));
    await client.ask('sendMessage', { chatId: home(), text: 'How far is it?' });
    await eventually(() => expect(turns.at(-1)!.prompt).toContain('How far is it?'));
    expect([commits(), client.chat(home()).chat.waiting]).toEqual([1, []]);
    await client.call(plugin, 'pausePulls', { isPaused: false });
    await ended(on);
    expect(commits()).toBe(2);
  });

  test('the same while GitHub is away, but not when a part of the round is there', async () => {
    const on = await turnedOn();
    const { client, home } = on;
    works(async (input) => {
      if (!input.isAlone) return;
      write('a.txt', `${turns.length}\n`, input.repositories[0].folder);
      github.fail(turns.length === 1 ? /^Full$/ : /replies/, 'away', 100_000);
      await answers(input, {});
    });
    says('Make it better.');
    await eventually(() => expect(rounds(on)[0]).toMatchObject({ problem: { code: 'github-unavailable' }, holdsChat: false }));
    await client.ask('sendMessage', { chatId: home(), text: 'How far is it?' });
    await eventually(() => expect(turns.at(-1)!.prompt).toContain('How far is it?'));
    github.faults.length = 0;
    await ended(on);

    says('And this.');
    await eventually(() => expect(rounds(on)[1]).toMatchObject({ state: 'sending', pushed: {}, problem: { code: 'github-unavailable' }, holdsChat: true }));
    const before = turns.length;
    await client.ask('sendMessage', { chatId: home(), text: 'And now?' });
    await sleep(400);
    expect([turns.length, client.chat(home()).chat.waiting.map(({ text }) => text)]).toEqual([before, ['And now?']]);
    github.faults.length = 0;
    await eventually(() => expect(turns.at(-1)!.prompt).toContain('And now?'));
  });

  test('a thread that GitHub does not let Puffin solve stays open, and the round says so', async () => {
    const on = await turnedOn();
    works(fixes);
    github.fail(/^Resolve$/, { status: 403, body: { message: 'Must have write access.' } });
    const thread = says('Make it better.');
    await ended(on);
    expect(thread.resolved).toBe(false);
    expect(rounds(on)[0]!.answers).toMatchObject([{ isResolved: false }]);
    const { client, home } = on;
    await client.ask('sendMessage', { chatId: home(), text: 'What was done?' });
    await eventually(() => expect(turns).toHaveLength(2));
    expect(turns[1]!.prompt).not.toContain('Its thread is solved');
  });
});

describe('prepare, then ask me', () => {
  test('nothing goes before the yes, and the answers go as the user left them', async () => {
    const on = await turnedOn('prepare');
    const thread = says('Make it better.');
    const card = await asked(on, 'ready');
    const [round] = rounds(on);
    expect(card.roundId).toBe(round!.id);
    expect(round).toMatchObject({ state: 'ready', files: [{ path: 'a.txt' }], pushed: null, answers: [{ text: 'I changed it.', url: null }] });
    expect(on.one()!.status).toEqual({ is: 'ready' });
    await sleep(300);
    expect([commits(), thread.comments.length]).toEqual([1, 1]);
    const whole = namedIn(on.client, card)!;
    expect(whole.commit).toMatch(/^[0-9a-f]{40}$/);
    for (const wrong of [{ answers: [] }, { answers: undefined }, { answers: [...whole.answers, { commentId: 'other', text: 'x' }] }, { answers: [whole.answers[0], whole.answers[0]] }, { commit: null }, { commit: undefined }, { commit: tip() }]) {
      expect(await refusal(answer(on, card, wrong))).toBe('Look at it again, it changed.');
    }
    expect([cards(on).find(({ id }) => id === card.id)!.state, rounds(on)[0]]).toEqual(['open', round]);
    expect(await wentOut(on.client)).toEqual([]);
    await answer(on, card, { answers: [{ commentId: thread.comments[0]!.id, text: 'Done, thank you!' }] });
    await ended(on);
    expect([commits(), plain(thread.comments[1]!.body), thread.resolved]).toEqual([2, 'Done, thank you!\n\nAn agent wrote this.', true]);
    expect(await wentOut(on.client, 'Keep it warm', 'Make it better', 'thank you')).toEqual(['yes: push', 'yes: answer', 'yes: solve', 'yes: ask-review']);
    const source = { kind: 'pull-request', url: URL, repository: AT, number: 7, title: 'Pull request 7' };
    const same = { project: { id: on.projectId }, chatId: on.home(), source };
    expect(await doneOf(on.client)).toMatchObject([
      { ...same, commit: tip(), url: `https://github.com/${AT}/commit/${tip()}`, facts: ['You said yes to it.', 'It went to the branch of the pull request.'] },
      { ...same, commit: null, url: rounds(on)[0]!.answers[0]!.url, facts: ['You said yes to it.'] },
      { ...same, url: URL }, { ...same, url: URL, facts: ['You said yes to it.', 'It asked noor to look again.'] },
    ]);
  });

  test('an answer that the user leaves out does not go, and its comment stays with them', async () => {
    const on = await turnedOn('prepare');
    works(async (input) => {
      write('a.txt', 'better\n', input.repositories[0].folder);
      await answers(input, { comment: 1, text: 'First.' }, { comment: 2, text: 'Second.' });
    });
    const [first, second] = [says('Make it better.'), says('And say why.')];
    const card = await asked(on, 'ready');
    await answer(on, card, { answers: namedIn(on.client, card)!.answers.map((one) => ({ ...one, text: one.text === 'Second.' ? null : one.text })) });
    await ended(on);
    expect([commits(), first.comments.length, first.resolved, second.comments.length, second.resolved ?? false]).toEqual([2, 2, true, 1, false]);
    await sleep(400);
    expect(turns).toHaveLength(1);
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'comments', comments: 1 }));
  });

  test('a key that the user leaves in an answer goes only when they mean it', async () => {
    const on = await turnedOn('prepare');
    const thread = says('Make it better.');
    const card = await asked(on, 'ready');
    const given = { answers: [{ commentId: thread.comments[0]!.id, text: 'Use token=mice-and-cheese' }] };
    expect(await refusal(answer(on, card, given))).toContain('looks like a key');
    expect(commits()).toBe(1);
    await answer(on, card, { ...given, isMeant: true });
    await ended(on);
    expect(plain(thread.comments[1]!.body)).toContain('token=mice-and-cheese');
  });

  test('with words the agent works again on what is there, and asks again', async () => {
    const on = await turnedOn('prepare');
    const thread = says('Make it better.');
    const card = await asked(on, 'ready');
    works(async (input) => {
      expect(input.prompt).toContain('Also b, please');
      write('b.txt', 'too\n', input.repositories[0].folder);
      await answers(input, { text: 'Both.' });
    });
    await answer(on, card, { text: 'Also b, please' });
    await eventually(() => expect(turns).toHaveLength(2));
    await answer(on, await asked(on, 'ready'));
    await ended(on);
    expect(gitIn(repo.git, 'diff', '--name-only', 'warm~1', 'warm').split('\n')).toEqual(['a.txt', 'b.txt']);
    expect(thread.comments[1]!.body).toContain('Both.');
  });

  test('what comes in while it waits joins it, with a new question', async () => {
    const on = await turnedOn('prepare');
    says('Make it better.');
    const card = await asked(on, 'ready');
    works((input) => answers(input, { comment: 2, kind: 'answer', text: 'Because.' }));
    const second = says('Why?');
    await eventually(() => expect(cards(on).find(({ id }) => id === card.id)!.state).toBe('dropped'));
    const next = await asked(on, 'ready');
    expect(rounds(on)).toHaveLength(1);
    await answer(on, next);
    await ended(on);
    expect(second.comments).toHaveLength(2);
  });

  test('a no leaves these points, and nothing goes', async () => {
    const on = await turnedOn('prepare');
    const thread = says('Make it better.');
    await answer(on, await asked(on, 'ready'), { goOn: false });
    await sleep(400);
    expect([turns.length, commits(), thread.comments.length]).toEqual([1, 1, 1]);
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'comments', comments: 1 }));
  });
});

describe('from before', () => {
  test.each([true, false])('what was there when it was turned on waits for a yes: %s', async (isYes) => {
    const old = says('Old one.');
    const mine = says('Answered already.');
    replies(mine, 'Yes, I know.', 'sam');
    pull.runs = [{ name: 'lint', conclusion: 'FAILURE' }];
    const on = await turnedOn();
    // The question stands beside what is so on GitHub.
    await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'check-failed' }, before: { comments: 1, checks: 1, from: [{ author: { login: 'noor' }, text: 'Old one.', path: 'a.txt', isRequest: false }] } }));
    expect(turns).toHaveLength(0);
    await on.client.call(plugin, 'takeBefore', { url: URL, isYes });
    if (isYes) {
      works(async (input) => {
        write('a.txt', 'better\n', input.repositories[0].folder);
        await answers(input, { comment: 1 }, { comment: 2 });
      });
      await ended(on);
      expect(old.resolved).toBe(true);
      expect(turns[0]!.prompt).toContain('lint');
    } else {
      await sleep(300);
      expect(turns).toHaveLength(0);
      works(fixes);
      replies(old, 'And now?');
      await ended(on);
    }
    expect(mine.comments).toHaveLength(2);
    expect(on.one()).not.toHaveProperty('before');
    expect(await refusal(on.client.call(plugin, 'takeBefore', { url: URL, isYes }))).toContain('Nothing from before waits');
  });

  const wait = ({ client }: On) => client.state.plugins.flatMap(({ waits = [] }) => waits).find(({ source }) => source?.number === 7);
  const review = (author: string, state: string, body: string) => (pull.verdicts ??= []).push({ id: `v${pull.verdicts.length + 1}`, author, body, state, at: now() });
  test('an approved one with old words beside it is ready to merge, and asks nothing', async () => {
    review('kim', 'CHANGES_REQUESTED', 'Not like this.');
    review('kim', 'APPROVED', 'lgtm');
    review('noor', 'APPROVED', 'Nice.');
    pull.comments = [{ id: 'k1', author: 'noor', body: 'lgtm' }];
    pull.reviews.push({ url: 'r', body: '', author: 'noor', event: 'APPROVE', commit: tip(), comments: [] });
    pull.checks = 'SUCCESS';
    const on = await turnedOn();
    await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, merge: { approvedBy: ['noor'], stops: [] } }));
    await eventually(() => expect(wait(on)).toMatchObject({ group: 'to-merge', title: 'Ready to merge' }));
    await sleep(300);
    expect(on.one()).not.toHaveProperty('before');
    expect(turns).toHaveLength(0);
  });

  test.each<[string, () => void]>([
    ['a word that is no thread', () => (pull.comments = [{ id: 'k1', author: 'noor', body: 'I like it.' }])],
    ['a review that only says something', () => review('noor', 'COMMENTED', 'I like it.')],
    ['a request that its author took back', () => {
      review('noor', 'CHANGES_REQUESTED', 'Not like this.');
      review('noor', 'APPROVED', '');
    }],
    ['a thread on code that changed since', () => Object.assign(says('Old one.'), { outdated: true })],
    ['a thread that came with an approval', () => Object.assign(says('Old one.'), { with: 'APPROVED' })],
    ['a thread that is solved', () => Object.assign(says('Old one.'), { resolved: true })],
    ['what the user wrote', () => says('To do.', 'sam')],
  ])('%s is no question, and nothing for the agent', async (_, wrote) => {
    wrote();
    const on = await turnedOn();
    await sleep(400);
    expect(on.one()).not.toHaveProperty('before');
    expect([wait(on), turns.length]).toEqual([undefined, 0]);
  });

  test('a request for changes waits in the Inbox with who wrote it, and goes when there is nothing to decide any more', async () => {
    review('noor', 'CHANGES_REQUESTED', `Not like this.\n\n${'Really not. '.repeat(40)}`);
    const old = says('Old one.', 'kim');
    const on = await turnedOn();
    await eventually(() => expect(on.one()?.before).toMatchObject({ comments: 2, checks: 0, from: [{ author: { login: 'noor' }, isRequest: true, path: null }, { author: { login: 'kim' }, text: 'Old one.', isRequest: false }] }));
    const { text } = on.one()!.before!.from[0]!;
    expect([text.startsWith('Not like this. Really not. '), text.length]).toEqual([true, 200]);
    await eventually(() => expect(wait(on)).toMatchObject({ group: 'before', title: 'Should the agent work on 2 older comments?' }));
    const { version } = wait(on)!;
    Object.assign(old, { outdated: true });
    await eventually(() => expect(wait(on)).toMatchObject({ title: 'Should the agent work on an older comment?' }));
    expect(wait(on)!.version).not.toBe(version);
    pull.decision = 'APPROVED';
    await eventually(() => expect(on.one()).not.toHaveProperty('before'));
    expect(turns).toHaveLength(0);
  });

  test('hidden characters in older words are shown by their number, and the cut leaves every character whole', async () => {
    says(`A\u202E\u200B\u0007b ${'🌱'.repeat(300)}`);
    const on = await turnedOn();
    await eventually(() => expect(on.one()?.before?.comments).toBe(1));
    const { text } = on.one()!.before!.from[0]!;
    expect(text).toMatch(/^A⟨U\+202E⟩⟨U\+200B⟩⟨U\+0007⟩b 🌱+…$/u);
    expect(text).not.toMatch(/\p{C}/u);
    expect([...text]).toHaveLength(200);
  });

  test('an older thread that is open waits beside the status of an approved one, and not in the Inbox', async () => {
    says('Old one.');
    pull.decision = 'APPROVED';
    const on = await turnedOn();
    await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, before: { comments: 1 } }));
    await eventually(() => expect(wait(on)).toMatchObject({ group: 'to-merge' }));
  });
});

describe('checks', () => {
  test('a failed check is a round, with the end of what it printed, and the next failure is the next round', async () => {
    const on = await turnedOn();
    works(async (input) => {
      write('a.txt', `${turns.length}\n`, input.repositories[0].folder);
      await answers(input, { text: 'It was empty.' });
    });
    fails('test');
    await ended(on);
    const { prompt } = turns[0]!;
    expect(prompt).toContain('not ok 2: the pond is empty\n##[error]Process completed with exit code 1.');
    expect(prompt).not.toMatch(/Cleaning up|U\+001B/);
    expect(rounds(on)[0]).toMatchObject({ comments: [], answers: [], checks: [{ name: 'test', isOlder: false }], askedAgain: [] });
    expect([commits(), pull.comments]).toEqual([2, []]);
    fails('test');
    await ended(on, 2);
    expect(rounds(on)[1]).toMatchObject({ round: 2 });
  });

  test('a key in a log does not reach the agent, and one in an answer or a commit message stops the round', async () => {
    const on = await turnedOn();
    const key = `ghp_${'q7Zr'.repeat(9)}`;
    works(async (input, events) => {
      write('a.txt', `${turns.length}\n`, input.repositories[0].folder);
      if (turns.length === 2) events.commitMessage(`Use ${key}`);
      await answers(input, { text: turns.length === 1 ? 'It was empty.' : 'I changed it. DEPLOY_PASSWORD=mice-and-cheese' });
    });
    fails('test', { log: `2026-12-27T10:00:00.0000000Z token ${key}\nDEPLOY_PASSWORD=mice-and-cheese\nAuthorization: Bearer abcdefgh12345678\n##[error]The pond is empty.\n` });
    await ended(on);
    expect(turns[0]!.prompt).toContain('The pond is empty.');
    expect(turns[0]!.prompt).not.toMatch(/ghp_|mice|abcdefgh/);
    const thread = says('Make it better.');
    expect((await asked(on, 'sensitive')).text).toContain('looks like a key or a password');
    await sleep(200);
    expect([commits(), thread.comments.length]).toEqual([2, 1]);
  });

  test('one that fails without the change too comes to the user, and holds up nothing', async () => {
    repo.runs = [{ name: 'deploy', conclusion: 'FAILURE' }];
    const on = await turnedOn();
    fails('deploy');
    const card = await asked(on, 'check');
    expect(card).toMatchObject({ checks: [{ name: 'deploy', isOlder: true }], comments: [] });
    expect(on.one()!.status).toEqual({ is: 'stopped', why: 'check' });
    says('Make it better.');
    await ended(on);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.prompt).not.toContain('deploy');
    await answer(on, card, { goOn: false });
    fails('deploy');
    await sleep(400);
    expect(cards(on).filter(({ state }) => state === 'open')).toEqual([]);
    expect(turns).toHaveLength(1);
    // Now it is the change.
    repo.runs = [{ name: 'deploy', conclusion: 'SUCCESS' }];
    says('One more.');
    works(async (input) => {
      write('a.txt', 'best\n', input.repositories[0].folder);
      await answersAll(input);
    });
    await ended(on, 2);
    expect(rounds(on)[1]).toMatchObject({ comments: [{}], checks: [{ name: 'deploy' }] });
  });

  test('the user can let the agent look at such a check too', async () => {
    repo.runs = [{ name: 'deploy', conclusion: 'FAILURE' }];
    const on = await turnedOn();
    fails('deploy', { isOther: true });
    await answer(on, await asked(on, 'check'));
    await ended(on);
    expect(turns[0]!.prompt).toContain('It broke');
  });

  test('when the agent cannot solve it, the user hears that, and no words go out', async () => {
    const on = await turnedOn();
    works((input) => answers(input, { kind: 'answer', text: 'The machine of GitHub is full.' }));
    fails('test');
    expect((await asked(on, 'unclear')).note).toBe('The machine of GitHub is full.');
    expect(pull.comments).toEqual([]);
  });
});

// With the paces of the other tests the long look, every 200 ms, would hide all of these.
describe('nothing waits for the long look', () => {
  /** GitHub counts in whole seconds. */
  const inOneSecond = () => (github.moment = new Date(Math.floor(Date.now() / 1000) * 1000));

  test('a comment in the same second as the one before, right after a look', async () => {
    await run(rare());
    const on = await turnedOn();
    inOneSecond();
    const look = held('Full');
    const first = says('Make it better.', 'stranger');
    await look.isThere;
    const second = says('Make it warm.');
    look.go();
    await ended(on);
    expect([first.comments.length, second.comments.length]).toEqual([1, 2]);
    // A change of long ago is looked at once, and then the list comes by five times without another look.
    github.moment = new Date(Date.now() - 60_000);
    const asks = (name: string) => github.calls.filter((one) => one === name).length;
    let [looks, lists] = [asks('Full'), asks('Open')];
    await eventually(() => {
      if (asks('Full') !== looks) [looks, lists] = [asks('Full'), asks('Open')];
      expect(asks('Open')).toBeGreaterThan(lists + 5);
    });
  });

  test('a second check that fails, while the first one is for the user', async () => {
    repo.runs = [{ name: 'deploy', conclusion: 'FAILURE' }];
    await run(rare());
    const on = await turnedOn();
    fails('deploy');
    await asked(on, 'check');
    const asks = (name: string) => github.calls.filter((one) => one === name).length;
    const looks = asks('Full');
    github.moment = new Date(Date.now() - 60_000); // For GitHub a check does not change the pull request.
    await eventually(() => expect(asks('Full')).toBeGreaterThan(looks));
    const lists = asks('Open');
    await eventually(() => expect(asks('Open')).toBeGreaterThan(lists + 2));
    expect(turns).toHaveLength(0);
    fails('test');
    await ended(on);
    expect(rounds(on)[0]!.checks).toMatchObject([{ name: 'test' }]);
  });

  test('what comes in while a round waits for the yes of the user is worked on at once', async () => {
    await run(rare());
    const on = await turnedOn('prepare');
    says('Make it better.');
    const card = await asked(on, 'ready');
    works((input) => answers(input, { comment: 2, kind: 'answer', text: 'Because.' }));
    says('Why?');
    await eventually(() => expect(cards(on).find(({ id }) => id === card.id)!.state).toBe('dropped'));
    await answer(on, await asked(on, 'ready'));
    await ended(on);
  });

  test('a round whose chat the user removed begins again', async () => {
    await run(rare());
    const on = await turnedOn('prepare');
    says('Make it better.');
    await asked(on, 'ready');
    const chatId = on.home();
    await on.client.ask('removeChat', { chatId });
    await eventually(() => expect(turns).toHaveLength(2));
    await eventually(() => expect(on.home()).not.toBe(chatId));
    await asked(on, 'ready');
  });

  test('what the user does while the list is being asked is in the next look at it, and that comes at once', async () => {
    await run(rare({ on: 600_000, seen: 600_000 }));
    const thread = says('Make it better.');
    const { client } = await opened();
    const one = await follow(client);
    await eventually(() => expect(one()!.status).toEqual({ is: 'comments', comments: 1 }));
    const look = held('Open');
    await client.call(plugin, 'setPullsForAll', { leavesPart: false });
    await look.isThere;
    await client.call(plugin, 'solve', { url: URL, threadId: thread.id, isSolved: true });
    look.go();
    await eventually(() => expect(one()!.status.is).not.toBe('comments'));
  });

  test('a comment that comes in between the two questions of a look joins the round of the check that failed', async () => {
    pull.runs = [{ name: 'lint', conclusion: 'FAILURE' }]; // From before, so each look asks about the checks too.
    await run(rare());
    const on = await turnedOn();
    works(async (input) => {
      if (turns.length === 1) await expect(answers(input, { comment: 1 }, { comment: 2 })).rejects.toThrow('no comment 2');
      write('a.txt', 'better\n', input.repositories[0].folder);
      await answersAll(input);
    });
    const look = held('Full');
    pull.title = 'Keep it warmer';
    await look.isThere;
    fails('test');
    const thread = says('Make it better.');
    look.go();
    await ended(on);
    expect(rounds(on)[0]).toMatchObject({ comments: [{}], checks: [{ name: 'test' }] });
    expect([turns.length, thread.comments.length]).toEqual([2, 2]);
  });
});

test('while nobody is signed in to GitHub the Inbox has one row for it, whatever else waits for that, and only where agents are on', async () => {
  const on = await turnedOn();
  const waits = () => on.client.state.plugins.find(({ id }) => id === 'git')!.waits ?? [];
  expect(waits()).toEqual([]);
  says('Make it better.');
  github.fail(/./, 'signed-out', 100_000);
  await eventually(() => expect(waits()).toMatchObject([{ id: 'sign-in', problem: { message: 'You are not signed in to GitHub.' } }]));
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: false });
  await eventually(() => expect(waits()).toEqual([]));
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true });
  await eventually(() => expect(waits()).toHaveLength(1));
  github.faults.length = 0;
  await eventually(() => expect(waits()).toEqual([]));
});

test('what waits for the user without a card is in the Inbox as in the list, and goes when it is over or the user wants nothing there', async () => {
  const on = await turnedOn();
  const waits = () => (on.client.state.plugins.find(({ id }) => id === 'git')!.waits ?? []).map(({ group, title, projectId, source }) => ({ group, title, projectId, number: source?.number }));
  pull.decision = 'APPROVED';
  const row = [{ group: 'to-merge', title: 'Ready to merge', projectId: on.projectId, number: 7 }];
  await eventually(() => expect([on.one()!.status, waits()]).toEqual([{ is: 'to-merge' }, row]));
  await on.client.call(plugin, 'setPull', { url: URL, own: 'nothing' });
  await eventually(() => expect(waits()).toEqual([]));
  await on.client.call(plugin, 'setPull', { url: URL, own: null });
  await eventually(() => expect(waits()).toEqual(row));
  pull.state = 'MERGED';
  await eventually(() => expect(waits()).toEqual([]));
});

describe('the agent is at its limit', () => {
  /** So many milliseconds later than it is. A test that waits for an end by the real clock fails on a busy computer. */
  function clock() {
    const real = Date.now;
    let later = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + later);
    return (time: number) => void (later = time);
  }
  afterEach(() => void vi.restoreAllMocks());

  const HOUR = 3600_000;
  const other = { agentId: 'codex', modelId: null, effortId: null };
  async function full(end: number) {
    await run(plugin, twoAgents);
    const on = await turnedOn();
    works((input, events) => (input.modelId !== 'fake-codex' && Date.now() < end ? Promise.reject(atLimit('Fake agent', '', end)) : fixes(input, events)));
    const thread = says('Make it better.');
    await eventually(() => expect(on.one()!.problem).toMatchObject({ code: 'agent-at-limit', until: end, fix: 'Puffin goes on by itself when that is over.' }));
    expect(on.one()!.status).toEqual({ is: 'agent-limit', agent: 'Fake agent', until: end });
    const rows = () => inboxOf(on.client.state, Date.now()).now.filter(({ kind }) => kind === 'agent-limit');
    await eventually(() => expect(rows()).toHaveLength(1));
    const chatId = on.one()!.workId!;
    expect(rows()[0]!.all.map((one) => one.chatId)).toEqual([chatId]);
    return { on, thread, rows, chats: [{ chatId, turnId: on.client.chat(chatId).turns.at(-1)!.id }] };
  }

  test('a round waits for the end without another turn, whatever the user chooses meanwhile, and goes on by itself', async () => {
    const waited = clock();
    const end = Date.now() + HOUR;
    const { on, rows, chats } = await full(end);
    expect(await on.client.ask('goOnLater', { chats, isOn: true })).toEqual({ refused: [] });
    await eventually(() => expect(rows()).toEqual([]));
    await on.client.call(plugin, 'setPullsForAll', { leavesPart: false }); // Everything is judged again.
    await sleep(400);
    expect(turns).toHaveLength(1);
    waited(HOUR);
    await ended(on);
    expect([turns.length, commits()]).toEqual([2, 2]);
  }, 60_000);

  test('another agent does it when the user chooses that, and the row goes', async () => {
    const { on, thread, rows, chats } = await full(Date.now() + HOUR);
    expect(await on.client.ask('goOnWith', { chats, ...other })).toEqual({ refused: [] });
    await ended(on);
    expect(turns.map(({ modelId }) => modelId === 'fake-codex')).toEqual([false, true]);
    expect([thread.resolved, on.one()!.own!.agent?.agentId, rows()]).toEqual([true, 'codex', []]);
    expect((await on.client.ask('goOnWith', { chats, ...other })).refused).toHaveLength(1);
    expect(commits()).toBe(2);
  });

  test('without an end nothing tries for half an hour, then it goes on by itself; sooner when the agent works again', async () => {
    let isFull = true;
    const on = await turnedOn();
    const mine = () => turns.filter(({ prompt }) => !prompt?.startsWith('job'));
    works((input, events) => (isFull ? Promise.reject(atLimit('Fake agent', '', null)) : input.prompt?.startsWith('job') ? Promise.resolve() : fixes(input, events)));
    const waits = async (tried: number) => {
      await eventually(() => expect([mine().length, on.one()!.status]).toEqual([tried, { is: 'agent-limit', agent: 'Fake agent', until: null }]));
      await sleep(500);
      expect(mine()).toHaveLength(tried);
    };
    says('Make it better.');
    await waits(1);
    expect(inWords(on.one()!.status)).toBe('Waits for Fake agent, and tries again later');
    const waited = clock();
    waited(29 * 60_000);
    await waits(1);
    waited(31 * 60_000);
    await waits(2); // Once, and it waits again.
    isFull = false;
    const { modelId } = mine()[0]!;
    await on.client.ask('startChat', { projectId: on.projectId, agentId: 'fake', modelId, effortId: null, text: 'job' });
    await ended(on);
    expect([mine().length, commits()]).toEqual([3, 2]);
  }, 60_000);

  test('after a limit three chats of an agent work at a time, with those on pull requests; those of the user go first', async () => {
    const waited = clock();
    const end = Date.now() + HOUR;
    const open: (() => void)[] = [];
    const began: string[] = [];
    const on = await turnedOn();
    works(async (input, events) => {
      if (Date.now() < end) throw atLimit('Fake agent', '', end);
      const isJob = input.prompt === null; // It goes on with what was asked before.
      began.push(isJob ? 'job' : 'round');
      if (isJob) await new Promise<void>((done) => open.push(done));
      else await fixes(input, events);
    });
    const chats: { chatId: string; turnId: string }[] = [];
    for (let at = 0; at < 4; at++) {
      const { chatId } = await on.client.ask('startChat', { projectId: on.projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: `job ${at}` });
      await eventually(() => expect(on.client.chat(chatId).turns.at(-1)?.problem?.code).toBe('agent-at-limit'));
      chats.push({ chatId, turnId: on.client.chat(chatId).turns.at(-1)!.id });
    }
    await on.client.ask('goOnLater', { chats, isOn: true });
    waited(HOUR);
    await eventually(() => expect(open).toHaveLength(3), 30_000);
    says('Make it better.');
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'turn' }));
    // It stays so, also while it looks again whether there is a place.
    const said = new Set<string>();
    for (let look = 0; look < 50; look++) {
      said.add(on.one()!.status.is);
      await sleep(10);
    }
    expect([...said]).toEqual(['turn']);
    expect(began).toHaveLength(3);
    open.shift()!();
    await eventually(() => expect(open).toHaveLength(3));
    expect(began.slice(3)).toEqual(['job']);
    open.shift()!();
    await ended(on);
    expect(began.slice(4)).toEqual(['round']);
    for (const done of open) done();
  }, 90_000);

  test('the words say until when, with the day when it is not today', () => {
    const at = (days: number) => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 18).getTime(); };
    const said = (until: number) => inWords({ is: 'agent-limit', agent: 'Claude Code', until });
    expect(said(at(0))).toBe('Waits for Claude Code until 18:00');
    expect(said(at(2))).toMatch(/^Waits for Claude Code until [A-Z][a-z]{2} 18:00$/);
    expect(said(at(20))).toMatch(/^Waits for Claude Code until \d+ [A-Z][a-z]+ 18:00$/);
    expect(ballOf({ is: 'agent-limit', agent: 'Claude Code', until: null })).toBe('agent');
  });
});

describe('stopping it', () => {
  const waits = () => {
    let go!: () => void;
    const until = new Promise<void>((done) => (go = done));
    works(async (input) => {
      if (turns.length === 1) await until;
      await fixes(input, undefined as never);
    });
    return go;
  };

  test('while everything is paused nothing goes out, also after a restart; after Go on it is judged again', async () => {
    const on = await turnedOn();
    const go = waits();
    const [thread, other] = [says('Make it better.'), says('Not this.')];
    works(async (input) => {
      write('a.txt', 'better\n', input.repositories[0].folder);
      if (turns.length === 1) await on.client.call(plugin, 'pausePulls', { isPaused: true });
      await answers(input, { comment: 1 }, { comment: 2, kind: 'answer' });
    });
    go();
    await eventually(() => expect(turns).toHaveLength(1));
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'paused' }));
    await eventually(() => expect(rounds(on)[0]!.state).toBe('sending')); // Its work is there, and waits.
    await sleep(300);
    expect([commits(), thread.comments.length]).toEqual([1, 1]);
    stop();
    await run();
    const client = await online();
    const one = await follow(client);
    await eventually(() => expect(one()?.status).toEqual({ is: 'paused' }));
    await sleep(300);
    expect(commits()).toBe(1);
    other.resolved = true;
    await client.call(plugin, 'pausePulls', { isPaused: false });
    await client.ask('loadChat', { chatId: one()!.chat!.chatId });
    await ended({ ...on, client, one });
    expect([commits(), thread.comments.length, other.comments.length]).toEqual([2, 2, 1]);
  });

  test.each(['goes on', 'stops'])('paused between the push and its answers, the answers wait, also when the engine %s; after Go on they are there once', async (how) => {
    const on = await turnedOn();
    works(async (input) => {
      write('a.txt', 'better\n', input.repositories[0].folder);
      await answers(input, {});
    });
    writeFileSync(join(repo.git, 'hooks/post-receive'), '#!/bin/sh\ntouch came\nsleep 1\n', { mode: 0o755 });
    const thread = says('Make it better.');
    await eventually(() => expect(existsSync(join(repo.git, 'came'))).toBe(true));
    await on.client.call(plugin, 'pausePulls', { isPaused: true });
    let { client, one } = on;
    if (how === 'stops') {
      stop();
      await run();
      client = await online();
      one = await follow(client);
    }
    await eventually(() => expect(one()?.status).toEqual({ is: 'paused' }));
    await sleep(1500);
    expect([commits(), thread.comments.length, thread.resolved]).toEqual([2, 1, false]);
    await client.call(plugin, 'pausePulls', { isPaused: false });
    await eventually(() => expect(thread.resolved).toBe(true));
    await sleep(300);
    expect([commits(), thread.comments.length, turns.length]).toEqual([2, 2, 1]);
  });

  test('a round that the pause held before anything went asks after a restart, when the user wants to be asked now', async () => {
    const on = await turnedOn();
    works(async (input) => {
      write('a.txt', 'better\n', input.repositories[0].folder);
      await on.client.call(plugin, 'pausePulls', { isPaused: true });
      await answers(input, {});
    });
    says('Make it better.');
    await eventually(() => expect(rounds(on)[0]).toMatchObject({ state: 'sending' }));
    await sleep(300);
    stop();
    await run();
    const client = await online();
    const one = await follow(client);
    await eventually(() => expect(one()?.status).toEqual({ is: 'paused' }));
    await client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'prepare' });
    await client.call(plugin, 'pausePulls', { isPaused: false });
    await client.ask('loadChat', { chatId: one()!.chat!.chatId });
    await asked({ ...on, client, one }, 'ready');
    expect(commits()).toBe(1);
  });

  // 1 and 2 are looks at what came in meanwhile, and 3 is the one right before the answer goes.
  test.each((['prepare', 'nothing'] as const).flatMap((own) => [1, 2, 3].map((at) => [own, at] as const)))('the user chooses “%s” during look %i of a round that is ready to go: nothing goes', async (own, at) => {
    const on = await turnedOn();
    works((input) => answers(input, { kind: 'answer', text: 'Because it is warmer.' }));
    let looks = 0;
    github.holds = (name) => (name === 'Full' && turns.length === 1 && ++looks === at ? on.client.call(plugin, 'setPull', { url: URL, own }).then(() => {}) : undefined);
    const thread = says('Why?');
    if (own === 'prepare') await asked(on, 'ready');
    else await eventually(() => expect(itemsIn(on.client, homeOf(on)).find(({ kind }) => kind === 'round')).toMatchObject({ state: 'stopped' }));
    await sleep(300);
    expect([looks >= at, thread.comments.length, turns.length]).toEqual([true, 1, 1]);
    github.holds = () => undefined;
  });

  test('the same for a push: chosen while Puffin asks the remote, nothing is pushed', async () => {
    let looks = 0;
    stop();
    await run({
      ...plugin,
      start: (host) => plugin.start({ ...host, remote: { ...host.remote, tip: async (...place) => {
        const there = await host.remote.tip(...place);
        if (turns.length === 1 && looks++ === 0) await on.client.call(plugin, 'setPull', { url: URL, own: 'prepare' });
        return there;
      } } }),
    });
    const on = await turnedOn();
    works(fixes);
    says('Make it better.');
    await asked(on, 'ready');
    await sleep(300);
    expect([looks, commits()]).toEqual([1, 1]);
  });

  test('an agent that is still at work when the user pauses is shown as at work', async () => {
    const on = await turnedOn();
    const go = waits();
    says('Make it better.');
    await eventually(() => expect(turns).toHaveLength(1));
    await on.client.call(plugin, 'pausePulls', { isPaused: true });
    await sleep(200);
    expect(on.one()!.status).toMatchObject({ is: 'works' });
    go();
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'paused' }));
  });

  test('a yes of the user goes out while it is paused', async () => {
    const on = await turnedOn('prepare');
    const thread = says('Make it better.');
    const card = await asked(on, 'ready');
    await on.client.call(plugin, 'pausePulls', { isPaused: true });
    await answer(on, card);
    await ended(on);
    expect([commits(), thread.comments.length, thread.resolved]).toEqual([2, 2, true]);
  });

  test('turned off, the agent stops and nothing goes; turned on again, that comment is from before', async () => {
    const on = await turnedOn();
    const go = waits();
    const thread = says('Make it better.');
    await eventually(() => expect(turns).toHaveLength(1));
    await on.client.call(plugin, 'setPull', { url: URL, own: 'nothing' });
    go();
    await eventually(() => expect(rounds({ ...on, one: () => ({ ...on.one()!, chat: { chatId: homeOf(on), turnId: null, itemId: null } }) })[0]!.state).toBe('stopped'));
    await sleep(300);
    expect([commits(), thread.comments.length]).toEqual([1, 1]);
    await on.client.call(plugin, 'setPull', { url: URL, own: 'by-itself' });
    await eventually(() => expect(on.one()!.before).toMatchObject({ comments: 1, checks: 0 }));
    await sleep(200);
    expect(turns).toHaveLength(1);
  });
  const homeOf = ({ client }: On) => [...client.state.chats.values()].map(({ chat }) => chat.forPull?.chatId).find((id) => id)!;

  test.each([['chat', false], ['chat', true], ['project', false], ['project', true]] as const)('its %s is removed when the push is there and the answers are not: they come (engine starts again: %s)', async (what, isCut) => {
    const on = await turnedOn();
    github.fail(/replies/, 'away', 1000);
    const thread = says('Make it better.');
    await eventually(() => expect(github.faults[0]!.times).toBeLessThan(1000));
    const chatId = on.home();
    if (what === 'chat') await on.client.ask('removeChat', { chatId });
    else await on.client.ask('removeProject', { projectId: on.projectId });
    if (isCut) {
      stop();
      await run();
    }
    github.faults.length = 0;
    await eventually(() => expect(thread.resolved).toBe(true));
    const client = isCut ? await online() : on.client;
    if (what === 'project') await client.ask('restoreProject', { projectId: on.projectId });
    else await client.ask('restoreChat', { chatId });
    await client.ask('loadChat', { chatId });
    // It is in the same chat, and all of it is there once.
    await eventually(() => expect(client.chat(chatId).items.find(({ kind }) => kind === 'round')).toMatchObject({ state: 'done' }));
    expect([turns.length, commits(), thread.comments.length]).toEqual([1, 2, 2]);
    expect([...client.state.chats.values()].filter(({ chat }) => !chat.forPull)).toHaveLength(1);
  });

  test('a merged one is done, and what waited goes away', async () => {
    const on = await turnedOn('prepare');
    says('Make it better.');
    const card = await asked(on, 'ready');
    pull.state = 'MERGED';
    await eventually(() => expect(on.one()!.status).toEqual({ is: 'merged' }));
    await eventually(() => expect(on.client.chat(card.chatId).items.find(({ id }) => id === card.id)).toMatchObject({ state: 'dropped' }));
    expect(commits()).toBe(1);
  });
});

describe('a watch of its own after agents were on and off again', () => {
  const watch = ({ client, repositoryId, projectId }: On, more: object = {}) => client.call(plugin, 'watch', { repositoryId, number: 7, projectId, ...agentIds, mostRounds: 5, limit: null, signature: null, comments: [], asksFirst: true, ...more }).then(({ chatId }) => chatId);
  const off = ({ client, repositoryId }: On) => client.call(plugin, 'setPulls', { repositoryId, isOn: false });
  const watches = async (client: TestClient) => {
    const values = await client.watch(plugin, 'watches', {});
    return () => last(values)!.watches.map(({ chatId, asksFirst, state }) => ({ chatId, asksFirst, state }));
  };
  const itemOf = (client: TestClient, chatId: string, why: WatchItem['why']) => itemsIn(client, chatId).find((item): item is WatchItem => item.kind === 'watch' && item.why === why && item.state === 'open');

  test('while they are on it is refused; then it begins, asks first, and is still there after a restart', async () => {
    const on = await turnedOn();
    expect(await refusal(watch(on))).toBe('Agents are on for this pull request already.');
    // A look of the list is on its way when the watch takes its place.
    const look = held('Full');
    const thread = says('Make it better.');
    await look.isThere;
    await off(on);
    const chatId = await watch(on, { comments: [thread.comments[0]!.id] });
    look.go();
    await eventually(() => expect(itemOf(on.client, chatId, 'ready')).toBeDefined());
    const all = await watches(on.client);
    expect(all()).toEqual([{ chatId, asksFirst: true, state: 'needs-you' }]);
    // Agents go by themselves again in the rest of the project, and the choice for this one stays.
    await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true });
    await sleep(400);
    stop();
    await run();
    const client = await online();
    await client.ask('loadChat', { chatId });
    const now = await watches(client);
    expect(now()).toEqual([{ chatId, asksFirst: true, state: 'needs-you' }]);
    await sleep(400);
    expect([turns.length, commits(), thread.comments.length, await wentOut(client)]).toEqual([1, 1, 1, []]);
    const item = itemOf(client, chatId, 'ready')!;
    await client.call(plugin, 'answerWatch', { ...naming(item), goOn: true, text: null, also: [], ...namedIn(client, item) });
    await eventually(() => expect(thread.resolved).toBe(true));
    expect([commits(), thread.comments.length]).toEqual([2, 2]);
  });

  test('a look from before that fails after it changes nothing of the watch, also when agents are on again', async () => {
    const on = await turnedOn();
    github.fail(/^Full$/, 'away');
    const look = held('Full');
    says('Make it better.');
    await look.isThere;
    await off(on);
    // After its beginning the watch hears nothing any more, so it stores nothing that would hide this.
    let isBegun = false;
    github.holds = (name) => (name === 'Short' || (name === 'Full' && isBegun) ? new Promise<void>(() => {}) : void (isBegun ||= name === 'Full'));
    const chatId = await watch(on);
    await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true });
    look.go();
    await sleep(400);
    stop();
    github.holds = () => undefined;
    await run();
    const now = await watches(await online());
    expect(now()).toMatchObject([{ chatId, asksFirst: true }]);
  });

  test('a question from before about somebody new goes, because the watch asks its own', async () => {
    const on = await turnedOn();
    says('Do this.', 'ravi');
    const card = await asked(on, 'stranger');
    await off(on);
    const chatId = await watch(on);
    await eventually(() => expect(on.client.chat(card.chatId).items.find(({ id }) => id === card.id)).toMatchObject({ state: 'dropped' }));
    says('And this.', 'ravi');
    await eventually(() => expect(itemOf(on.client, chatId, 'stranger')).toBeDefined());
  });

  test('what waited for a yes from before can not go out any more', async () => {
    const on = await turnedOn('prepare');
    const thread = says('Make it better.');
    const before = await asked(on, 'ready');
    const named = namedIn(on.client, before);
    await off(on);
    const chatId = await watch(on, { asksFirst: false });
    expect(await refusal(on.client.call(plugin, 'answerWatch', { ...naming(before), goOn: true, text: null, also: [], ...named }))).toBe('This was already answered, or watching ended.');
    await sleep(400);
    expect([commits(), thread.comments.length]).toEqual([1, 1]); // It was there already, and nobody chose it.
    says('And this.');
    await eventually(() => expect(itemsIn(on.client, chatId).find(({ kind }) => kind === 'round')).toMatchObject({ state: 'done' }));
    expect([commits(), thread.comments.length]).toEqual([2, 1]);
  });

  test.each(['is still sent', 'waits for the user'])('a round of which a part is there and that %s goes first', async (how) => {
    const on = await turnedOn();
    const waits = how === 'waits for the user';
    let go = () => {};
    if (waits) github.fail(/replies/, 'away', 1000);
    else github.holds = (name) => {
      if (!/replies/.test(name)) return undefined;
      github.holds = () => undefined;
      return new Promise<void>((over) => (go = over));
    };
    const thread = says('Make it better.');
    if (waits) await asked(on, 'unknown-send');
    else await eventually(() => expect(github.calls.some((name) => /replies/.test(name))).toBe(true));
    const { title } = on.client.state.chats.get(on.home())!.chat;
    const card = cards(on).find(({ state }) => state === 'open');
    await off(on);
    const { repositoryId, projectId } = on;
    const answer = await on.client.request('callPlugin', { pluginId: 'git', name: 'watch', params: { repositoryId, number: 7, projectId, ...agentIds, mostRounds: 5, limit: null, signature: null, comments: [] } });
    expect(answer).toMatchObject({ problem: waits
      ? { message: 'A round from when agents were on waits for your answer. A part of it is on GitHub already.', fix: `Answer it in the chat “${title}”, and start watching after that.` }
      : { message: 'Puffin still sends the rest of a round from when agents were on. A part of it is on GitHub already.', fix: `Look at it in the chat “${title}”, and start watching when it is done.` } });
    github.faults.length = 0;
    go();
    if (waits) await on.client.call(plugin, 'answerWatch', { ...naming(card!), goOn: true, text: null, also: [], ...namedIn(on.client, card!) });
    await eventually(() => expect(thread.resolved).toBe(true));
    await eventually(async () => expect(await refusal(watch(on))).toBe('It was done.'));
    await sleep(300);
    expect([turns.length, commits(), thread.comments.length]).toEqual([1, 2, 2]);
  });
});

test('the engine can stop at each step, and all is there once', async () => {
  for (const [index, at] of [/replies/, /^Resolve$/, /requested_reviewers/].entries()) {
    pull.asked = [];
    await turnedOn();
    const before = { commits: commits(), requests: pull.requests?.length ?? 0, turns: turns.length };
    works(async (input) => {
      write('a.txt', `${turns.length}\n`, input.repositories[0].folder);
      await answers(input, {});
    });
    let hasStopped = false;
    github.after = (name) => {
      if (hasStopped || !at.test(name)) return;
      hasStopped = true;
      stop();
    };
    const thread = says('Make it better.');
    await eventually(() => expect(hasStopped).toBe(true));
    await sleep(100);
    await run();
    await eventually(() => expect(thread.resolved).toBe(true));
    await eventually(() => expect(pull.requests!.length).toBeGreaterThan(before.requests));
    await sleep(300);
    expect([commits(), thread.comments.length]).toEqual([before.commits + 1, 2]);
    const client = await online();
    expect(await wentOut(client, 'Keep it warm', 'Make it better', 'I changed it')).toEqual(Array.from({ length: index + 1 }, () => ['push', 'answer', 'solve', 'ask-review'].map((what) => `itself: ${what}`)).flat());
    client.close();
    github.after = () => {};
  }
});

test('somebody new is asked about once in a repository, and counts in all of it after a yes', async () => {
  const other: Pull = { ...pull, number: 8, head: 'cool', threads: [], comments: [], verdicts: [], reviews: [] };
  git('push', '-q', 'origin', 'warm:cool');
  repo.pulls.push(other);
  const on = await turnedOn();
  await eventually(() => expect(on.one(8)).toBeDefined());
  says('Do this.', 'ravi');
  const card = await asked(on, 'stranger');
  const there = says('And this.', 'ravi', other);
  await sleep(300);
  expect(turns).toHaveLength(0);
  await answer(on, card, { also: ['ravi'] });
  await eventually(() => expect(there.comments).toHaveLength(2));
  expect([...on.client.state.chats.values()].flatMap(({ chat }) => on.client.chat(chat.id).items).filter((item) => item.kind === 'watch' && item.why === 'stranger')).toHaveLength(1);
});

test('two at a time, and none when the week is for the user', async () => {
  for (const number of [8, 9]) {
    git('push', '-q', 'origin', `warm:b${number}`);
    repo.pulls.push({ ...pull, number, head: `b${number}`, threads: [], comments: [], verdicts: [], reviews: [] });
  }
  const on = await turnedOn();
  await eventually(() => expect(on.one(9)).toBeDefined());
  await eventually(() => expect(github.calls.filter((name) => name === 'Full').length).toBeGreaterThan(2));
  const go: (() => void)[] = [];
  works(async (input) => {
    await new Promise<void>((done) => go.push(done));
    await fixes(input, undefined as never);
  });
  const threads = repo.pulls.map((one) => says('Make it better.', 'noor', one));
  const status = () => [7, 8, 9].map((number) => on.one(number)!.status.is).sort();
  await eventually(() => expect(status()).toEqual(['turn', 'works', 'works']));
  await eventually(() => expect(turns).toHaveLength(2));
  await sleep(200);
  expect(turns).toHaveLength(2);
  go[0]!();
  await eventually(() => expect(turns).toHaveLength(3));
  await on.client.call(plugin, 'setPullsForAll', { leavesPart: true });
  go[1]!();
  go[2]!();
  await eventually(() => expect(threads.every(({ resolved }) => resolved)).toBe(true));
  replies(threads[0]!, 'More.');
  await eventually(() => expect(on.one()!.problem?.message).toContain('91% of the week'));
  expect(turns).toHaveLength(3);
});

describe('the chat that Puffin makes for one from outside it', () => {
  const ofChat = () => turns.filter(({ isAlone }) => !isAlone);
  const folderOf = ({ client }: On, chatId: string) => client.state.chats.get(chatId)!.chat.repositories[0]!.worktree!.folder;
  const resultIn = ({ client }: On, chatId: string) => client.chat(chatId).items.findLast((item): item is ResultItem => item.kind === 'result')!;
  /** After one round, so that the pull request has a commit that the user does not have. */
  async function afterRound() {
    const on = await turnedOn();
    says('Make it better.');
    await ended(on);
    works((input, events) => {
      if (input.isAlone) return fixes(input, events);
      write('mine.txt', `${ofChat().length}\n`, input.repositories[0].folder);
    });
    return { on, chatId: on.home() };
  }
  async function writes(on: On, chatId: string, text = 'Go on with it.') {
    const before = on.client.chat(chatId).turns.length;
    await on.client.ask('sendMessage', { chatId, text });
    await eventually(() => {
      const all = on.client.chat(chatId).turns;
      expect(all.length).toBeGreaterThan(before);
      expect(all.at(-1)!.state).not.toBe('working');
    });
  }

  test('begins on the newest commit of the pull request, with the setup on what the user has, and without what its project starts', async () => {
    write('.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: './own.sh' }] }] }, permissions: { allow: ['Bash(ls)'], deny: ['Bash(rm)'] } }));
    write('.mcp.json', JSON.stringify({ mcpServers: { own: { command: './own.sh' } } }));
    const { on, chatId } = await afterRound();
    await on.client.ask('updateRepository', { repositoryId: on.repositoryId, setup: 'ls > listed.txt' });
    await writes(on, chatId);
    const folder = folderOf(on, chatId);
    expect([gitIn(folder, 'rev-parse', 'HEAD'), read('a.txt', folder), read('warm.txt', folder)]).toEqual([tip(), 'better\n', 'warm\n']);
    expect(read('listed.txt', folder)).not.toContain('warm.txt');
    const [{ repositories: [given], about }] = ofChat() as [TurnInput];
    expect(given.servers).toEqual([]);
    expect(given.settings.map((text): unknown => JSON.parse(text))).toEqual([{ permissions: { deny: ['Bash(rm)'] }, sandbox: { filesystem: { denyRead: [], denyWrite: [] } } }]);
    expect(about).toContain('made from pull request 7 of the user');
    expect(resultIn(on, chatId).repositories[0]!.files.map(({ path }) => path)).toEqual(['mine.txt']);
  });

  test('its work goes into the branch of the pull request once that has the newest commits, and nowhere else', async () => {
    const { on, chatId } = await afterRound();
    const main = git('rev-parse', 'main');
    await writes(on, chatId);
    const accept = () => on.client.ask('acceptResult', naming(resultIn(on, chatId)));
    expect(await refusal(accept())).toContain('Your branch warm does not have the newest commits');
    expect(commits()).toBe(2);
    git('fetch', '-q', 'origin', 'warm:warm');
    await accept();
    expect([git('rev-parse', 'warm^'), git('diff', '--name-only', 'warm^', 'warm'), git('rev-parse', 'main')]).toEqual([tip(), 'mine.txt', main]);
  });

  test('makes that branch when the user does not have it, and a round after it and work in the chat both stay', async () => {
    git('branch', '-D', 'warm');
    const { on, chatId } = await afterRound();
    const before = tip();
    await writes(on, chatId);
    await on.client.ask('acceptResult', naming(resultIn(on, chatId)));
    expect(resultIn(on, chatId).repositories[0]!.accepted).toMatchObject({ branch: 'warm', isNewBranch: true });
    const accepted = git('rev-parse', 'warm');
    expect(git('rev-parse', 'warm^')).toBe(before);
    // The user did not push that yet. The round does not know of it, and leaves it as it is.
    works(async (input) => {
      write('b.txt', 'round\n', input.repositories[0].folder);
      await answers(input, {});
    });
    says('And this.');
    await ended(on, 2);
    expect([gitIn(repo.git, 'rev-parse', 'warm^'), git('rev-parse', 'warm'), gitIn(folderOf(on, chatId), 'rev-parse', 'HEAD')]).toEqual([before, accepted, accepted]);
    const round = tip();
    expect(() => git('push', '-q', 'origin', 'warm')).toThrow();
    git('fetch', '-q', 'origin', 'warm');
    git('switch', '-q', 'warm');
    git('merge', '-q', '-m', 'Both', 'FETCH_HEAD');
    git('push', '-q', 'origin', 'warm');
    expect(gitIn(repo.git, 'merge-base', '--is-ancestor', round, 'warm')).toBe('');
    expect([read('mine.txt'), read('b.txt')]).toEqual(['1\n', 'round\n']);
  });

  test('begins on the commit of that moment when the first try did not get through, and never runs the setup on it', async () => {
    const { on, chatId } = await afterRound();
    await on.client.ask('updateRepository', { repositoryId: on.repositoryId, setup: 'ls > listed.txt; exit 1' });
    await writes(on, chatId);
    expect(ofChat()).toHaveLength(0);
    // Somebody else pushes meanwhile.
    git('fetch', '-q', 'origin', 'warm:warm');
    git('switch', '-q', 'warm');
    write('later.txt', 'later\n');
    git('add', '.');
    git('commit', '-qm', 'Later');
    git('push', '-q', 'origin', 'warm');
    git('switch', '-q', 'main');
    await on.client.ask('updateRepository', { repositoryId: on.repositoryId, setup: 'ls > listed.txt' });
    await on.client.ask('continueChat', { chatId });
    await eventually(() => expect(ofChat()).toHaveLength(1));
    const folder = folderOf(on, chatId);
    expect([gitIn(folder, 'rev-parse', 'HEAD'), read('later.txt', folder)]).toEqual([tip(), 'later\n']);
    expect(read('listed.txt', folder)).not.toMatch(/warm|later/);
  });

  test('begins on the commit of the user when the branch is gone, and says when it cannot be reached', async () => {
    const { on, chatId } = await afterRound();
    const away = `${repo.git}.away`;
    renameSync(repo.git, away);
    await writes(on, chatId);
    expect(ofChat()).toHaveLength(0);
    renameSync(away, repo.git);
    gitIn(repo.git, 'branch', '-D', 'warm');
    await on.client.ask('continueChat', { chatId });
    await eventually(() => expect(ofChat()).toHaveLength(1));
    expect(gitIn(folderOf(on, chatId), 'rev-parse', 'HEAD')).toBe(git('rev-parse', 'main'));
    expect(on.client.state.chats.get(chatId)!.chat.repositories[0]).not.toHaveProperty('onPull');
  });
});
