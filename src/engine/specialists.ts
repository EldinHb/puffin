import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ProblemError, SPECIALIST_SIZES, Specialist, SpecialistDraft, TEAM_FULL_ACCESS, WithSpecialists, WorkerMode, specialistProblem, visible, type Manifest } from '../protocol/index.ts';
import { OUR_SPECIALISTS } from './specialist-texts.ts';
import type { Store } from './store.ts';

/** What is kept: only what differs from what Puffin and the plugins bring. */
const Kept = z.object({
  own: z.array(SpecialistDraft.extend({ id: z.string() })).default([]),
  /** Of Puffin’s own, by id. */
  changed: z.record(z.string(), SpecialistDraft).default({}),
  off: z.array(z.string()).default([]),
  /** Of plugins that the user turned on, by id, the version of the words that they saw. */
  agreed: z.record(z.string(), z.string()).default({}),
});
type Kept = z.infer<typeof Kept>;

const KEPT = 'specialists';
const WITH = 'with-specialists';
/** Empty when the user did not choose. */
const WORKERS_MODE = 'workers-mode';

/** How much workers ask is only chosen beforehand with “By itself”, and Full access only by who read what it does. */
export function checkWorkersMode(withSpecialists: WithSpecialists, mode: WorkerMode | null | undefined, before: WorkerMode | null | undefined, agreesToFull: boolean | undefined) {
  if (!mode) return;
  if (withSpecialists !== 'itself') throw new ProblemError('invalid', 'How much a team asks is only chosen beforehand with “By itself”.', 'With the other choices you choose it on the card of the team.');
  if (mode === 'full' && before !== 'full' && !agreesToFull) throw new ProblemError('invalid', TEAM_FULL_ACCESS, 'Say that you agree, or choose another mode.');
}

const without = <T>(all: Record<string, T>, key: string) => Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));

export class Specialists {
  /** Those plugins from outside that are on and may give words to agents. */
  plugins: () => Manifest[] = () => [];
  private told = '';

  constructor(private readonly store: Store) {}

  get withSpecialists(): WithSpecialists {
    return WithSpecialists.catch('ask').parse(this.store.setting(WITH));
  }

  get workersMode(): WorkerMode | null {
    return WorkerMode.nullable().catch(null).parse(this.store.setting(WORKERS_MODE));
  }

  /** In the order of the page. */
  list(): Specialist[] {
    const { own, changed, off, agreed } = this.kept();
    const ours = OUR_SPECIALISTS.map((one): Specialist => ({ projectId: null, ...one, ...changed[one.id], from: 'puffin', isOn: !off.includes(one.id), isChanged: one.id in changed }));
    const ofPlugins = this.plugins().filter(({ permissions }) => permissions.includes('agents:words')).flatMap(({ id: pluginId, name: pluginName, agent }) =>
      (agent?.specialists ?? []).map(({ id, name, line, text, model }): Specialist => {
        const words = { name: visible(name), line: visible(line), text: visible(text), model };
        const version = createHash('sha256').update(JSON.stringify(Object.values(words))).digest('hex').slice(0, 16);
        const key = `${pluginId}/${id}`;
        return { id: key, ...words, mayChange: false, agent: 'like-chat', effortId: 'high', projectId: null, isOn: agreed[key] === version, from: 'plugin', isChanged: false, plugin: { id: pluginId, name: pluginName, version, hasNewWords: key in agreed && agreed[key] !== version } };
      }));
    return [...ours, ...own.map((one): Specialist => ({ ...one, from: 'user', isOn: !off.includes(one.id), isChanged: false })), ...ofPlugins];
  }

  save(id: string | undefined, given: SpecialistDraft): string {
    const all = this.list();
    const known = all.find((one) => one.id === id);
    if (known?.from === 'plugin' || id?.includes('/')) throw new ProblemError('invalid', 'This one is of a plugin, so it cannot be changed.', 'Copy it, and change the copy.');
    const draft = { ...given, name: visible(given.name), line: visible(given.line), text: visible(given.text) };
    const problem = specialistProblem(draft, all, this.store.projects(), id ?? null);
    if (problem) throw new ProblemError('invalid', problem);
    const kept = this.kept();
    const key = id ?? randomUUID();
    if (known?.from === 'puffin') {
      const first = { ...OUR_SPECIALISTS.find((one) => one.id === key)!, projectId: null };
      const isAsMade = (Object.keys(draft) as (keyof SpecialistDraft)[]).every((name) => draft[name] === first[name]);
      this.keep({ ...kept, changed: { ...without(kept.changed, key), ...(!isAsMade && { [key]: draft }) } });
      return key;
    }
    if (!known && !kept.off.includes(key)) this.checkRoom(all);
    const at = kept.own.findIndex((one) => one.id === key);
    this.keep({ ...kept, own: at === -1 ? [...kept.own, { ...draft, id: key }] : kept.own.with(at, { ...draft, id: key }) });
    return key;
  }

  switch(id: string, isOn: boolean, version?: string) {
    const all = this.list();
    const one = this.find(all, id);
    if (one.isOn === isOn) return;
    if (isOn) this.checkRoom(all);
    const kept = this.kept();
    if (one.plugin) {
      if (isOn && one.plugin.version !== version) throw new ProblemError('invalid', 'The words of this one changed since you read them.', 'Read them again, then turn it on.');
      return this.keep({ ...kept, agreed: { ...without(kept.agreed, id), ...(isOn && { [id]: one.plugin.version }) } });
    }
    this.keep({ ...kept, off: isOn ? kept.off.filter((other) => other !== id) : [...kept.off, id] });
  }

  reset(id: string) {
    if (this.find(this.list(), id).from !== 'puffin') throw new ProblemError('invalid', 'Only those of Puffin can go back to how they were.');
    const kept = this.kept();
    this.keep({ ...kept, changed: without(kept.changed, id) });
  }

  remove(id: string) {
    const one = this.list().find((other) => other.id === id);
    if (!one) return; // A second click.
    if (one.from !== 'user') throw new ProblemError('invalid', 'This one cannot be removed.', 'Turn it off.');
    const kept = this.kept();
    this.keep({ ...kept, own: kept.own.filter((other) => other.id !== id) }); // `off` still names it, so that Undo brings it back as it was.
  }

  setWith(withSpecialists: WithSpecialists) {
    this.store.write(() => {
      this.store.setSetting(WITH, withSpecialists);
      // It does not come back by itself when “By itself” is chosen again.
      if (withSpecialists !== 'itself') this.store.setSetting(WORKERS_MODE, '');
      this.tell();
    });
  }

  setWorkersMode(mode: WorkerMode | null, agreesToFull?: boolean) {
    checkWorkersMode(this.withSpecialists, mode, this.workersMode, agreesToFull);
    this.store.write(() => {
      this.store.setSetting(WORKERS_MODE, mode ?? '');
      this.tell();
    });
  }

  /** Tells the windows when something is different, also after a plugin changed. */
  tell() {
    const now = { specialists: this.list(), withSpecialists: this.withSpecialists, workersMode: this.workersMode };
    const text = JSON.stringify(now);
    if (text === this.told) return;
    this.told = text;
    this.store.announce({ type: 'specialists', ...now });
  }

  private find(all: Specialist[], id: string): Specialist {
    const one = all.find((other) => other.id === id);
    if (!one) throw new ProblemError('not-found', 'This specialist does not exist any more.');
    return one;
  }

  private checkRoom(all: Specialist[]) {
    if (all.filter(({ isOn }) => isOn).length >= SPECIALIST_SIZES.on) throw new ProblemError('invalid', `${SPECIALIST_SIZES.on} specialists can be on at the same time.`, 'Turn another one off first.');
  }

  private kept(): Kept {
    return Kept.parse(JSON.parse(this.store.setting(KEPT) ?? '{}'));
  }

  private keep(kept: Kept) {
    this.store.write(() => {
      this.store.setSetting(KEPT, JSON.stringify(kept));
      this.tell();
    });
  }
}
