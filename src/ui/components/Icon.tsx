import { ICONS, type IconName } from '../icons/icons.ts';
import { useStore } from '../lib/store.ts';
import { appearance } from '../theme/theme.ts';
import { THEMES } from '../theme/tokens.ts';

export function Icon({ name, filled = false, className = '' }: { name: IconName; filled?: boolean; className?: string }) {
  const style = useStore(appearance, ({ theme }) => THEMES[theme].icons);
  return (
    <svg className={`ic ${className}`} viewBox="0 -960 960 960" aria-hidden="true">
      <path d={ICONS[style][name][filled ? 1 : 0]} />
    </svg>
  );
}
