import { isAbsolute, normalize, relative } from 'node:path';
import type { Host } from '../../plugin-api/index.ts';
import type { ChatRepository, ReviewItem, StepItem } from '../../protocol/index.ts';
import { ask, type Git } from './state.ts';

// What the project says about how its code should be, for who reviews the work of others, and what they looked
// at for it. The rules come from the default branch: the pull request could have changed its own version.

type Rules = NonNullable<NonNullable<ChatRepository['ofOthers']>['rules']>;

/** With a folder before it, one of these counts for what is in that folder. */
const RULES = /^(?<folder>(?:.*\/)?)(?:\.(?:claude|agents|codex|gemini)\/(?:rules\/.+\.md|skills\/.+\/SKILL\.md|(?:CLAUDE|AGENTS|GEMINI)\.md)|(?:CLAUDE|AGENTS|GEMINI)\.md)$/i;
/** All that agents take instructions or settings from. */
const FOR_AGENTS = /(^|\/)(\.(claude|codex|agents|agent|gemini)\/|(\.mcp\.json|(CLAUDE|AGENTS|GEMINI)(\.local|\.override)?\.md)$)/i;
/** A name goes to the agent among sentences of Puffin, so one that could be a sentence itself stays out. */
const PLAIN = /^[\w.@+/-]{1,200}$/;
const MOST_RULES = 40;
const MOST_CHANGED = 20;
const MOST_FILES = 100;

const listOf = (text: string | null) => (text ?? '').split('\0').filter(Boolean);
/** Both names of one that moved. */
const changedIn = async (git: Git, base: string, commit: string) => listOf(await ask(git, 'diff-tree', '-r', '-z', '--name-only', '--no-renames', '--no-commit-id', base, commit));

/** `trunk` is the newest commit of the default branch. Null when neither side has any. */
export async function rulesOf(host: Host, top: string, { branch, trunk, base, commit }: { branch: string; trunk: string; base: string; commit: string }): Promise<Rules | null> {
  const git: Git = (...args) => host.git(top, args);
  const changed = await changedIn(git, base, commit);
  const paths = listOf(await ask(git, 'ls-tree', '-r', '-z', trunk)).flatMap((line) => {
    const [about, path] = line.split('\t') as [string, string];
    const folder = about.startsWith('100') && PLAIN.test(path) ? RULES.exec(path)?.groups!.folder : undefined; // A link only holds a name.
    return folder !== undefined && changed.some((one) => one.startsWith(folder)) ? [path] : [];
  });
  // What is for all of it first, and skills last.
  const placeOf = (path: string) => (/skills\//i.test(path) ? 2 : /rules\//i.test(path) ? 1 : 0);
  paths.sort((a, b) => placeOf(a) - placeOf(b) || a.split('/').length - b.split('/').length || (a < b ? -1 : 1));
  const theirs = changed.filter((path) => FOR_AGENTS.test(path) && PLAIN.test(path));
  if (!paths.length && !theirs.length) return null;
  return { branch, commit: trunk, paths: paths.slice(0, MOST_RULES), changed: theirs.slice(0, MOST_CHANGED) };
}

/** Programs that show a whole file or a part of it. What only searched in one did not read it. */
const SHOWS = new Set(['cat', 'head', 'tail', 'nl', 'sed', 'less', 'more', 'bat']);
const words = (command: string) => (command.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/, '$2'));

/** What these steps could have read: a path, and the commit when it was that of one. */
function namedIn({ action, detail, state }: Pick<StepItem, 'action' | 'detail' | 'state'>): { path: string; at: string | null }[] {
  if (state !== 'done' || !detail) return [];
  if (action === 'read') return [{ path: detail, at: null }];
  if (action !== 'command') return [];
  // Codex names the shell too.
  const command = /^\S*sh -l?c (["'])([\s\S]*)\1$/.exec(detail)?.[2] ?? detail;
  return command.split(/\|\|?|&&|;|\n/).flatMap((part): { path: string; at: string | null }[] => {
    const [program = '', ...given] = words(part);
    if (SHOWS.has(program)) return given.filter((one) => !one.startsWith('-')).map((path) => ({ path, at: null }));
    const at = program === 'git' ? given.indexOf('show') : -1;
    return at < 0 ? [] : given.slice(at + 1).flatMap((one) => {
      const [, ref, path] = /^([^:]+):(.+)$/.exec(one) ?? [];
      return path ? [{ path, at: ref! }] : [];
    });
  });
}

/** `folder` is the copy in which it worked. */
export async function lookedAt(host: Host, top: string, { folder, steps, said, rules, base, commit }: { folder: string; steps: StepItem[]; said: string; rules: Rules | null; base: string; commit: string }): Promise<NonNullable<ReviewItem['looked']>> {
  const git: Git = (...args) => host.git(top, args);
  const all = steps.flatMap(namedIn).flatMap(({ path, at }) => {
    const inside = isAbsolute(path) ? relative(folder, path) : normalize(path);
    return inside.startsWith('..') || isAbsolute(inside) ? [] : [{ path: inside, at }];
  });
  const isOfRules = (at: string | null) => rules !== null && at !== null && at.length >= 7 && rules.commit.startsWith(at);
  const read = new Set(all.filter(({ at }) => isOfRules(at)).map(({ path }) => path));
  const changed = new Set(await changedIn(git, base, commit));
  const others = [...new Set(all.filter(({ at }) => !isOfRules(at)).map(({ path }) => path))].filter((path) => !changed.has(path)).slice(0, 1000);
  // Only what is a file there. A word of a command can be anything.
  const there = new Set(others.length ? listOf(await ask(git, '--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', commit, '--', ...others)) : []);
  const files = others.filter((path) => there.has(path));
  return {
    said: said || null, files: files.slice(0, MOST_FILES), more: Math.max(0, files.length - MOST_FILES),
    rules: rules && { branch: rules.branch, given: rules.paths, read: rules.paths.filter((path) => read.has(path)), changed: rules.changed },
  };
}
