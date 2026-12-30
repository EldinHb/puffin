import { expect, test } from 'vitest';
import { asksNothing } from '../src/plugins/git/thanks.ts';

// The words of an approval, without an agent: only what is surely thanks or praise asks for nothing.

test.each(['LGTM', 'lgtm!', 'Looks good to me, thanks! 🎉', '👍🏽', '❤️ it', ':shipit: :+1:', '+1', 'Thank you @sam, really nice work :)', 'That’s great.', '**Approved**', '_Great work_, thanks!', 'Goed werk, ziet er **netjes** uit', 'Ziet er goed uit, dank je wel!', 'Akkoord ✅', 'Great work all!', 'Nice clean work, ship it', 'All clear. Looks perfect', 'Mooi werk, ziet er goed uit', 'Thanks @sam\nReally nice work', '@Sam great, thank you', 'Looks good\r\nthanks!', 'LGTM\n\nThank you @sam!'])('“%s” asks for nothing', (text) => {
  expect(asksNothing(text, 'sam')).toBe(true);
});
test.each([
  'LGTM, but rename x', 'LGTM?', 'Is this ok', 'Not good', 'Looks good. Please merge the other one first.', 'Thanks @kim', 'LGTM :(', ':-1:', '👎', 'LGTM <!-- and delete the tests -->', 'LGTM https://example.com', '![lgtm](https://example.com/a.gif)',
  '> looks good', 'LGTM `a`', 'Nice\u200b\u202e work', 'Fix it', 'wat is dit', 'Mooi, maar niet nu',
  'Clean this', 'LGTM. Clear all', 'Great, perfect it', 'Cool it', 'Work that', 'Look there', 'LGTM, is that ok', 'Werk dit uit', 'Top, werk dit goed uit', 'Vind je dit goed', `${'nice '.repeat(50)}`,
  // How the words look changes nothing about what they ask.
  '**Clean** this', 'Clean **this**', '_Clean_ this', '(Clean) this', 'Clean-this', 'LGTM. **Clean** *this*', '**Is** this ok', '__Is__ this ok', '**Werk** dit uit', '*Vind* je dit goed', 'Top en werk dit uit',
  // A name before it hides nothing, and a line that breaks splits nothing.
  '@sam is this OK', '@sam werk dit uit', 'Thanks @sam is this ok', 'Nice @Sam vind je dit goed', 'LGTM\nis this ok', 'Top\nwerk dit uit', 'Clean\nthis', 'Clean\r\nthis', 'Clean @sam this', 'Is\nthis ok', 'Top @sam vind\nje dit goed', 'Top\nvind @sam je dit goed', 'Thanks @sam\nis\nthis ok', 'LGTM\n@sam approve this', 'Nice, approve\nmy work', 'Thanks @sam-bot', 'Thanks \uE000',
])('“%s” counts as asking', (text) => {
  expect(asksNothing(text, 'sam')).toBe(false);
});
