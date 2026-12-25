import type { IconName } from '../icons/icons.ts';
import { cx } from '../lib/text.ts';
import { Icon } from './Icon.tsx';

/** The shape that keeps changing while an agent works. Always put text beside it that says so. */
export const WorkingMark = () => <span className="mark on bare" aria-hidden="true" />;

export type AgentShape = 'a' | 'b' | 'c' | 'd';

/** An agent's own shape. */
export function AgentMark({ shape, icon, isWorking = false }: { shape: AgentShape; icon: IconName; isWorking?: boolean }) {
  return (
    <span className={cx('mark', `mark-${shape}`, isWorking && 'on')} aria-hidden="true">
      <Icon name={icon} filled />
    </span>
  );
}
