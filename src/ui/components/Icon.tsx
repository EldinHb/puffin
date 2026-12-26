import { ICONS, type IconName, type IconStyle } from '../icons/icons.ts';
import { useStore } from '../lib/store.ts';
import { themeNow } from '../theme/theme.ts';

interface IconProps {
  name: IconName;
  filled?: boolean;
  className?: string;
}

const draw = ({ className = '' }: IconProps, path: string) => (
  <svg className={`ic ${className}`} viewBox="0 -960 960 960" aria-hidden="true">
    <path d={path} />
  </svg>
);
const own = (style: IconStyle, { name, filled = false }: IconProps) => ICONS[style][name][filled ? 1 : 0];

export function Icon(props: IconProps) {
  return draw(props, useStore(themeNow, (theme) => theme?.paths?.[props.name] ?? own(theme?.icons ?? 'rounded', props)));
}

/** For approvals and the lines of plugins, which look the same in every theme. */
export const FixedIcon = (props: IconProps) => draw(props, own('rounded', { ...props, filled: true }));
