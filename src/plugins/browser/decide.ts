import type { AgentMode, May } from '../../protocol/index.ts';

// What the agent may do on a page, by the mode of its chat. The table is in section 3 of docs/browser-and-schedules.md.

export interface Asked {
  mode: AgentMode['kind'];
  /** Started by another agent. */
  isWorker: boolean;
  /** Clicking and typing, or only looking. */
  what: 'look' | 'act';
  /** A server that runs the code of this project or chat. */
  isOwn: boolean;
  isSignedIn: boolean;
  /** The user said yes to this site before, also as it is now with their sign-in. */
  isKnown: boolean;
  /** The user said yes to clicking here in this turn. */
  hasActed: boolean;
}

/** "site": ask whether it may be there. "act": ask whether it may click. */
export type Verdict = 'yes' | 'site' | 'act' | 'plans' | 'worker';

export function decide({ mode, isWorker, what, isOwn, isSignedIn, isKnown, hasActed }: Asked): Verdict {
  const isAct = what === 'act';
  if (isAct && mode === 'plan') return 'plans';
  if (isWorker && !isOwn && (isAct || isSignedIn)) return 'worker';
  if (!isOwn && !isKnown && (isWorker || isSignedIn || mode !== 'full')) return 'site';
  if (!isAct || hasActed || mode === 'full') return 'yes';
  // Only a mode that we know to be freer than that asks less.
  const isFree = (mode === 'edits' || mode === 'auto') && (isOwn || !isSignedIn);
  return isFree ? 'yes' : 'act';
}

export interface Yes {
  site: string;
  signedIn: boolean;
}

/** The same table for the app, which sees where the page is. What is not in here it asks about. */
export function mayOf(turn: Pick<Asked, 'mode' | 'isWorker'>, known: Yes[], own: ReadonlySet<string>, acted: ReadonlySet<string>): May {
  const sites = new Set([...known.map(({ site }) => site), ...own]);
  const allowed = (what: Asked['what']) =>
    [...sites].flatMap((site) => {
      const may = (isSignedIn: boolean) =>
        decide({ ...turn, what, isOwn: own.has(site), isSignedIn, isKnown: known.some((one) => one.site === site && (one.signedIn || !isSignedIn)), hasActed: acted.has(site) }) === 'yes';
      return may(false) ? [{ site, signedIn: may(true) }] : [];
    });
  const isFree = (what: Asked['what']) => decide({ ...turn, what, isOwn: false, isSignedIn: false, isKnown: false, hasActed: false }) === 'yes';
  return { look: allowed('look'), act: allowed('act'), others: isFree('act') ? 'act' : isFree('look') ? 'look' : 'none' };
}
