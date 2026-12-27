import type { TurnEvents } from './agent.ts';

/** For the user, with a command that Auto did not look at. */
export const UNCHECKED = 'Auto could not check this one, so you decide.';
/** More questions than this in one turn are no choice any more. */
const MOST = 3;
const TITLE = 'Auto’s check does not answer now';

/** What happens in one turn with the commands that the check of Auto gives no answer on. The user is told once. */
export class AutoCheck {
  private asked = 0;

  constructor(private readonly events: Pick<TurnEvents, 'ownStep'>) {}

  /** Null when the user can be asked about this one. Otherwise what the agent is told. */
  refusal(): string | null {
    if (++this.asked <= MOST) return null;
    this.tell(`You decided about ${MOST} commands that it could not check. Puffin refuses the others in this turn. To decide about each yourself, choose another mode.`);
    return 'The check of auto mode does not answer now, so this did not run. Nobody judged it unsafe. Go another way without it, or say at the end what is left to do.';
  }

  /** `claude` refused these itself, at which Puffin cannot ask anyone. */
  refusedByItself(count: number) {
    if (count) this.tell(`Claude Code refused ${count === 1 ? 'one action' : `${count} actions`} that it could not check. To decide about them yourself, choose another mode.`);
  }

  private tell(about: string) {
    this.events.ownStep('auto-check', { action: 'other', title: TITLE, detail: null, output: null, about, state: 'failed' });
  }
}
