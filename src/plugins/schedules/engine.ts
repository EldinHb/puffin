import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { readlinkSync } from 'node:fs';
import type { CallParams, EngineHalf, Host } from '../../plugin-api/index.ts';
import { KEEP_WITH_PROJECT, ProblemError, toProblem, type PluginWait, type Problem } from '../../protocol/index.ts';
import { Followers } from '../followers.ts';
import { FULL_ACCESS, manifest, schedules as contract, type Moment, type Run, type Schedule, type Waits } from './contract.ts';
import { dateInWords, inWords, lastTime, minutesOf, momentOf, nextTimes, wallAt } from './when.ts';

/** Two scheduled runs work at the same time, and the rest waits. */
const AT_ONCE = 2;
/** How often it looks at the clock. There are no timers for a moment, so sleep and a changed clock need no care. */
const LOOK = 15_000;
/** When it did not look for this long, the computer was asleep. Then the network needs a moment. */
const ASLEEP = 60_000;
const SETTLE = 30_000;
/** How often it looks again for an agent with a problem. Each look starts that agent's program. */
const AGENT_AGAIN = 5 * 60_000;
/** Sooner when the user is there, but not at each click. */
const AGENT_SOON = 10_000;
/** What agents say after how to sign in. It is about a chat of the user: a schedule has no such button. */
const THEN_CONTINUE = 'Then choose Continue.';
/** More hours than there are between any two time zones. Who is further ahead had a wrong clock. */
const FURTHEST = 27 * 60;
/** So many runs in a row that fail because nobody is signed in, although the agent says that somebody is, and the next one waits for the user. */
const MOST_SIGNED_OUT = 5;
const KEEP_REMOVED = 24 * 60 * 60_000;
const MOST_RUNS = 200;

export interface Clock {
  now(): number;
  zone(): string;
  /** Calls it again and again, and returns what ends that. */
  every(look: () => Promise<void>): () => void;
}

/** The system is asked each time: a running program does not notice that its user travels. */
function zoneNow(): string {
  try {
    const zone = process.env.TZ || readlinkSync('/etc/localtime').split('/zoneinfo/')[1];
    if (zone) return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    // Not every system has that link. Then the zone of the start has to do.
  }
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export const systemClock: Clock = {
  now: Date.now,
  zone: zoneNow,
  every: (look) => {
    const timer = setInterval(() => void look(), LOOK);
    return () => clearInterval(timer);
  },
};

type Written = Omit<CallParams<typeof contract, 'save'>, 'scheduleId' | 'agreesToFull'>;

interface Stored extends Written {
  id: string;
  isOn: boolean;
  createdAt: number;
  /** Times up to here had their turn. In minutes on the wall. */
  after: number;
  offBecause: string | null;
  /** When Puffin turned it off. */
  offAt?: number;
  removedAt: number | null;
  /** It was not removed by itself but with its project, and comes back with that. */
  wentWithProject?: boolean;
  /** When its agent last said that nobody is signed in. After a yes, runs that failed before this do not count any more. */
  signedOutAt?: number;
  /** Written before the chat starts and gone once its `Run` is there. What a crash leaves here says for which chat to look. */
  starting: { key: string; meantFor: Moment | null } | null;
}

export const schedulesPlugin = (clock: Clock = systemClock) => ({
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    const half = new Schedules(host, clock);
    return {
      calls: {
        preview: ({ when }) => ({ words: inWords(when), next: nextTimes(when, half.wall(), 3).map(momentOf) }),
        save: (params) => half.save(params),
        turn: ({ scheduleId, isOn }) => half.turn(scheduleId, isOn),
        runNow: ({ scheduleId }) => half.runNow(scheduleId),
        remove: ({ scheduleId }) => half.setRemoved(scheduleId, true),
        undoRemove: ({ scheduleId }) => half.setRemoved(scheduleId, false),
      },
      topics: { list: half.list.topic, runs: half.runs.topic },
      running: () => half.running(),
      waits: () => half.waiting(),
      inProject: (projectId) => half.inProject(projectId),
      onProject: (projectId, change) => half.onProject(projectId, change),
      stop: () => half.stop(),
    };
  },
});

class Schedules {
  readonly list = new Followers(() => ({ schedules: [...this.all.values()].filter(isThere).sort((a, b) => a.createdAt - b.createdAt).map((one) => this.shown(one)) }));
  readonly runs = new Followers(({ scheduleId }: { scheduleId: string }) => ({ runs: this.runsOf(scheduleId) }));

  private readonly all = new Map<string, Stored>();
  /** Why a due run waits, by schedule. */
  private readonly waits = new Map<string, Waits>();
  private readonly endClock: () => void;
  private readonly endUser: () => void;
  private readonly endSignedIn: () => void;
  private lookedAt = 0;
  /** When a due run may start, by schedule. After sleep that is a moment later, once for each run. */
  private readonly settles = new Map<string, { meantFor: Moment; at: number }>();
  private agentsAt = 0;
  /** By agent, what it last said about signing in. */
  private readonly signIns = new Map<string, { at: number; problem: Problem | null }>();
  private told = '';
  private isStopped = false;
  /** One thing after another: a start takes a moment, and the next one has to see it. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly host: Host,
    private readonly clock: Clock,
  ) {
    for (const { value } of host.store.list('schedule:')) {
      const one = value as Stored;
      if (one.removedAt !== null && clock.now() - one.removedAt > (one.wentWithProject ? KEEP_WITH_PROJECT : KEEP_REMOVED)) this.forget(one.id);
      else this.all.set(one.id, one);
    }
    void this.look();
    this.endClock = clock.every(() => this.look());
    this.endUser = host.onUser(() => this.userIsHere());
    this.endSignedIn = host.onSignedIn((agentId) => {
      if (this.signIns.get(agentId)?.problem && this.signIns.delete(agentId)) void this.look();
    });
  }

  /** They can have signed in, so an agent that said no is asked again. */
  private userIsHere() {
    const waiting = [...this.signIns].filter(([, { at, problem }]) => problem && Math.abs(this.clock.now() - at) >= AGENT_SOON);
    for (const [agentId] of waiting) this.signIns.delete(agentId);
    if (waiting.length) void this.look();
  }

  stop() {
    this.isStopped = true;
    this.endClock();
    this.endUser();
    this.endSignedIn();
  }

  running(): string[] {
    const on = [...this.all.values()].filter((one) => isThere(one) && one.isOn).length;
    return on ? [on === 1 ? '1 schedule is on' : `${on} schedules are on`] : [];
  }

  /** What never became a chat. A run that asks something is one. */
  waiting(): PluginWait[] {
    return [...this.all.values()].filter(isThere).flatMap((one): PluginWait[] => {
      const { id, name, text, projectId, offBecause, offAt, createdAt } = one;
      const about = { id, projectId, about: name.trim() || text.trim().split('\n')[0]!.slice(0, 60) || 'New schedule', opens: { tabId: 'schedule', about: id } };
      const waits = this.waits.get(id);
      if (offBecause !== null) return [{ ...about, version: `off ${offBecause}`, since: offAt ?? createdAt, title: 'Puffin turned it off', problem: { code: 'invalid', message: offBecause, fix: null }, note: null }];
      const due = this.dueNow(one);
      if (waits?.kind !== 'problem' || due === null) return []; // As in `shown`, so that both change at the same moment.
      return [{ ...about, version: waits.problem.message, since: waits.since, title: 'Cannot start', problem: waits.problem, note: `Meant for ${due.slice(11)}${due.slice(0, 10) === momentOf(this.wall()).slice(0, 10) ? '' : ` on ${dateInWords(due)}`}.` }];
    });
  }

  private dueNow(one: Stored): Moment | null {
    const time = lastTime(one.when, one.after, this.wall());
    return time === null ? null : momentOf(time);
  }

  /** In minutes. */
  wall = () => wallAt(this.clock.now(), this.clock.zone());

  async save({ scheduleId, agreesToFull, ...written }: CallParams<typeof contract, 'save'>) {
    this.check(written);
    await this.checkCopy(written);
    const before = scheduleId === undefined ? undefined : this.get(scheduleId);
    const hasAgreed = before && this.isFull(before) && before.projectId === written.projectId && before.agentId === written.agentId;
    if (this.isFull(written) && !agreesToFull && !hasAgreed) throw new ProblemError('invalid', FULL_ACCESS, 'Say that you agree, or choose another mode.');
    if (before?.isOn) checkCanRun(written, this.wall());
    const hasOtherTimes = JSON.stringify(before?.when) !== JSON.stringify(written.when);
    const one: Stored = {
      id: randomUUID(), isOn: false, createdAt: this.clock.now(), removedAt: null, starting: null, after: 0,
      ...before, ...written, offBecause: null, ...(hasOtherTimes && { after: this.wall() }),
    };
    this.put(one);
    void this.look();
    return { scheduleId: one.id };
  }

  async turn(scheduleId: string, isOn: boolean) {
    if (isOn) await this.checkCopy(this.get(scheduleId));
    const one = this.get(scheduleId);
    if (isOn) checkCanRun(one, this.wall());
    // With "off" the user also leaves off what Puffin turned off.
    if (isOn !== one.isOn || one.offBecause !== null) this.put({ ...one, isOn, offBecause: null, ...(isOn && { after: this.wall() }) });
    return {};
  }

  runNow(scheduleId: string): Promise<{ chatId: string }> {
    return this.inTurn(async () => {
      this.finish(scheduleId);
      const one = this.get(scheduleId);
      if (!one.text.trim()) throw new ProblemError('invalid', 'First say what to do.');
      const waits = this.runningOf(one);
      if (waits) throw new ProblemError('busy', waits.isAsking ? 'The last run waits for you.' : 'The last run is still working.', 'Open it, and answer or stop it first.');
      const problem = await this.problemOf(one, true);
      if (problem) throw new ProblemError(problem.code, problem.message, problem.fix?.replace(THEN_CONTINUE, 'Then choose Run now.'));
      return { chatId: await this.begin(this.get(scheduleId), { key: `now-${randomUUID()}`, meantFor: null }) };
    });
  }

  setRemoved(scheduleId: string, isRemoved: boolean) {
    const one = this.all.get(scheduleId);
    if (!one) throw new ProblemError('not-found', 'This schedule is not there any more.');
    if (isRemoved === isThere(one)) this.put({ ...one, removedAt: isRemoved ? this.clock.now() : null, wentWithProject: false, ...(!isRemoved && { after: this.wall(), ...(one.isOn && this.isOver(one) && OVER) }) });
    return {};
  }

  inProject(projectId: string): string[] {
    const { length } = [...this.all.values()].filter((one) => isThere(one) && one.isOn && one.projectId === projectId);
    return length ? [length === 1 ? '1 schedule is on. It stops.' : `${length} schedules are on. They stop.`] : [];
  }

  /** They come back turned off: nothing starts because of an Undo. */
  onProject(projectId: string, change: 'removed' | 'restored') {
    for (const one of [...this.all.values()].filter((each) => each.projectId === projectId)) {
      if (change === 'removed' && isThere(one)) this.put({ ...one, removedAt: this.clock.now(), wentWithProject: true, isOn: false });
      if (change === 'restored' && one.wentWithProject) this.setRemoved(one.id, false);
    }
  }

  /** Starts what is due. */
  look(): Promise<void> {
    return this.inTurn(async () => {
      const now = this.clock.now();
      const wasAsleep = now - this.lookedAt > ASLEEP;
      this.lookedAt = now;
      for (const id of this.all.keys()) this.finish(id);
      const due = [...this.all.values()].flatMap((one) => this.dueOf(one) ?? []);
      for (const { id, meantFor } of due) {
        const known = this.settles.get(id);
        if (known?.meantFor !== meantFor) this.settles.set(id, { meantFor, at: wasAsleep ? now + SETTLE : now });
        else if (known.at - now > SETTLE) known.at = now; // The clock was set back.
      }
      // Who waited longest goes first.
      for (const { id, meantFor } of due.sort((a, b) => (a.meantFor < b.meantFor ? -1 : 1))) {
        if (this.isStopped) return;
        await this.tryOne(id, meantFor);
      }
      this.tell();
    }).catch((error: unknown) => {
      if (!this.isStopped) this.host.fault('looking at the schedules', error);
    });
  }

  private async tryOne(id: string, meantFor: Moment) {
    const one = this.all.get(id);
    if (!one || !this.isDue(one, meantFor)) return; // The user changed it while another one started.
    const run = this.runningOf(one);
    if (run) return void this.waits.set(one.id, run);
    if (this.clock.now() < (this.settles.get(id)?.at ?? 0) || this.working() >= AT_ONCE) return void this.waits.set(one.id, { kind: 'soon' });
    if (!this.host.project(one.projectId)) {
      this.waits.delete(one.id);
      return this.put({ ...one, isOn: false, offBecause: 'Its project is not there any more.', offAt: this.clock.now() });
    }
    const before = this.waits.get(one.id);
    const wait = ({ fix, ...problem }: Problem) => this.waits.set(one.id, { kind: 'problem', problem: { ...problem, fix: fix?.replace(THEN_CONTINUE, 'The run starts by itself after that.') ?? null }, since: before?.kind === 'problem' ? before.since : this.clock.now() });
    const problem = await this.problemOf(one, false);
    if (this.isStopped || this.all.get(id) !== one || !this.isDue(one, meantFor)) return; // Changed again. The next look goes by that.
    if (problem === 'soon') return void this.waits.set(one.id, { kind: 'soon' });
    if (problem) {
      const no = this.signIns.get(one.agentId);
      if (no?.problem === problem && one.signedOutAt !== no.at) this.put({ ...one, signedOutAt: no.at });
      return void wait(problem);
    }
    try {
      await this.begin(one, { key: meantFor, meantFor });
      this.waits.delete(one.id);
    } catch (error) {
      if (this.isStopped || !this.isDue(this.all.get(id)!, meantFor)) return;
      if (!(error instanceof ProblemError)) this.host.fault('starting a scheduled chat', error);
      wait(toProblem(error));
    }
  }

  /** The end of a start, also of one that was cut off: either its chat is there, or nothing happened. */
  private finish(id: string): boolean {
    const one = this.all.get(id);
    if (!one?.starting) return false;
    const chatId = this.host.chats.of(messageOf(id, one.starting.key));
    if (chatId) this.began(id, one.starting, chatId);
    else this.put({ ...one, starting: null });
    return chatId !== undefined;
  }

  /** The one run that has to start, if there is one. An older one that never started gives way to it. */
  private dueOf(one: Stored): { id: string; meantFor: Moment } | null {
    const { id } = one;
    if (!one.isOn || !isThere(one)) return null;
    const wall = this.wall();
    const after = one.after - wall > FURTHEST ? wall : one.after;
    const time = lastTime(one.when, after, wall);
    const hadIt = time !== null && this.host.store.get(runKey(id, momentOf(time))) !== undefined; // The clock was set back.
    const now = hadIt ? time : after;
    if (now !== one.after) this.put({ ...one, after: now });
    if (time !== null && !hadIt) return { id, meantFor: momentOf(time) };
    this.waits.delete(id);
    this.settles.delete(id);
    if (this.isOver(one)) this.put({ ...one, after: now, ...OVER, offAt: this.clock.now() });
    return null;
  }

  /** Whether exactly this run still has to start. */
  private isDue(one: Stored, meantFor: Moment): boolean {
    if (!one.isOn || !isThere(one)) return false;
    const time = lastTime(one.when, one.after, this.wall());
    return time !== null && momentOf(time) === meantFor;
  }

  /** It was for once, and that moment is behind us. */
  private isOver = ({ when }: Stored) => when.kind === 'once' && !nextTimes(when, this.wall()).length;

  private async begin(one: Stored, starting: NonNullable<Stored['starting']>): Promise<string> {
    const { id, text, projectId, agentId, modelId, effortId, modeId, limit, when } = one;
    this.put({ ...one, starting });
    const name = nameOf(one);
    const at = starting.meantFor ?? momentOf(this.wall());
    const messageId = messageOf(id, starting.key);
    try {
      await this.host.chats.start({ text, projectId, agentId, modelId, effortId, modeId, limit, messageId }, {
        title: `${name}, ${dateInWords(at)}${when.kind === 'hours' ? `, ${at.slice(11)}` : ''}`,
        schedule: { id, name },
        // The user can have turned it off or written something else since. Then the next look sees what there is to do.
        mayStart: () => {
          const now = this.all.get(id);
          return now !== undefined && isThere(now) && isSame(now, one) && (starting.meantFor === null || this.isDue(now, starting.meantFor));
        },
      });
    } catch (error) {
      // It can go wrong after the chat is there. Then the chat says so itself.
      if (this.isStopped || !this.finish(id)) throw error;
      if (!(error instanceof ProblemError)) this.host.fault('starting a scheduled chat', error);
    }
    if (!this.isStopped) this.finish(id);
    return this.host.chats.of(messageId)!;
  }

  private began(id: string, { key, meantFor }: NonNullable<Stored['starting']>, chatId: string) {
    const one = this.all.get(id)!; // The user may have changed it while it started.
    const run: Run = { id: key, meantFor, startedAt: this.clock.now(), chatId };
    const old = this.runsOf(id).slice(MOST_RUNS - 1).filter((each) => this.host.chats.now(each.chatId) === 'still');
    this.put({
      ...one,
      starting: null,
      ...(meantFor && { after: Math.max(one.after, minutesOf(meantFor)) }),
      ...(one.when.kind === 'once' && meantFor === `${one.when.date}T${one.when.time}` && { isOn: false }),
    }, { [runKey(id, key)]: run, ...Object.fromEntries(old.map((each) => [runKey(id, each.id), undefined])) });
    this.runs.changed();
    // Another one can be waiting for the end of this.
    void this.host.chats.afterTurn(chatId).then(() => {
      if (!this.isStopped) void this.look();
    }, () => {});
  }

  /** What keeps it from starting now. "soon" when that is not known yet. */
  private async problemOf(one: Stored, isAsked: false): Promise<Problem | 'soon' | null>;
  private async problemOf(one: Stored, isAsked: true): Promise<Problem | null>;
  private async problemOf(one: Stored, isAsked: boolean): Promise<Problem | 'soon' | null> {
    const { projectId, agentId } = one;
    const project = this.host.project(projectId);
    if (!project) return { code: 'not-found', message: 'Its project is not there any more.', fix: 'Choose another project.' };
    const folders = this.host.repositories();
    for (const { repositoryId } of project.repositories) {
      const folder = folders.find(({ id }) => id === repositoryId)?.folder;
      // Without trust the start says so, and names it.
      if (folder && !(await access(folder).then(() => true, () => false))) return { code: 'folder-missing', message: `${folder} is not there.`, fix: 'Is it on a disk that is not connected?' };
    }
    const problem = await this.host.chats.cannotCopy(projectId);
    if (problem) return problem;
    const agent = this.host.agents.get(agentId);
    // The user may try it whatever the agent says: a no can be wrong.
    if (agent && !agent.problem) return isAsked ? null : this.signInOf(one, agent.name);
    if (!isAsked && this.clock.now() - this.agentsAt < AGENT_AGAIN && this.clock.now() >= this.agentsAt) return agent?.problem ?? 'soon';
    this.agentsAt = this.clock.now();
    await this.host.agents.lookAgain();
    const now = this.host.agents.get(agentId);
    if (now) return now.problem;
    return isAsked ? { code: 'agent-unavailable', message: 'This agent is not available.', fix: 'If Puffin just started, try again in a moment.' } : 'soon';
  }

  /** Nobody is there to see it fail, so while the agent says that nobody is signed in nothing starts. */
  private async signInOf(one: Stored, name: string): Promise<Problem | null> {
    const { agentId } = one;
    const now = this.clock.now();
    const failed = await this.failedInARow(one);
    const isTooOften = failed >= MOST_SIGNED_OUT;
    let known = this.signIns.get(agentId);
    const isRecent = known !== undefined && now >= known.at && now - known.at < AGENT_AGAIN;
    if (!known || !isRecent || (!known.problem && !isTooOften)) {
      known = { at: now, problem: await this.host.chats.signedOut(agentId) };
      this.signIns.set(agentId, known);
    }
    if (known.problem || !isTooOften) return known.problem;
    return { code: 'agent-not-signed-in', message: `The last ${failed} runs could not begin, because nobody was signed in to ${name}.`, fix: 'Sign in there, then choose Run now.' };
  }

  /** How many of the last runs failed because nobody was signed in. */
  private async failedInARow({ id, signedOutAt = 0 }: Stored): Promise<number> {
    let count = 0;
    for (const { chatId, startedAt } of this.runsOf(id)) {
      if (count === MOST_SIGNED_OUT || startedAt < signedOutAt || this.host.chats.now(chatId) !== 'still') break;
      const turn = await this.host.chats.afterTurn(chatId).catch(() => null); // The chat can be gone.
      if (turn?.problem?.code !== 'agent-not-signed-in') break;
      count++;
    }
    return count;
  }

  /** The run that is not over. Not always the last one: the clock can have been set back since. */
  private runningOf({ id }: Stored, atWork = this.host.chats.atWork()): Extract<Waits, { kind: 'run' }> | null {
    if (!atWork.size) return null;
    const all = this.runsOf(id).map(({ chatId }) => ({ chatId, now: atWork.get(chatId) }));
    const run = all.find(({ now }) => now === 'working') ?? all.find(({ now }) => now === 'asking');
    return run ? { kind: 'run', chatId: run.chatId, isAsking: run.now === 'asking' } : null;
  }

  private working(): number {
    const atWork = this.host.chats.atWork();
    return [...this.all.values()].filter((one) => this.runningOf(one, atWork)?.isAsking === false).length;
  }

  private runsOf(id: string): Run[] {
    return this.host.store.list(`run:${id}:`).map(({ value }) => value as Run).sort((a, b) => b.startedAt - a.startedAt);
  }

  private shown(one: Stored): Schedule {
    const { id, name, text, projectId, agentId, modelId, effortId, modeId, limit, when, isOn, offBecause } = one;
    const wall = this.wall();
    const time = isOn ? lastTime(when, one.after, wall) : null;
    const next = isOn ? nextTimes(when, Math.max(wall, one.after))[0] : undefined;
    const due = time === null ? null : { meantFor: momentOf(time), waits: this.waits.get(id) ?? { kind: 'soon' as const } };
    return {
      id, name, text, projectId, agentId, modelId, effortId, modeId, limit, when, isOn, offBecause, due,
      words: inWords(when),
      next: next === undefined ? null : momentOf(next),
      needsUser: offBecause !== null || due?.waits.kind === 'problem' || (due?.waits.kind === 'run' && due.waits.isAsking),
      lastRun: this.runsOf(id)[0] ?? null,
    };
  }

  private check({ projectId, agentId, modelId, modeId }: Written) {
    if (!this.host.project(projectId)) throw new ProblemError('not-found', 'This project does not exist any more.', 'Choose another project.');
    const agent = this.host.agents.get(agentId);
    if (!agent || agent.problem) return; // What it has is not known now. A run says what is wrong.
    const model = agent.models.find((each) => each.id === modelId);
    if (!model) throw new ProblemError('invalid', `${agent.name} does not have this model.`, 'Choose another model.');
    const without = model.withoutModes.find((each) => each.modeId === modeId);
    if (without || !agent.modes.some((each) => each.id === modeId)) throw new ProblemError('invalid', without?.reason ?? `${agent.name} does not have this mode.`, 'Choose another mode.');
  }

  /** It works while nobody looks, so never in the user's own folder: there is no result, Accept or way back there. */
  private async checkCopy({ projectId }: Written) {
    const problem = await this.host.chats.cannotCopy(projectId);
    if (problem) throw new ProblemError(problem.code, problem.message, problem.fix);
  }

  private isFull({ agentId, modeId }: Pick<Stored, 'agentId' | 'modeId'>): boolean {
    return modeId === 'full' || this.host.agents.get(agentId)?.modes.find(({ id }) => id === modeId)?.kind === 'full';
  }

  private get(scheduleId: string): Stored {
    const one = this.all.get(scheduleId);
    if (!one || !isThere(one)) throw new ProblemError('not-found', 'This schedule is not there any more.');
    return one;
  }

  private put(one: Stored, more: Record<string, unknown> = {}) {
    this.host.store.write({ [`schedule:${one.id}`]: one, ...more });
    this.all.set(one.id, one);
    if (!one.isOn) this.waits.delete(one.id);
    this.tell();
  }

  private forget(id: string) {
    this.host.store.write(Object.fromEntries([`schedule:${id}`, ...this.runsOf(id).map((run) => runKey(id, run.id))].map((key) => [key, undefined])));
  }

  /** Only when something is different, because it is asked at every look. */
  private tell() {
    const now = JSON.stringify([...this.all.values()].filter(isThere).map((one) => this.shown(one)));
    if (now === this.told) return;
    this.told = now;
    this.list.changed();
    this.host.changed();
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(work);
    this.last = mine.catch(() => {});
    return mine;
  }
}

const isThere = ({ removedAt }: Stored) => removedAt === null;
const OVER = { isOn: false, offBecause: 'Its time has passed.' };
/** What a chat is started with. */
const isSame = (one: Stored, other: Stored) => (['name', 'text', 'projectId', 'agentId', 'modelId', 'effortId', 'modeId', 'limit'] as const).every((key) => one[key] === other[key]);
const messageOf = (id: string, key: string) => `schedule-${id}-${key}`;
const runKey = (id: string, key: string) => `run:${id}:${key}`;
const nameOf = ({ name, text }: Written) => name || text.trim().split('\n')[0]!.slice(0, 60);

function checkCanRun({ text, when }: Written, wall: number) {
  if (!text.trim()) throw new ProblemError('invalid', 'First say what to do.');
  if (when.kind === 'once' && !nextTimes(when, wall).length) throw new ProblemError('invalid', 'This time is over already.', 'Choose a later one.');
}
