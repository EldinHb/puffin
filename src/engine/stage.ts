import { setTimeout as sleep } from 'node:timers/promises';
import { chosenFor, uniqueName, type Agent, type Chat, type Fit, type Item, type LookItem, type Params, type Specialist, type Task, type TeamItem, type Turn } from '../protocol/index.ts';
import { fitted, type Wish } from './fit.ts';
import { newId, type Store } from './store.ts';

// Only for the fake agent: “show: looks” in a message puts a state of specialists on the screen that is hard to reach, and keeps it
// there until Stop. The names are in docs/development.md. What it shows are real records, so a window cannot tell them from others.

export type NewTeamItem = Omit<TeamItem, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'>;
type Yes = NonNullable<Params<'answerTeam'>['answer']>;

export interface StageTurn {
  store: Store;
  chat: Chat;
  turn: Turn;
  agents: Agent[];
  specialists: Specialist[];
  signal: AbortSignal;
  add(item: Omit<LookItem, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> | NewTeamItem): Item;
  say(text: string): void;
  /** Waits for the answer to a plan, and gives what the agent hears of it. */
  ask(item: NewTeamItem): Promise<string>;
  /** Starts a team as after a yes. */
  begin(item: TeamItem, answer: Yes): void;
  /** As “Let them ask” on the card of the team. */
  letAsk(): Promise<unknown>;
}

const MINUTE = 60_000;

/** False when the message asks for nothing of this. */
export async function play(on: StageTurn, prompt: string): Promise<boolean> {
  const name = /^show: (.+)$/im.exec(prompt)?.[1]?.trim().toLowerCase();
  if (!name || !(name in SCENES)) return false;
  await SCENES[name]!(on);
  return true;
}

/** Until the user stops it. */
const stay = ({ signal }: StageTurn) => sleep(24 * 60 * MINUTE, undefined, { signal });

const SCENES: Record<string, (on: StageTurn) => Promise<void>> = {
  look: async (on) => {
    on.say('I let the designer look at it before I change anything.');
    look(on, 'designer', { state: 'done', question: 'Is it clear who can see the shared garden?', why: 'The words are for people who do not know the app.', remarks: REMARKS }, { effort: 'low', why: 'only a few short texts' });
    look(on, 'security', { state: 'working', question: 'Can somebody guess a link?', why: 'Everybody with a link gets in.' });
    on.say('I take over all three. The words are done, and I am moving “Take back” beside the link now.');
    await stay(on);
  },
  looks: async (on) => {
    on.say('Several look at the same time, and each ends in another way.');
    look(on, 'designer', { agentId: 'antigravity', modelId: 'fake-gemini', effortId: null, state: 'done', question: 'How should somebody take a link back?', why: 'The flow is new.', answer: '## One button\n\nPut **Take back** beside the link. After it the dialog says “The link does not work any more”.' });
    look(on, 'reviewer', { state: 'done', question: 'Does this do what was asked?', why: 'It is done.', answer: 'It does.', remarks: ['An old link still works for a minute, because of the cache in `src/share.ts:41`.'], changed: ['src/share.ts', 'src/ui/Share.tsx'], note: 'Fake Codex is not signed in, so an agent that built it also checks it.' });
    look(on, 'tester', { state: 'failed', question: 'Does it work without a connection?', why: 'People use it in the garden.', problem: { code: 'agent-at-limit', message: 'Fake agent is at its limit.', fix: null, until: Date.now() + 90 * MINUTE } });
    look(on, 'backend', { state: 'stopped', question: 'Can this be done without a new table?', why: 'It would save a migration.' });
    look(on, 'security', { state: 'working', question: 'Can somebody guess a link?', why: 'Everybody with a link gets in.' });
    look(on, 'frontend', { state: 'waiting', question: 'Which part has the dialog already?', why: 'I do not want a second one.' });
    await stay(on);
  },
  'asked again': async (on) => {
    on.say('I ask the one who built it.');
    look(on, 'frontend', { state: 'working', question: 'Why is it wider than the screen?', why: 'It made the dialog.', before: 'remembers' });
    look(on, 'backend', { state: 'working', question: 'What happens with a link of last year?', why: 'It made the links.', before: 'fresh' });
    await stay(on);
  },
  'team plan': (on) => propose(on),
  'team plan without codex': (on) => propose({ ...on, agents: on.agents.map((one) => (one.id === 'codex' ? { ...one, problem: { code: 'agent-not-signed-in', message: 'Nobody is signed in to Fake Codex.', fix: null } } : one)) }),
  'team by itself': async (on) => {
    startByItself(on);
    await Promise.resolve();
  },
  'team in full access': (on) => atWorkIn(on, 'full'),
  'team in auto': (on) => atWorkIn(on, 'auto'),
  // After the click that can be taken back.
  'team after let them ask': (on) => atWorkIn(on, 'full', () => on.letAsk()),
  'team at a limit': async (on) => {
    const { store, chat } = on;
    startByItself(on);
    const at = (title: string) => store.tasks(chat.id).find((one) => one.title === title && one.droppedAt === null)!;
    const put = (title: string, change: Partial<Task>) => store.putTask({ ...at(title), ...change });
    const now = Date.now();
    put(DRAW, { startedAt: now - 6 * MINUTE, handedInAt: now - 2 * MINUTE, takenInAt: now - MINUTE, summary: 'One dialog with three states: not shared, shared, and taken back.' });
    for (const title of [LINKS, DIALOG]) {
      const task = at(title);
      put(title, { startedAt: now - MINUTE });
      const worker = store.chat(task.workerId)!;
      store.putChat({ ...worker, lead: { ...worker.lead!, taskId: task.id } });
      work(on, task.workerId, title === LINKS ? 'working' : 'failed');
    }
    const { id: agentId, name: agentName } = on.agents.find(({ id }) => id === 'codex')!;
    const { id, name, models } = on.agents[0]!;
    put(DIALOG, { waitsForAgent: { agentId, agentName, until: now + 90 * MINUTE, instead: { agentId: id, agentName: name, modelId: models[0]!.id, effortId: models[0]!.defaultEffortId } } });
    const { workerId, id: taskId } = at(DRAW);
    store.putMessage({ id: newId(), chatId: chat.id, number: 1, from: workerId, to: [chat.id], taskId, kind: 'handed-in', text: 'One dialog with three states: not shared, shared, and taken back.', needsAnswer: false, createdAt: now - 2 * MINUTE, waitingFor: [], removedAt: null });
    const lead = store.chat(chat.id)!;
    store.putChat({ ...lead, team: { ...lead.team!, messages: 1 } });
    await stay(on);
  },
};

/** Started by itself and wider than Accept edits, with one at work. In Auto, one that builds has a model without it. */
async function atWorkIn(on: StageTurn, mode: 'auto' | 'full', then?: () => Promise<unknown>) {
  startByItself(on, mode);
  const { store, chat } = on;
  const task = store.tasks(chat.id).find((one) => one.title === DRAW && one.droppedAt === null)!;
  store.putTask({ ...task, startedAt: Date.now() - MINUTE });
  const worker = store.chat(task.workerId)!;
  store.putChat({ ...worker, lead: { ...worker.lead!, taskId: task.id } });
  const turnId = work(on, task.workerId, 'working');
  // No program runs for this one, so Stop has to be told to it here.
  on.signal.addEventListener('abort', () => {
    const turn = store.turns(task.workerId).find((one) => one.id === turnId)!;
    store.putTurn({ ...turn, state: 'stopped', stoppedBy: 'user', endedAt: Date.now() });
    for (const item of store.items(task.workerId)) if (item.kind === 'step' && item.state === 'working') store.putItem({ ...item, state: 'done' });
  });
  await then?.();
  await stay(on);
}

const REMARKS = [
  'The dialog says “Shared”, but not with whom. Write “Anyone with the link can see this garden”.',
  '“Take back” is behind the menu. People look for it beside the link, so put it there.',
  'After taking it back nothing changes on the screen. Say “The link does not work any more”.',
];

/** What the lead chose for one, so that its line can be seen. Nothing when the agent of the chat has no such choice. */
function chosen(on: StageTurn, specialist: Specialist, usual: ReturnType<typeof chosenFor>, wish: Wish | undefined, onlyDown: boolean): ReturnType<typeof chosenFor> & { fit?: Fit } {
  const agent = on.agents.find(({ id }) => id === usual.agentId);
  if (!wish || !agent) return usual;
  try {
    return { ...usual, ...fitted(specialist.name, specialist, usual, agent, wish, onlyDown) };
  } catch {
    return usual;
  }
}

function look(on: StageTurn, id: string, given: Pick<LookItem, 'state' | 'question' | 'why'> & Partial<LookItem>, wish?: Wish) {
  const { store, chat, agents } = on;
  const specialist = on.specialists.find((one) => one.id === id)!;
  const { note, fit, ...choice } = chosen(on, specialist, chosenFor(specialist, chat, agents, [chat.agentId]), wish, true);
  const now = Date.now();
  const hasBegun = given.state !== 'waiting';
  const isOver = hasBegun && given.state !== 'working';
  const workerId = newId();
  const item = on.add({
    kind: 'look', specialistId: id, name: specialist.name, workerId, workTurnId: null, ...choice, ...(fit && { fit }), note, before: null, answer: isOver && given.state === 'done' ? '' : null, remarks: [], changed: [], problem: null,
    usage: given.state === 'done' ? { inputTokens: 41_000, cachedTokens: 20_000, outputTokens: 3_000, dollars: 0.21 } : null, startedAt: hasBegun ? now - 48_000 : null, endedAt: isOver ? now : null, ...given,
  }) as LookItem;
  store.write(() => {
    store.putChat({ id: workerId, projectId: chat.projectId, title: specialist.name, ...choice, modeId: chat.modeId, createdAt: now, updatedAt: now, waiting: [], repositories: chat.repositories.map((one) => ({ ...one, access: 'read' as const })), worksInFolder: chat.worksInFolder, limit: null, used: null, rewoundAt: null, removedAt: null, lead: { chatId: chat.id, itemId: item.id, name: specialist.name, specialistId: id, isReviewer: true, taskId: null } });
    store.addInstructions(workerId, specialist.text);
    if (hasBegun) store.putItem({ ...item, workTurnId: work(on, workerId, given.state === 'done' ? 'done' : given.state === 'working' ? 'working' : given.state === 'failed' ? 'failed' : 'stopped', given.problem ?? null) });
  });
}

/** A turn of a hidden chat, with something to read. */
function work({ store }: StageTurn, chatId: string, state: Turn['state'], problem: Turn['problem'] = null): string {
  const now = Date.now();
  const turn: Turn = { id: newId(), chatId, number: store.nextTurnNumber(chatId), state, stoppedBy: state === 'stopped' ? 'user' : null, problem, startedAt: now - 48_000, endedAt: state === 'working' ? null : now, startedBy: 'team', checkpointId: null, checkpointGaps: [], usage: null, models: ['Fake Large'], chosenModel: 'Fake Large', removedAt: null };
  store.putTurn(turn);
  const base = { chatId, turnId: turn.id, createdAt: now };
  store.putItem({ ...base, id: newId(), number: store.nextItemNumber(chatId), kind: 'text', from: 'agent', text: 'I look at the code first.' });
  store.putItem({ ...base, id: newId(), number: store.nextItemNumber(chatId), kind: 'step', action: 'read', title: 'Read a file', detail: 'src/ui/Share.tsx', note: null, helper: null, output: null, state: state === 'working' ? 'working' : 'done' });
  return turn.id;
}

const DRAW = 'Draw how sharing works';
const LINKS = 'Make the links';
const DIALOG = 'Build the dialog';
const TASKS: { id: string; title: string; why: string; text: string; after: string[] }[] = [
  { id: 'designer', title: DRAW, why: 'the flow is new', text: 'What somebody sees who gets the link, and how the owner takes it back. Words for the button, the dialog and the errors. Hand in the flow and the texts.', after: [] },
  { id: 'backend', title: LINKS, why: 'links that nobody can guess', text: 'A link for one garden, only to read. It can be taken back. Function linkTo(garden) in src/share.ts. Done when an old link says that it is gone.', after: [DRAW] },
  { id: 'frontend', title: DIALOG, why: 'three states and the keyboard', text: 'The dialog of the design, in src/ui/Share.tsx, with the texts from it. Done when it works with the keyboard alone.', after: [DRAW] },
  { id: 'tester', title: 'Try it from both sides', why: 'two people use it', text: 'As the owner and as the neighbour: a link that was taken back, twice, and without a connection.', after: [LINKS, DIALOG] },
];

/** `wishes` has, by the id of a specialist, what the lead chose for it. */
function planOf(on: StageTurn, wishes: Record<string, Wish>, onlyDown: boolean): NewTeamItem {
  const { chat, agents, specialists } = on;
  const names: string[] = [];
  const member = (id: string, makers: string[]) => {
    const specialist = specialists.find((one) => one.id === id)!;
    const { note, ...choice } = chosen(on, specialist, chosenFor(specialist, chat, agents, makers), wishes[id], onlyDown);
    const name = uniqueName(specialist.name, names);
    names.push(name);
    return { name, specialistId: id, ...choice, ...(note && { note }), isReviewer: !specialist.mayChange };
  };
  const builders = TASKS.map(({ id }) => member(id, []));
  return {
    kind: 'team',
    note: 'This needs a flow first, and then two parts that can be built side by side.',
    workers: [...builders, member('reviewer', builders.map(({ agentId }) => agentId))],
    tasks: TASKS.map(({ title, why, text, after }, index) => ({ title, why, text, after, worker: builders[index]!.name })),
    withoutAgents: agents.flatMap(({ id, problem }) => (problem ? [{ agentId: id, reason: problem.message }] : [])),
    mode: 'edits',
    suggestedLimit: 10,
    past: { count: 3, least: 2.1, most: 5.8 },
    state: 'open',
    answer: null,
  };
}

async function propose(on: StageTurn) {
  on.say('This needs a flow first, and then two parts that can be built side by side.');
  const answer = await on.ask(planOf(on, { backend: { model: 'strong', why: 'a mistake here lets strangers in' } }, false));
  on.say(answer.startsWith('The user agreed') ? 'The team begins now.' : 'Then I do it alone.');
}

function startByItself(on: StageTurn, mode: Yes['mode'] = 'edits') {
  const plan = planOf(on, { reviewer: { effort: 'medium', why: 'there is little to read' } }, true);
  // One of them has another agent, so that its limit is not that of the others.
  const codex = on.agents.find(({ id }) => id === 'codex')!;
  const workers = plan.workers.map((one) => (one.specialistId === 'frontend' ? { ...one, agentId: codex.id, modelId: codex.models[0]!.id, effortId: codex.models[0]!.defaultEffortId } : one));
  const item = on.add({ ...plan, workers, isByItself: true, state: 'answered', answer: { isStarted: true, text: null, mode } }) as TeamItem;
  on.begin(item, { workers: workers.map(({ name, specialistId, agentId, modelId, effortId }) => ({ name, specialistId, agentId, modelId, effortId })), mode, ...(mode === 'full' && { agreesToFull: true as const }), withReview: true });
  on.say('Five specialists do this together. I bring it to you when it is done.');
}
