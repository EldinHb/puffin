import type { Input } from 'electron';
import type { Key } from '../protocol/index.ts';

/** Whether this is one of the keys of the window. With Option macOS gives another character, so then the place of the key counts too. */
export const isTaken = (taken: Key[], { code, key, shift, control, alt: option, meta: command }: Input) =>
  taken.some((one) => (one.key.toLowerCase() === key.toLowerCase() || (option && one.code === code)) && one.shift === shift && one.control === control && one.option === option && one.command === command);

export const keyOf = ({ code, key, shift, control, alt: option, meta: command }: Input) => ({ code, key, shift, control, option, command });
