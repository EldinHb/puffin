import { ProblemError } from '../../protocol/index.ts';
import type { Plan, Step, TeamCalls, TurnEvents } from './agent.ts';
import { atLimit } from './subscription.ts';

/** What the fake agent can do in a turn. */
export interface Hands {
  say: (text: string) => Promise<void>;
  step: (doing: Pick<Step, 'action' | 'title' | 'detail' | 'note' | 'helper'>, output: string | null) => Promise<void>;
  approve: (ask: Parameters<TurnEvents['approve']>[0]) => Promise<boolean>;
  ask: (question: Parameters<TurnEvents['ask']>[0]) => ReturnType<TurnEvents['ask']>;
}

/** The words that the engine marks as those of other agents. */
export const withoutMarks = (text: string) => text.replaceAll(/<\/?teammate-message>\n?/g, '').trim();

/** What the workers do, by a word in the message of the user. docs/development.md lists them. */
const PLAYS = ['asks the lead', 'asks the user', 'approval', 'overlap', 'red tests', 'message', 'forgets', 'breaks', 'uses up the limit', 'finding', 'slow', 'circle', 'new task', 'more hands', 'shared hands'];

const planFor = (prompt: string): Plan => {
  const plays = PLAYS.filter((word) => prompt.toLowerCase().includes(word));
  const isChain = prompt.toLowerCase().includes('chain');
  const withSecurity = prompt.toLowerCase().includes('security');
  return {
    reason: 'The links and the button do not touch each other, so two agents can work at the same time.',
    tasks: [
      { title: 'Make the links', text: ['Give every garden a link that shows it to others.', ...plays.map((word) => `Play: ${word}.`), ...[...prompt.matchAll(/^- (\/.+?) \(\w+\//gm)].map(([, path]) => `Use ${path}`)].join('\n'), why: 'links that nobody can guess', worker: isChain ? 'Frontend' : 'Backend', after: [] },
      { title: 'Draw the button', text: 'Draw a button “Share” in the header of the garden.', why: 'the keyboard too', worker: 'Frontend', after: isChain ? ['Make the links'] : [] },
      { title: 'Connect the two', text: 'Let the button copy the link.', worker: 'Frontend', after: ['Make the links', 'Draw the button'] },
    ],
    ...(withSecurity && { reviewers: [{ specialist: 'Reviewer' }, { specialist: 'Security', why: 'others get a link' }] }),
    userWords: /^in your words: (.+)$/m.exec(prompt)?.[1] ?? null,
  };
};

/** Plays the lead, the workers and the reviewer of a team. One for each agent. */
export class FakeTeam {
  /** By folder of a worker: the text of its task, and what it played already. */
  private readonly tasks = new Map<string, { text: string; played: Set<string> }>();

  /** True when this turn was one of a team, and is over. */
  async play(folder: string, prompt: string, team: TeamCalls, hands: Hands): Promise<boolean> {
    if (team.role === 'worker') await this.work(folder, prompt, team, hands);
    else if (team.role === 'reviewer') await this.review(prompt, team, hands);
    else if (prompt.startsWith('You lead a team')) await this.lead(prompt, team, hands);
    else if (prompt.toLowerCase().includes('team')) return this.propose(prompt, team, hands);
    else return false;
    return true;
  }

  private async propose(prompt: string, team: TeamCalls, { say }: Hands): Promise<boolean> {
    await say('This has two parts that can be done side by side.');
    try {
      const answer = await team.propose(planFor(prompt));
      if (/^The user (agreed|chose)/.test(answer)) await say('The team begins now.');
      else await say(`Then I do it alone.${/They say: (.*)/s.exec(answer)?.[1] ? ' I keep in mind what you said.' : ''}`);
    } catch (error) {
      if (!(error instanceof ProblemError)) throw error;
      await say(`I do it alone. ${error.message}`);
    }
    return true;
  }

  private async lead(prompt: string, team: TeamCalls, { say, ask }: Hands) {
    if (prompt.includes('The team is done')) return say(`Every garden has a button now that copies its link.${prompt.includes('still open') ? ' The reviewer has a finding that is still open.' : ''}`);
    const asked = /^(\w+) asks: (.*)$/m.exec(prompt);
    if (asked) {
      const [, name, question] = asked as unknown as [string, string, string];
      let text = 'Let a link work for one week.';
      if (question.includes('Nobody has')) {
        team.changeTasks({ add: [{ title: 'Explain it in the help', text: 'Write a page in the help about sharing.', worker: 'Frontend', after: [] }], drop: [], give: [] });
        text = 'Frontend does it now.';
      }
      if (question.includes('more hands') || question.includes('shared hands')) {
        const help = question.includes('shared hands') ? [{ title: 'Explain the button', text: 'Say in the help what the button does.', why: 'knows the button', worker: 'Frontend', after: [] }] : [];
        const answer = await team.propose({ reason: 'The texts are in five languages, and trying them is work for one more.', tasks: [{ title: 'Try the texts', text: 'Try the texts of the button in five languages.', why: 'five languages', worker: 'Tester', after: [] }, ...help] });
        text = answer.startsWith('The user agreed') ? 'Tester does the texts.' : 'Do it alone.';
      }
      if (question.includes('the user')) {
        const { choices, text: own } = await ask({ question: `${name} asks how long a link works.`, options: [{ label: 'One week', description: 'Safer.' }, { label: 'Always', description: 'Easier.' }], multiple: false });
        text = `The user says: ${[...choices, own].filter(Boolean).join(', ')}.`;
      }
      team.message({ to: [name], text, needsAnswer: true });
      return say(`I answered ${name}.`);
    }
    const stuck = /(?:Tell|A message to|so) (\w+) (?:what to do|lets it|waits for you)/.exec(prompt)?.[1];
    if (stuck) {
      team.message({ to: [stuck], text: 'Go on with your task, and hand it in when it is done.', needsAnswer: true });
      return say(`I told ${stuck} to go on.`);
    }
    return say('I take that along when the work is together.');
  }

  private async work(folder: string, prompt: string, team: TeamCalls, { say, step, approve }: Hands) {
    const given = /Your task: (.*)$/s.exec(prompt)?.[1];
    if (given !== undefined) this.tasks.set(folder, { text: given.toLowerCase(), played: new Set() });
    const { text, played } = this.tasks.get(folder) ?? { text: '', played: new Set<string>() };
    /** The first time that this task has that word. */
    const plays = (word: string, times = 1) => {
      const key = Array.from({ length: times }, (_, index) => `${word} ${index}`).find((one) => !played.has(one));
      if (key) played.add(key);
      return text.includes(`play: ${word}`) && key !== undefined;
    };

    await say('I look at the code first.');
    await step({ action: 'read', title: 'Read a file', detail: 'src/garden.ts' }, null);
    if (plays('asks the lead')) {
      team.askLead('How long does a link work?');
      return say('I wait for the answer.');
    }
    if (plays('asks the user')) {
      team.askLead('How long does a link work? Only the user can know this.');
      return say('I wait for the answer.');
    }
    if (text.includes('play: circle')) {
      team.askLead('Which way do you want it?');
      return say('I wait for the answer.');
    }
    if (plays('new task')) {
      team.askLead('Nobody has the page in the help. Who writes it?');
      return say('I wait for the answer.');
    }
    const isShared = plays('shared hands');
    if (plays('more hands') || isShared) {
      team.askLead(isShared ? 'I need shared hands: one more, and Frontend can take the help. Can that be?' : 'I need more hands for the texts. Can someone help?');
      return say('I wait for the answer.');
    }
    if (plays('message')) {
      team.message({ to: ['Frontend'], text: 'The function is called `linkTo(garden)`.', needsAnswer: false });
      await say('I told Frontend what the function is called.');
    }
    if (plays('approval') && !(await approve({ title: 'Run a command', detail: 'npm install nanoid', reason: 'It downloads from the internet.', note: 'For a link that nobody can guess.' }))) await say('Then I do it without.');
    if (plays('uses up the limit')) throw atLimit('Fake agent', '', Date.now() + 2 * 60 * 60_000);
    if (plays('breaks')) throw new ProblemError('agent-failed', 'The fake agent lost its connection.', 'Choose Continue to go on.');
    if (plays('forgets', 2)) return say('This is a good start.');
    if (plays('slow')) for (let part = 1; part <= 10; part++) await step({ action: 'command', title: 'Match the gardens', detail: `part ${part} of 10` }, null);
    await step({ action: 'edit', title: 'Change a file', detail: 'src/links.ts' }, null);
    team.handIn('It works, and has a test.');
    return say('Handed in.');
  }

  private async review(prompt: string, team: TeamCalls, { say, step }: Hands) {
    await step({ action: 'read', title: 'Read what changed', detail: null }, null);
    const isFirst = prompt.includes('This is round 1.');
    team.review(isFirst && prompt.includes('Play: finding') ? [{ task: 'Make the links', text: 'A link of a garden that was removed still works.' }] : []);
    return say('I gave my review.');
  }
}
