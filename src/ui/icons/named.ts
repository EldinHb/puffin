import { ICONS, type IconName } from './icons.ts';

// Plugins name icons as free text. Only a name that Puffin has is ever drawn; anything else is the piece of a puzzle.

/** Object.hasOwn, because "constructor" is in every object. */
export const iconNamed = (name: string): IconName => (Object.hasOwn(ICONS.rounded, name) ? (name as IconName) : 'extension');

/** With these Puffin says how something went, or that it guards something. */
const VERDICTS: ReadonlySet<IconName> = new Set<IconName>(['check', 'check_circle', 'checklist', 'close', 'error', 'front_hand', 'lock_open', 'rule', 'shield']);

/** For what the code of a plugin shows among the words of Puffin, where such an icon would pass for Puffin's own verdict. */
export function iconInSlot(name: string | null): IconName {
  const icon = iconNamed(name ?? '');
  return VERDICTS.has(icon) ? 'extension' : icon;
}
