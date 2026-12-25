import { expect, test } from 'vitest';
import { newIn } from '../src/engine/test-output.ts';

const before = `
 RUN  v5.1.2 /private/tmp/copies/one/app
 ❯ tests/links.test.ts (3 tests | 1 failed) 212ms
   ✓ makes a link 3ms
   × opens a link 14ms
AssertionError: expected 3 to be 4
 ❯ tests/links.test.ts:12:5
 Tests  1 failed | 2 passed (3)
   Start at  14:03:11
   Duration  1.21s (transform 40ms)
listening on http://localhost:51234, process 48213, 2026-12-25T14:03:11.123Z`;

test('two runs that fail alike say nothing new, whatever the time, the place and what passed', () => {
  const again = before
    .replaceAll('/private/tmp/copies/one', '/var/folders/x/puffin-run-Ab12')
    .replace('212ms', '1.4s').replace('14ms', '9 ms').replace('14:03:11\n', '09:41:02\n').replace('1.21s', '980ms').replace('40ms', '51ms')
    .replace(':12:5', ':31:7').replace('51234', '61001').replace('48213', '9871234').replace('2026-12-25T14:03:11.123Z', '2026-12-26T00:00:00Z')
    .replace('(3 tests', '(4 tests').replace('2 passed (3)', '3 passed (4)')
    .replace('   × opens', '   ✓ shows an error that failed 2ms\n   × opens');
  expect(newIn(again, before)).toEqual([]);
  expect(newIn('\u001b[31mnot ok 7 - opens\u001b[0m\nok 8 - more\n# pass 7\n--- PASS: TestMore (0.02s)\ntest more ... ok', 'not ok 6 - opens\n# pass 6')).toEqual([]);
});

test('another test that fails, another reason and another count are new, as they were printed', () => {
  expect(newIn(before.replace('   × opens', '   × closes a link 2ms\n   × opens').replace('Tests  1 failed', 'Tests  2 failed'), before)).toEqual(['   × closes a link 2ms', ' Tests  2 failed | 2 passed (3)']);
  expect(newIn(before.replace('3 to be 4', '5 to be 4'), before)).toEqual(['AssertionError: expected 5 to be 4']);
  expect(newIn('{"seeds":4}\n2 failed, 3 passed', '{"seeds":3}\n1 failed, 3 passed')).toEqual(['{"seeds":4}', '2 failed, 3 passed']);
});
