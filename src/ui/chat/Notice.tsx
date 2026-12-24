import type { ReactNode } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';

/** One line that says what is wrong and what to do about it. */
export function Notice({ problem, children }: { problem: Problem; children?: ReactNode }) {
  return (
    <div className="notice" role="alert">
      <Icon name="error" />
      <span>
        {problem.message} {problem.fix} {children}
      </span>
    </div>
  );
}
