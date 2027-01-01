import { useLayoutEffect, useRef, type FormHTMLAttributes, type HTMLAttributes, type RefObject, type SyntheticEvent } from 'react';
import { useEngine } from '../client.ts';

/** Whether this page is on another device and has no connection to the engine now. Never in Puffin's own window. */
export function useAway() {
  const isOnline = useEngine(({ connection }) => connection === 'online');
  return !isOnline && Boolean(window.puffin.afar);
}

/** What only closes something on this page, such as Cancel in a dialog or a click beside it. It works without a connection. */
export const LOCAL = { 'data-local': '' };
const isLocal = (target: EventTarget) => target instanceof Element && (target.matches('dialog') || target.closest('[data-local]') !== null);

const stop = (event: SyntheticEvent) => {
  event.preventDefault();
  event.stopPropagation();
};

type Props = HTMLAttributes<HTMLElement> & FormHTMLAttributes<HTMLFormElement> & { as?: 'div' | 'form'; /** What to say under it while its buttons are off. */ note?: string; /** For who needs the element. */ box?: RefObject<HTMLDivElement | null> };

/**
 * Around buttons that answer a question or change work. What they do does not wait for a connection, so on a page
 * from another device they are off while there is none. They keep the focus, and say so to a screen reader.
 */
export function Waits({ as: Tag = 'div', note, box, children, onClick, onSubmit, ...rest }: Props) {
  const away = useAway();
  const mine = useRef<HTMLDivElement & HTMLFormElement>(null);
  const ref = (box as typeof mine | undefined) ?? mine;
  // Only what this turned off is turned on again: a button can be off by itself.
  useLayoutEffect(() => {
    const own = ref.current;
    if (!own) return;
    const turn = () => {
      for (const button of own.querySelectorAll('button')) {
        if (away && !button.hasAttribute('aria-disabled') && !isLocal(button)) {
          button.setAttribute('aria-disabled', 'true');
          button.dataset.away = '';
        } else if (!away && button.dataset.away !== undefined) {
          button.removeAttribute('aria-disabled');
          delete button.dataset.away;
        }
      }
    };
    turn();
    if (!away) return;
    const later = new MutationObserver(turn); // Such as a list that was still on its way.
    later.observe(own, { childList: true, subtree: true });
    return () => later.disconnect();
  });
  return (
    <>
      <Tag ref={ref} {...rest} onClick={onClick} onSubmit={away ? stop : onSubmit} onClickCapture={away ? (event) => isLocal(event.target) || stop(event) : undefined}>
        {children}
      </Tag>
      {away && note && <p className="dim awaynote">{note}</p>}
    </>
  );
}

export const ANSWER_LATER = 'You can answer as soon as the connection is back.';
export const ACCEPT_LATER = 'You can accept or throw away as soon as the connection is back.';
