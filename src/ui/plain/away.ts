import type { AwayState } from '../../protocol/index.ts';
import { plainLook } from './look.ts';

// What the app shows in the window of another Mac while that Mac has no page for it. The app loads it again for each
// other state, and goes to the page of that Mac by itself as soon as it answers.

interface InAway {
  /** Looks again now. Resolves when that is known. */
  retry(): Promise<void>;
  close(): void;
}
const { puffinAway } = window as unknown as { puffinAway: InAway };

const asked = new URLSearchParams(location.search);
const name = asked.get('name') ?? '';
const SAYS: Record<AwayState, [title: string, text: string]> = {
  looking: [`Waiting for ${name}`, 'This takes a moment.'],
  away: [`${name} does not answer`, 'It may be asleep or off. Or Tailscale is off, there or on this Mac. Puffin keeps trying.'],
  certificate: [`This may not be ${name}`, 'What answers does not prove that it is that Mac, so Puffin did not connect. Look at Tailscale on both Macs. Puffin keeps trying.'],
  stranger: ['There is no Puffin at this address', 'Look at the link again on the other Mac.'],
  failing: [`The page of ${name} keeps failing`, 'Nothing is lost there: its agents go on.'],
};
const state = (asked.get('state') ?? '') in SAYS ? (asked.get('state') as AwayState) : 'away';

plainLook();
const [title, text] = SAYS[state];
document.querySelector('h1')!.textContent = title;
document.querySelector('p')!.textContent = text;
const retry = document.querySelector<HTMLButtonElement>('#retry')!;
const close = document.querySelector<HTMLButtonElement>('#close')!;
retry.hidden = state === 'looking' || state === 'stranger';
close.addEventListener('click', () => puffinAway.close());
retry.addEventListener('click', () => {
  if (retry.getAttribute('aria-disabled') === 'true') return;
  retry.setAttribute('aria-disabled', 'true');
  retry.textContent = 'Trying';
  void puffinAway.retry().finally(() => {
    retry.removeAttribute('aria-disabled');
    retry.textContent = 'Try now';
  });
});
(retry.hidden ? close : retry).focus();
