import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { cx } from '../../lib/text.ts';

/** Held for the next key, or until it is tapped again. */
export type Control = 'off' | 'next' | 'held';

const ARROWS = { Up: ['↑', 'A'], Down: ['↓', 'B'], Right: ['→', 'C'], Left: ['←', 'D'] } as const;
const REPEAT_AFTER = 400;
const REPEAT_EVERY = 60;

interface Props {
  control: Control;
  onControl: (control: Control) => void;
  /** A key, as the terminal would get it from a keyboard. */
  onKey: (text: string) => void;
  onArrow: (letter: 'A' | 'B' | 'C' | 'D') => void;
  onPaste: () => void;
}

/** A press on a key here leaves the focus in the terminal, so the keyboard of the screen stays. */
const keepFocus = (event: MouseEvent | PointerEvent) => event.preventDefault();

/** The keys that the keyboard of a screen does not have. */
export function TerminalKeys({ control, onControl, onKey, onArrow, onPaste }: Props) {
  const tapped = useRef(0);
  const repeat = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => clearTimeout(repeat.current);
  useEffect(() => stop, []);

  const key = (label: string, text: string, name?: string) => (
    <button type="button" aria-label={name} onClick={() => onKey(text)}>
      {label}
    </button>
  );
  const arrow = (name: keyof typeof ARROWS) => {
    const [label, letter] = ARROWS[name];
    return (
      <button
        type="button"
        aria-label={name}
        onPointerDown={(event) => {
          keepFocus(event);
          stop();
          const again = (wait: number) => {
            repeat.current = setTimeout(() => (onArrow(letter), again(REPEAT_EVERY)), wait);
          };
          onArrow(letter);
          again(REPEAT_AFTER);
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        // Without a pointer: a keyboard, or a screen reader.
        onClick={(event) => event.detail === 0 && onArrow(letter)}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="termkeys" role="toolbar" aria-label="Keys for the terminal" onMouseDown={keepFocus}>
      {key('Esc', '\x1b', 'Escape')}
      {key('Tab', '\t')}
      <button
        type="button"
        className={cx(control === 'held' && 'held')}
        aria-pressed={control !== 'off'}
        data-held={control === 'held' || undefined}
        onClick={() => {
          const twice = control === 'next' && Date.now() - tapped.current < REPEAT_AFTER;
          tapped.current = Date.now();
          onControl(twice ? 'held' : control === 'off' ? 'next' : 'off');
        }}
      >
        {control === 'held' ? 'Ctrl, held' : 'Ctrl'}
      </button>
      {key('Ctrl C', '\x03', 'Control C')}
      {arrow('Up')}
      {arrow('Down')}
      {arrow('Left')}
      {arrow('Right')}
      {key('|', '|')}
      {key('/', '/')}
      {key('-', '-')}
      {key('~', '~')}
      <button type="button" onClick={onPaste}>
        Paste
      </button>
    </div>
  );
}
