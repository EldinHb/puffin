/**
 * Files that take a minute or longer in a whole run, with their parts. Most of them break one piece of work off at
 * many steps, in real git repositories, or play a whole pull request. `npm test` leaves them out. Before the tests that
 * break work off got fewer steps they were over 90% of the time. They run when somebody names them, and in `npm run test:whole`.
 */
export const SLOW = [
  'approvals', 'approved-words', 'as-pulled', 'asked-again', 'clashes', 'copy-losses', 'copy-steps', 'from-before', 'github-again', 'github-goes-on',
  'github-pulls', 'goes-on', 'goes-on-moves', 'half-done', 'losses', 'merges', 'moves-cases', 'moves-more', 'new-branch', 'no-answer',
  'others-pulls', 'own-pulls', 'own-repository', 'plugin-code', 'programs-writes', 'put', 'random', 'rewritten', 'run-alone',
  'setup-swapped', 'setup-taken-back', 'several', 'several-crash', 'take-discard', 'take-names', 'take-new', 'take-over', 'take-pull',
  'take-refused', 'take-refused-always', 'take-renamed', 'take-switch', 'taken-back', 'team-copies', 'team-dropped', 'team-steps', 'unlocked',
  'unseen', 'watch', 'watch-again', 'watch-asks', 'watch-copies', 'watch-own-work', 'worktree-risks', 'worktrees',
];

/**
 * Which of them stay out of this run. `args` are those of vitest: `tests/watch`, `tests/watch.test.ts` and `watch` name
 * what begins with that. With `only` “quick” a name changes nothing, with “whole” all of them run.
 */
export function leftOut(args: string[], only = process.env.PUFFIN_TESTS): string[] {
  if (only === 'whole') return [];
  const named = only === 'quick' ? [] : args.flatMap((arg, index) => {
    if ((index === 0 && ['run', 'related', 'list', 'watch', 'dev'].includes(arg)) || arg.startsWith('-') || ['-t', '--testNamePattern'].includes(args[index - 1] ?? '')) return [];
    const isFile = /\.test\.ts(:\d+)?$/.test(arg);
    const name = arg.replace(/^.*\//, '').replace(/\.test\.ts(:\d+)?$/, '').replace(/-\d$/, '');
    return name.length > 1 && name !== 'tests' ? [{ name, isFile }] : [];
  });
  return SLOW.filter((slow) => !named.some(({ name, isFile }) => (isFile ? slow === name : slow.startsWith(name)))).flatMap((slow) => [`tests/${slow}.test.ts`, `tests/${slow}-[0-9].test.ts`]);
}
