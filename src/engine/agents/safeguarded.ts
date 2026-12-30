import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { matchesGlob, resolve, sep } from 'node:path';
import { disk } from '../../platform/index.ts';
import type { SafeguardId } from '../../protocol/index.ts';
import { couldPush, everySending, SHELLS } from '../guard.ts';
import { isInside, realPath } from '../paths.ts';
import { callsIn, changedPaths, changesOneOf, changesSomething, destroys, destroysFiles, needsGitTool, UNKNOWN_FILES, worksIn } from '../risks.ts';
import { readScript, RESERVED, type Word } from '../shell.ts';
import { filled } from '../values.ts';
import { OTHERS_REASON, SENDS_REASON, THEIRS_REASON, type TurnRepository } from './agent.ts';
import { KEY_PLACES, readsKeys } from './claude-tools.ts';
import { closedPlace, whatItDoes } from './codex-commands.ts';

// What Puffin's safeguards are about, for “Auto with Puffin's safeguards”. No model judges there: a call asks when
// one of its concerns has its safeguard on, and runs when none does. A call can be about several things, so that
// turning one safeguard off never opens what another one is about.

export const UNREADABLE = 'Puffin cannot read what this does, so it could not check it for a push, a post, lost work or files that are closed to agents.';
export const NO_CHECKPOINT = 'There is no checkpoint, so you cannot get back what this changes.';
export const WORKTREE_REASON = 'This is another worktree, and checkpoints do not hold what is in it. A yes counts for all of it until the turn ends.';
export const HOOK_REASON = 'A hook in the settings of the agent starts this script by itself, outside any sandbox. After a yes, what is in it can do everything that you can do on this computer, without another question.';
export const SETTINGS_REASON = 'Git or another project reads its settings here, and those can run commands.';
export const TOOL_REASON = 'This is a tool of one of your MCP servers, and Puffin cannot tell what it does.';
const GIT_SETTINGS = 'It changes git’s settings, which can make git run programs.';
const OUTSIDE = 'It changes a file outside the project.';
const KEYS = 'Your keys and passwords can be in a place that it names.';

export interface Concern {
  id: SafeguardId;
  /** What the user reads with the question. */
  reason: string;
}

export interface Surroundings {
  repositories: readonly Pick<TurnRepository, 'folder' | 'origin' | 'repository' | 'access' | 'hasCheckpoint' | 'isOfOthers'>[];
  /** Files that the user's own hooks start. */
  hookScripts: string[];
  /** Where git or another project reads its settings. */
  closed: string[];
  /** The other worktrees, and those of them that the user agreed to. */
  worktrees: string[];
  agreed: ReadonlySet<string>;
}

/** The reason to ask, of the first concern whose safeguard is on. Null: it runs. Without `isOn` all are on. */
export const askedBy = (concerns: Concern[], isOn: (id: SafeguardId) => boolean = () => true): string | null => concerns.find(({ id }) => isOn(id))?.reason ?? null;

export async function commandConcerns(command: string, cwd: string, around: Surroundings): Promise<Concern[]> {
  const { repositories, hookScripts, agreed } = around;
  const found = sending(command);
  const concern = (id: SafeguardId, reason: string | false | null) => reason && found.push({ id, reason });
  const { paths, isUnclear } = changedPaths(command, cwd);
  concern('hooks', changesOneOf(hookScripts, command, cwd) ? HOOK_REASON : paths.some((path) => isSettings(path, around)) && SETTINGS_REASON);
  concern('hooks', needsGitTool(command) !== null && GIT_SETTINGS);
  concern('own-folder', repositories.some(({ folder, origin }) => folder !== origin && worksIn(command, cwd, origin)) && THEIRS_REASON);
  concern('others-code', repositories.some(({ isOfOthers }) => isOfOthers) && whatItDoes(command, cwd, []) !== 'reads' && OTHERS_REASON);
  for (const { folder, repository, access, hasCheckpoint } of repositories) {
    if (access !== 'change') continue; // Nothing changes there: that is refused.
    concern('lost', repository && hasCheckpoint ? await destroys(command, cwd, repository, [...agreed]) : changesSomething(command, cwd, folder) && NO_CHECKPOINT);
  }
  concern('outside', paths.some((path) => isOutside(path, around)) && OUTSIDE);
  concern('outside', namesKeys(command, cwd, around) && KEYS);
  concern('unreadable', cannotRead(command) && UNREADABLE);
  concern('unreadable', isUnclear && UNKNOWN_FILES);
  return found;
}

/** For a change of files by a tool of the agent, by their whole paths. */
export async function fileConcerns(paths: string[], around: Surroundings): Promise<Concern[]> {
  const { repositories, hookScripts, worktrees, agreed } = around;
  const found: Concern[] = [];
  const concern = (id: SafeguardId, reason: string | false | null) => reason && found.push({ id, reason });
  const real = paths.map((path) => realPath(path));
  const inside = real.filter((path) => repositories.some(({ folder }) => isInside(realPath(folder), path)));
  concern('hooks', real.some((path) => hookScripts.some((script) => isInside(path, script))) && HOOK_REASON);
  concern('hooks', inside.some((path) => isSettings(path, around)) && SETTINGS_REASON);
  concern('own-folder', real.some((path) => !inside.includes(path) && repositories.some(({ origin }) => isInside(realPath(origin), path))) && THEIRS_REASON);
  concern('lost', inside.some((path) => worktrees.some((worktree) => isInside(worktree, path) && !agreed.has(worktree))) && WORKTREE_REASON);
  for (const { folder, repository, access, hasCheckpoint } of repositories) {
    if (access !== 'change') continue;
    const own = inside.filter((path) => isInside(realPath(folder), path));
    concern('lost', repository && hasCheckpoint ? await destroysFiles(repository, own, [...agreed]) : own.some((path) => existsSync(path)) && NO_CHECKPOINT);
  }
  concern('outside', real.some((path) => isOutside(path, around)) && OUTSIDE);
  return found;
}

/**
 * Everything that goes out, each with its own safeguard. What Puffin cannot tell for certain can be a push as well as
 * a post, and is also something that it cannot read: turning one of these off leaves the others.
 */
function sending(command: string): Concern[] {
  return everySending(command).flatMap((found): Concern[] => {
    if (found.kind === 'push' || found.kind === 'post') return [{ id: found.kind, reason: `${found.reason} ${SENDS_REASON}` }];
    const ids: SafeguardId[] = [...(couldPush(found) ? ['push' as const] : []), 'post', 'unreadable'];
    return ids.map((id) => ({ id, reason: found.reason }));
  });
}

const isSettings = (path: string, { repositories, closed }: Surroundings) =>
  closed.some((one) => isInside(one, path)) || repositories.some(({ folder }) => isInside(realPath(folder), path) && closedPlace(realPath(folder), path) !== null);

/** Not in a project or the user's folder of it, and not a place for files that are thrown away. */
const isOutside = (path: string, { repositories }: Surroundings) =>
  !path.startsWith('/dev/') && ![...repositories.flatMap(({ folder, origin }) => [folder, origin]), ...disk.temporary].some((folder) => isInside(realPath(folder), path));

function namesKeys(command: string, cwd: string, { repositories }: Surroundings): boolean {
  const written = command.replace(/(^|[\s=<>])~(?=\/)/g, `$1"${homedir()}"`).replace(/\$(HOME\b|\{HOME\})/g, () => homedir());
  let redirected: Word[] = [];
  try {
    redirected = readScript(written).commands.flatMap(({ files }) => files);
  } catch {
    // Then `cannotRead` has it.
  }
  // A word with a value that only the shell knows names no place: without the value, "$a/$b" would read as all of the disk. One with
  // only wildcards says enough.
  const known = [...callsIn(written).flatMap(({ args }) => args), ...redirected].filter((word) => word.known || word.pattern);
  const words = known.map(({ text }) => (text.startsWith('-') ? (text.split('=')[1] ?? '') : text));
  return words.some((word) => {
    const path = word && resolve(cwd, word.replace(/^~(?=\/|$)/, homedir()));
    return path !== '' && !repositories.some(({ folder }) => isInside(folder, path)) && (readsKeys(repositories[0]!.folder, 'Read', { path }) !== null || mayBeKeys(path));
  });
}

/** With a wildcard, such as `~/.s*h/id_rsa`: whether the shell can fill it in with a place of keys. */
function mayBeKeys(path: string): boolean {
  if (!/[*?[]/.test(path)) return false;
  const parts = path.split(sep);
  return KEY_PLACES.some((place) => {
    const { length } = place.split(sep);
    return parts.length >= length && matchesGlob(place, parts.slice(0, length).join(sep));
  });
}

/** Whether it is not certain which programs this runs: it cannot be read to the end, or a program or a script is only known when it runs. */
function cannotRead(source: string, depth = 0): boolean {
  if (depth > 5) return true;
  let read;
  try {
    read = filled(source);
  } catch {
    return true;
  }
  // With its own IFS the shell cuts a value into other words than are read here, so a program from a variable is not known.
  if (/\bIFS=(?![\s;)]|$)/.test(source) && /(^|[;&|\n({]\s*)\$\{?\w/.test(source)) return true;
  return !read.complete || read.commands.some(({ words, input }) => {
    let rest = words;
    while (rest[0] && (RESERVED.has(rest[0].text) || /^\w+\+?=/.test(rest[0].text))) rest = rest.slice(1);
    const [first, ...args] = rest;
    if (!first) return false;
    if (!first.known) return true;
    const program = first.text.split('/').at(-1)!;
    if (program === 'eval') return !args.every(({ known }) => known) || cannotRead(args.map(({ text }) => text).join(' '), depth + 1);
    if (!SHELLS.test(program)) return false;
    const code = args.findIndex(({ text }) => /^-[a-z]*c[a-z]*$/i.test(text));
    const script = code >= 0 ? args.find(({ text }, index) => index > code && !/^[-+]/.test(text)) : input?.kind === 'text' ? input.text : undefined;
    if (script) return !script.known || cannotRead(script.text, depth + 1);
    return input?.kind === 'pipe';
  });
}
