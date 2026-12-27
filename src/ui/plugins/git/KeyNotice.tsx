import type { Problem } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';

/** What went wrong with something that the user sends. When a part of it looks like a key, they can say that they mean it. */
export function KeyNotice({ problem, onMeant }: { problem: Problem; onMeant: () => void }) {
  return (
    <>
      <Notice problem={problem} />
      {problem.code === 'has-key' && (
        <div className="row">
          <button type="button" className="text" onClick={onMeant}>
            Send it as it is
          </button>
        </div>
      )}
    </>
  );
}
