// Which tests belong to what changed. Used by test-changed.ts and test-app-changed.ts.
// When in doubt the answer is “all”: a test too many only costs time.
import { execFileSync } from 'node:child_process';

export interface Change {
  path: string;
  isGone: boolean;
}
/**
 * `all` with the reason, or only these. An empty list means that no test of this kind belongs to the change.
 * `also` are tests that are known to belong to it, which run also when not all of them may.
 */
export type Choice = { all: string; also?: string[] } | { only: string[] };

/** Everything that differs from where this branch left main: committed, staged, not staged, and new files. */
export function changes(folder = process.cwd()): Change[] | null {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const base = git('merge-base', 'HEAD', 'main').trim();
    // Without renames, so that a moved file counts as gone and as new.
    const tracked = git('diff', '--name-status', '--no-renames', '-z', base).split('\0').filter(Boolean);
    const found: Change[] = [];
    for (let at = 0; at < tracked.length; at += 2) found.push({ path: tracked[at + 1]!, isGone: tracked[at] === 'D' });
    for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) found.push({ path, isGone: false });
    return found;
  } catch {
    return null;
  }
}

/** No test reads these. */
const NO_TEST = /^(docs|design|spikes)\/|\.md$|^\.gitignore$|^eslint\.config\.js$/;

/** For `npm test`: the files to give to `vitest related`, which follows the imports from there. */
export function forVitest(changed: Change[]): Choice {
  const only: string[] = [];
  for (const { path, isGone } of changed) {
    // Nothing here is imported by a test of vitest.
    if (NO_TEST.test(path) || /^tests\/(app|packaged|real)\/|^playwright[^/]*\.ts$|^src\/.*\.(css|html)$/.test(path)) continue;
    if (!/^(src|tests|scripts)\/.*\.tsx?$/.test(path)) return { all: `${path} can matter to any test` };
    // Every test file runs behind it, and no import says so.
    if (path === 'tests/no-posting.ts') return { all: `${path} runs before every test file` };
    if (isGone) return { all: `${path} is gone, so nothing says which tests used it` };
    only.push(path);
  }
  return { only };
}

const BROWSER = ['agent-browser', 'agent-debug', 'browser', 'browser-sign-in', 'browser-tab', 'browser-view', 'links', 'lost-page', 'point', 'studio', 'studio-window'];
const PANELS = ['hostile-ask', 'outside', 'panel-copy', 'panel-kit', 'panels', 'plugin-accounts', 'plugin-ask', 'plugin-keys', 'plugin-sending', 'plugins', 'slots', 'studio'];
/** Specs that look over the whole window, so every change on screen belongs to them too. */
export const EVERYWHERE = ['app', 'hostile-look', 'look', 'still', 'window'];

/**
 * For the app tests: folders that only some specs are about. What is not in here runs all of them. Add a line
 * only for a folder that nothing outside of it uses in a way that other specs see.
 */
export const APP_MAP: [folder: RegExp, specs: string[]][] = [
  [/^src\/app\/browser\/|^src\/(ui\/)?plugins\/browser\//, [...BROWSER, 'chat', 'room', 'small', 'tools']],
  [/^src\/app\/panels\/|^src\/ui\/plugins\/outside\//, PANELS],
  [/^src\/(ui\/)?plugins\/terminal\//, ['modes', 'panels', 'pulls', 'small', 'tools', 'watching']],
  [/^src\/(ui\/)?plugins\/search\//, ['approval', 'github', 'outside', 'plugin-accounts', 'tools']],
  [/^src\/(ui\/)?plugins\/schedules\//, ['schedules', 'summaries', 'tools']],
  [/^src\/ui\/studio\//, ['links', 'studio', 'studio-window']],
  [/^src\/web\//, ['local-pages', 'remote', 'small', 'web', 'web-panels-typing']],
  [/^src\/ui\/remote\//, ['local-pages', 'others', 'remote', 'small', 'web']],
];

export function forApp(changed: Change[]): Choice {
  const only = new Set<string>();
  let unknown: string | undefined;
  for (const { path, isGone } of changed) {
    // The app tests import nothing of the other tests.
    if (NO_TEST.test(path) || /^tests\/(?!app\/)|^vitest\.config\.ts$|^playwright\.packaged\.config\.ts$|^scripts\//.test(path)) continue;
    const spec = /^tests\/app\/([^/]+)\.spec\.ts$/.exec(path)?.[1];
    if (spec) {
      if (!isGone) only.add(spec);
      continue;
    }
    const specs = APP_MAP.find(([folder]) => folder.test(path))?.[1];
    if (!specs) {
      unknown ??= path;
      continue;
    }
    for (const one of [...specs, ...EVERYWHERE]) only.add(one);
  }
  const names = [...only].sort();
  return unknown ? { all: `${unknown} is in no folder of the map`, also: names } : { only: names };
}
