import { useLayoutEffect, type RefObject } from 'react';

// Entrances run once, from here, and only for something really new. They are not CSS animations on
// purpose: a CSS animation starts again each time its element is shown, moved or restyled.

const ENTRANCES = {
  /** A card or a pane. */
  grow: { from: { opacity: 0, transform: 'scale(.94)' }, time: '--move', ease: '--spring' },
  /** A message. */
  rise: { from: { opacity: 0, transform: 'translateY(10px)' }, time: '--move', ease: '--glide' },
  /** What a fold shows. */
  open: { from: { opacity: 0, transform: 'translateY(10px)' }, time: '--fast', ease: '--glide' },
  /** The command palette. */
  quick: { from: { opacity: 0, transform: 'scale(.96) translateY(-8px)' }, time: '--fast', ease: '--spring' },
  menu: { from: { opacity: 0, transform: 'scale(.9)' }, time: '--fast', ease: '--spring' },
  /** The strip with pane keys, in the title bar. */
  strip: { from: { opacity: 0, transform: 'translateY(-24px)' }, time: '--move', ease: '--spring' },
} as const;

export type Entrance = keyof typeof ENTRANCES;

export const wantsLessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function enter(element: Element, entrance: Entrance) {
  if (wantsLessMotion()) return;
  const { from, time, ease } = ENTRANCES[entrance];
  const style = getComputedStyle(document.documentElement);
  element.animate([from, {}], {
    id: `enter-${entrance}`,
    duration: parseFloat(style.getPropertyValue(time)) * 1000,
    easing: style.getPropertyValue(ease).trim(),
  });
}

export const isEntering = (element: Element) => element.getAnimations().some(({ id }) => id.startsWith('enter-'));

/** Everything that was on screen at some time. What is in here never enters again. */
const seen = new Set<string>();

export function markSeen(keys: Iterable<string>) {
  for (const key of keys) seen.add(key);
}

export const wasSeen = (key: string) => seen.has(key);

/** Lets an element enter when it is drawn for the first time, unless its key was seen before. */
export function useEntrance(element: RefObject<Element | null>, entrance: Entrance, key: string) {
  useLayoutEffect(() => {
    if (seen.has(key)) return;
    seen.add(key);
    if (element.current) enter(element.current, entrance);
  }, [element, entrance, key]);
}

/** A short ring around something the user was taken to. */
export function flash(element: Element) {
  const ring = '0 0 0 3px var(--primary)';
  element.animate([{ boxShadow: ring }, { boxShadow: ring, offset: 0.4 }, { boxShadow: '0 0 0 3px transparent' }], 1400);
}
