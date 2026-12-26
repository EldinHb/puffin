import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';

// The keys that turn on the pane keys. Control B, unless the user chose others.

export interface Combo {
  /** In lower case, as the keyboard gives it. */
  key: string;
  control: boolean;
  option: boolean;
  shift: boolean;
  command: boolean;
}

export const IS_MAC = navigator.platform.startsWith('Mac');

export const DEFAULT_PREFIX: Combo = { key: 'b', control: true, option: false, shift: false, command: false };

export const prefix = savedStore<Combo>('pane-key', DEFAULT_PREFIX, (saved) =>
  isRecord(saved) && typeof saved.key === 'string'
    ? { key: saved.key, control: saved.control === true, option: saved.option === true, shift: saved.shift === true, command: saved.command === true }
    : null,
);

export function comboOf(event: KeyboardEvent): Combo {
  // With Option held, the keyboard gives the special character and not the letter.
  const letter = event.altKey ? /^(?:Key|Digit)(.)$/.exec(event.code)?.[1] : undefined;
  return { key: (letter ?? event.key).toLowerCase(), control: event.ctrlKey, option: event.altKey, shift: event.shiftKey, command: event.metaKey };
}

/** The place on the keyboard of a letter or digit with Option, where the key itself gives a special character. */
export const codeOf = ({ key, option }: Combo) => (option && /^[a-z\d]$/.test(key) ? `${/\d/.test(key) ? 'Digit' : 'Key'}${key.toUpperCase()}` : undefined);

/** "Control B" */
export function nameOf({ key, control, option, shift, command }: Combo): string {
  const named = key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1).replace(/^rrow/, 'rrow ');
  return [control && 'Control', option && (IS_MAC ? 'Option' : 'Alt'), shift && 'Shift', command && (IS_MAC ? 'Command' : 'Meta'), named].filter(Boolean).join(' ');
}

export const isPrefix = (event: KeyboardEvent) => nameOf(comboOf(event)) === nameOf(prefix.get());

const MAIN = IS_MAC ? 'Command' : 'Control';
/** What Puffin's own keys and its menu already do. */
const TAKEN: Record<string, string> = {
  [`${MAIN} K`]: 'Find anything',
  [`${MAIN} =`]: 'Zoom in',
  [`${MAIN} +`]: 'Zoom in',
  [`Shift ${MAIN} +`]: 'Zoom in',
  [`${MAIN} -`]: 'Zoom out',
  [`${MAIN} 0`]: 'Actual size',
  [`${MAIN} C`]: 'Copy',
  [`${MAIN} X`]: 'Cut',
  [`${MAIN} V`]: 'Paste',
  [`${MAIN} A`]: 'Select all',
  [`${MAIN} Z`]: 'Undo',
  [`Shift ${MAIN} Z`]: 'Redo',
  [`${MAIN} Q`]: 'Quit Puffin',
  [`${MAIN} W`]: 'Close the window',
  [`${MAIN} M`]: 'Minimise the window',
  [`${MAIN} H`]: 'Hide Puffin',
  [`Option ${MAIN} H`]: 'Hide the other apps',
  [`Control ${MAIN} F`]: 'Full screen',
  F2: 'Rename a chat',
  F6: 'Next part of the window',
};

/** Why these keys cannot be used, or null when they can. */
export function whyNot(combo: Combo): string | null {
  const name = nameOf(combo);
  if (TAKEN[name]) return `${name} is taken: ${TAKEN[name]}.`;
  if (combo.control || combo.command || /^f\d+$/.test(combo.key)) return null;
  return `${name} is for typing. Use a key together with ${IS_MAC ? 'Control or Command' : 'Control'}.`;
}

/** Gets every key while the user chooses new ones. */
export const recorder = createStore<{ take: (event: KeyboardEvent) => void } | null>(null);
