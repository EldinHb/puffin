// How Playwright is called for specs that are named. Used by test-app.ts and test-app-changed.ts.

/**
 * One call of `playwright test` for each project that has some of them. `speed.spec.ts` measures time and has a project
 * of its own: the one of the app leaves it out, so asked for there it would be skipped without a word.
 */
export function appRuns(names: string[], rest: string[] = []): string[][] {
  const projects = [['app', names.filter((name) => name !== 'speed')], ['speed', names.filter((name) => name === 'speed')]] as const;
  // Without `--no-deps` Playwright would run all of a project that another one waits for.
  return projects.flatMap(([project, some]) => (some.length ? [['test', `--project=${project}`, '--no-deps', ...some.map((name) => `/${name}\\.spec\\.ts`), ...rest]] : []));
}

/** After these stands their value, and not the name of a spec. */
const WITH_VALUE = ['-g', '--grep', '--grep-invert', '-j', '--workers', '--repeat-each', '--retries', '--timeout', '--reporter', '--output', '--max-failures', '--trace', '--shard'];

/** What is given to `npm run test:app`, apart into the names of specs and the rest. */
export function appArgs(given: string[]) {
  const isName = (arg: string, at: number) => /^\w[\w-]*$/.test(arg) && !WITH_VALUE.includes(given[at - 1] ?? '');
  return { names: given.filter(isName), rest: given.filter((arg, at) => !isName(arg, at)) };
}
