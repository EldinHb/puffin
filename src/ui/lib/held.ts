import { useRef, useState, type FocusEvent } from 'react';
import { drawNow } from './focus.ts';

interface Row {
  id: string;
}

/**
 * Rows of things that can end by themselves. While the pointer or the keyboard is there nothing moves,
 * or Stop could end another one than the user meant. `going` are all that still go on, also those that are no row.
 */
export function useHeld<T extends Row>(open: T[], going: T[], /** The row that had the focus is gone. */ onLost: () => void) {
  const list = useRef<HTMLElement>(null);
  const [hasPointer, setHasPointer] = useState(false);
  const [hasKeys, setHasKeys] = useState(false);
  const [shown, setShown] = useState<T[]>([]);
  const isHeld = hasPointer || hasKeys;
  const rows = isHeld ? [...shown.map((one) => going.find(({ id }) => id === one.id) ?? one), ...open.filter(({ id }) => !shown.some((one) => one.id === id))] : open;
  if (rows.length !== shown.length || rows.some((one, index) => one !== shown[index])) setShown(rows);

  return {
    rows,
    isHeld,
    hasEnded: (row: T) => !going.some(({ id }) => id === row.id),
    held: {
      ref: list,
      onPointerEnter: () => setHasPointer(true),
      onPointerLeave() {
        setHasPointer(false);
        drawNow();
        // After a click the focus is in here too, and its row can be gone now.
        if (document.activeElement === document.body) onLost();
      },
      onFocus: ({ target }: FocusEvent) => setHasKeys(target.matches(':focus-visible')),
      onBlur: ({ relatedTarget }: FocusEvent) => !list.current?.contains(relatedTarget) && setHasKeys(false),
    },
  };
}
