import type { PullPlace } from '../../../plugins/git/contract.ts';
import { backInWords } from '../../../plugins/git/pull-status.ts';
import { Icon } from '../../components/Icon.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { setPlace } from './all-pulls.ts';
import { openSource } from './github.ts';
import { openRules } from './rules.ts';

/** Approving by itself went back to the trial, and why. It is there until the user chose again. Without a way to where it already stands. */
export function WentBackNote({ place: { repositoryId, wentBack }, isAt }: { place: PullPlace; isAt?: 'pull' | 'rules' }) {
  if (!wentBack) return null;
  const { source } = wentBack;
  const stay = async (button: HTMLElement) => {
    const page = button.closest<HTMLElement>('.scroll');
    if (!(await setPlace(repositoryId, { approve: 'try' }))) return;
    drawNow();
    page?.focus({ preventScroll: true }); // The note is gone.
  };
  return (
    <section className="card wentback" aria-label="Puffin stopped approving">
      <p role="status">
        <Icon name="front_hand" />
        <span>{backInWords(wentBack)}</span>
      </p>
      <div className="row">
        <button type="button" className="tonal" onClick={({ currentTarget }) => void stay(currentTarget)}>
          Stay with the trial
        </button>
        {source && isAt !== 'pull' && (
          <button type="button" className="text" onClick={() => focusInside(openSource(source).id)}>
            Look at pull request {source.number}
          </button>
        )}
        {isAt !== 'rules' && (
          <button type="button" className="text" onClick={() => focusInside(openRules(repositoryId).id)}>
            Rules and trial
          </button>
        )}
      </div>
    </section>
  );
}
