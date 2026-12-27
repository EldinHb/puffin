import type { Problem } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { Words } from '../components/Words.tsx';
import { inWords } from '../lib/problems.ts';

/** One line that says what is wrong and what to do about it. */
export function Notice({ problem }: { problem: Problem }) {
  return (
    <div className="notice" role="alert">
      <Icon name="error" />
      <span>
        <Words text={inWords(problem)} />
      </span>
    </div>
  );
}
