// Since when a card stands where it stands, by the clock of `event.timeStamp`.

const arrivals = new WeakMap<Element, number>();
let lastLeft = 0;

export const arrived = (card: Element) => arrivals.set(card, performance.now());

/** Its place is for the next one now, and what is below it moves up. */
export const left = () => {
  lastLeft = performance.now();
};

/** Since when this card, or this place without one, is as it is. */
export const standsSince = (card: Element | null | undefined) => Math.max(lastLeft, (card && arrivals.get(card)) ?? 0);
