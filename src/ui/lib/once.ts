import { useEffect } from 'react';
import { isRecord } from './check.ts';
import { sharedStore } from './saved.ts';
import { useStore } from './store.ts';

/** What was said that needs saying only once, with the id of the card that said it. */
const said = sharedStore<Record<string, string>>('said', {}, (saved) =>
  isRecord(saved) && Object.values(saved).every((where) => typeof where === 'string') ? (saved as Record<string, string>) : null,
);

/** Whether this card is the one that says it: the first that wanted to. It goes on saying it, also after a restart. */
export function useSaidOnce(what: string, where: string, isWanted: boolean): boolean {
  const first = useStore(said, (all) => all[what]);
  useEffect(() => {
    if (isWanted && first === undefined) said.set((now) => ({ ...now, [what]: where }));
  }, [isWanted, first, what, where]);
  return isWanted && (first ?? where) === where;
}
