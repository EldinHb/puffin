import type { AgentMode, May } from '../../protocol/index.ts';

// What the agent may do on a page, by the mode of its chat. The table is in section 3 of docs/browser-and-schedules.md.

export interface Asked {
  mode: AgentMode['kind'];
  /** Started by another agent. */
  isWorker: boolean;
  /** Only looking, clicking and typing, seeing how the page works, or running a script in it. */
  what: 'look' | 'act' | 'debug' | 'script';
  /** A server that runs the code of this project or chat. */
  isOwn: boolean;
  isSignedIn: boolean;
  /** The user said yes to this site before, also as it is now with their sign-in. */
  isKnown: boolean;
  /** The user said yes to clicking here in this turn. */
  hasActed: boolean;
}

/** "site": ask whether it may be there. "act": ask whether it may click. "script": ask about this script. "own": only on an own server, and no question changes that. */
export type Verdict = 'yes' | 'site' | 'act' | 'script' | 'plans' | 'worker' | 'own';

export function decide({ mode, isWorker, what, isOwn, isSignedIn, isKnown, hasActed }: Asked): Verdict {
  if (what === 'debug' || what === 'script') {
    if (isWorker) return 'worker';
    if (!isOwn) return 'own';
    if (what === 'debug' || mode === 'edits' || mode === 'auto' || mode === 'full') return 'yes';
    return mode === 'plan' ? 'plans' : 'script';
  }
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
export function mayOf(turn: Pick<Asked, 'mode' | 'isWorker'> & { isInSandbox: boolean }, known: Yes[], own: ReadonlySet<string>, acted: ReadonlySet<string>, /** Where the user said yes to this very script. */ scripted: ReadonlySet<string>): May {
  const sites = new Set([...known.map(({ site }) => site), ...own]);
  const allowed = (what: Asked['what']) =>
    [...sites].flatMap((site) => {
      const may = (isSignedIn: boolean) =>
        decide({ ...turn, what, isOwn: own.has(site), isSignedIn, isKnown: known.some((one) => one.site === site && (one.signedIn || !isSignedIn)), hasActed: acted.has(site) }) === 'yes';
      return may(false) ? [{ site, signedIn: may(true) }] : [];
    });
  const isFree = (what: Asked['what']) => decide({ ...turn, what, isOwn: false, isSignedIn: false, isKnown: false, hasActed: false }) === 'yes';
  const onOwn = (what: Asked['what']) => [...own].filter((site) => {
    const verdict = decide({ ...turn, what, isOwn: true, isSignedIn: false, isKnown: false, hasActed: false });
    return verdict === 'yes' || (verdict === 'script' && scripted.has(site));
  });
  return { look: allowed('look'), act: allowed('act'), others: isFree('act') ? 'act' : isFree('look') ? 'look' : 'none', debug: onOwn('debug'), script: onOwn('script'), isInSandbox: turn.isInSandbox };
}
