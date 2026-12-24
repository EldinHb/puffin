import { ICONS, type IconName } from '../icons/icons.ts';
import { useStore } from '../lib/store.ts';
import { appearance } from '../theme/theme.ts';
import { THEMES } from '../theme/tokens.ts';

interface IconProps {
  name: IconName;
  filled?: boolean;
  className?: string;
}

const draw = (style: keyof typeof ICONS, { name, filled = false, className = '' }: IconProps) => (
  <svg className={`ic ${className}`} viewBox="0 -960 960 960" aria-hidden="true">
    <path d={ICONS[style][name][filled ? 1 : 0]} />
  </svg>
);

export function Icon(props: IconProps) {
  const style = useStore(appearance, ({ theme }) => THEMES[theme].icons);
  return draw(style, props);
}

/** For approvals, which look the same in every theme. */
export const FixedIcon = (props: IconProps) => draw('rounded', { ...props, filled: true });
