import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * The files that take longest, the longest first: started last, one of them holds up the end. Vitest does
 * this by itself from what it saw the run before, and a new copy of the project has not seen any.
 */
const SLOW = ['copy-steps', 'team-copies', 'half-done', 'own-pulls', 'team-steps', 'new-branch', 'goes-on-crash', 'watch-again', 'several-crash', 'clashes', 'setup-taken-back', 'from-before'];

export default class SlowFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    const rank = ({ moduleId }: TestSpecification) => {
      const name = /([^/]+?)(-\d)?\.test\.ts$/.exec(moduleId)?.[1] ?? '';
      const at = SLOW.indexOf(name);
      return at < 0 ? SLOW.length : at;
    };
    return sorted.sort((a, b) => rank(a) - rank(b));
  }
}
