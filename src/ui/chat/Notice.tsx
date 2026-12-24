import type { Problem } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { Words } from '../components/Words.tsx';

/** One line that says what is wrong and what to do about it. */
export function Notice({ problem }: { problem: Problem }) {
  return (
    <div className="notice" role="alert">
      <Icon name="error" />
      <span>
        <Words text={[problem.message, problem.fix].filter(Boolean).join(' ')} />
      </span>
    </div>
  );
}
