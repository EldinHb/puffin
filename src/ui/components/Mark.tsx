import type { IconName } from '../icons/icons.ts';
import { cx } from '../lib/text.ts';
import { FixedIcon, Icon } from './Icon.tsx';

/** The shape that keeps changing while an agent works. Always put text beside it that says so. */
export const WorkingMark = () => <span className="mark on bare" aria-hidden="true" />;

import type { AgentShape } from '../team/specialists.ts';

export type { AgentShape };

/** An agent's own shape. `isFixed` where a theme may not change the picture. */
export function AgentMark({ shape, icon, isWorking = false, isFixed = false }: { shape: AgentShape; icon: IconName; isWorking?: boolean; isFixed?: boolean }) {
  return (
    <span className={cx('mark', `mark-${shape}`, isWorking && 'on')} aria-hidden="true">
      {isFixed ? <FixedIcon name={icon} /> : <Icon name={icon} filled />}
    </span>
  );
}
