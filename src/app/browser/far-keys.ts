import type { PageInput } from '../../protocol/index.ts';

// A key of a device far away, as the debugger of Chromium wants it. A real keyboard goes through the system, which
// turns keys such as Option with an arrow into what they do in text. Here nothing does that, so this names it.

type Key = Extract<PageInput, { type: 'key' }>;

const NUMBERS: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
  ';': 186, '=': 187, ',': 188, '-': 189, '.': 190, '/': 191, '`': 192, '[': 219, '\\': 220, ']': 221, "'": 222,
};
const CODES: Record<string, number> = { Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222 };

/** What the system does with these in text: with Option by word, with Command up to the edge. Shift selects. */
const MOVES: Record<string, { option: string; command: string }> = {
  ArrowLeft: { option: 'moveWordLeft', command: 'moveToLeftEndOfLine' },
  ArrowRight: { option: 'moveWordRight', command: 'moveToRightEndOfLine' },
  ArrowUp: { option: 'moveToBeginningOfParagraph', command: 'moveToBeginningOfDocument' },
  ArrowDown: { option: 'moveToEndOfParagraph', command: 'moveToEndOfDocument' },
};

function commandsOf({ key, shift, option, command, control }: Key): string[] {
  if (control) return [];
  const move = MOVES[key];
  if (move && (option || command)) return [`${command ? move.command : move.option}${shift ? 'AndModifySelection' : ''}`];
  if (key === 'Backspace' && (option || command)) return [command ? 'deleteToBeginningOfLine' : 'deleteWordBackward'];
  if (key === 'Delete' && option) return ['deleteWordForward'];
  if (!command || option) return [];
  const letter = key.toLowerCase();
  if (letter === 'a') return ['selectAll'];
  return letter === 'z' ? [shift ? 'redo' : 'undo'] : [];
}

/** These would read or write the clipboard of this computer. */
export const isOfClipboard = ({ key, command, option, control }: Key) => command && !option && !control && ['c', 'x', 'v'].includes(key.toLowerCase());

export const modifiersOf = ({ shift, control, option, command }: Pick<Key, 'shift' | 'control' | 'option' | 'command'>) => (option ? 1 : 0) | (control ? 2 : 0) | (command ? 4 : 0) | (shift ? 8 : 0);

/** What goes down, and what comes up after it. */
export function pressOf(input: Key): { down: object; up: object } {
  const { key, code, command, control } = input;
  const number = /^Key[A-Z]$/.test(code) ? code.charCodeAt(3) : /^Digit\d$/.test(code) ? code.charCodeAt(5) : (CODES[code] ?? NUMBERS[key] ?? (/^F\d{1,2}$/.test(key) ? 111 + Number(key.slice(1)) : /^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0));
  const text = command || control ? '' : key === 'Enter' ? '\r' : [...key].length === 1 ? key : '';
  const same = { key, code, modifiers: modifiersOf(input), windowsVirtualKeyCode: number };
  return { down: { ...same, type: text ? 'keyDown' : 'rawKeyDown', ...(text && { text, unmodifiedText: text }), commands: commandsOf(input) }, up: { ...same, type: 'keyUp' } };
}
