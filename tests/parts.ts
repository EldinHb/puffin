import { test } from 'vitest';

// A test file is one thread, and it waits for every program that it starts. So a file with many heavy tests
// takes minutes while the other processors have little to do. Such a file says in how many parts it is:
//
//   const { test } = inParts(4);
//
// Run by itself it is part 1. `x-2.test.ts` beside `x.test.ts` is part 2, and so on:
//
//   asPart(2);
//   await import('./x.test.ts');
//
// The parts take the tests in turn, so a new test is in one of them by itself. `test-parts.test.ts` sees that
// no part is missing.

let part = 1;
/** Before the file with the tests is imported. */
export const asPart = (which: number) => void (part = which);

export function inParts(of: number) {
  if (part > of) throw new Error(`Part ${part} of ${of} parts is not there.`);
  let seen = 0;
  const isMine = () => seen++ % of === part - 1;
  /** The cases of this part, for `describe.each`. */
  const mine = <T>(cases: readonly T[]) => cases.filter(isMine);
  type Loose = (...given: unknown[]) => unknown;
  const one = (...given: unknown[]) => void (isMine() && (test as unknown as Loose)(...given));
  const each = (cases: readonly unknown[]) => {
    const kept = mine(cases);
    return (...given: unknown[]) => void (kept.length && (test.each as unknown as (cases: readonly unknown[]) => Loose)(kept)(...given));
  };
  return { test: Object.assign(one, { each }) as unknown as typeof test, mine };
}
