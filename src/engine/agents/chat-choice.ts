import { resolve } from 'node:path';
import { git } from '../git.ts';
import { isCertain, sendingsIn } from '../guard.ts';
import { isInside, realPath } from '../paths.ts';
import { withoutPassword } from '../push.ts';
import { isNowhere, type Word } from '../shell.ts';
import { filled } from '../values.ts';

// What the user can allow for one chat, while it is in Auto with Puffin's safeguards: pushes to one address,
// or one kind of post in one repository. Then the safeguards do not ask for those in this chat. Nobody else
// judges them there.
//
// Never for the default branch, a push with force, deleting, merging, a release or publishing. When it
// is not certain that a command is only this, nothing is offered and an earlier choice does not count.

export interface Choice {
  /** What is kept, and compared later. */
  rules: string[];
  /** For the user, after "Allow". */
  words: string;
}

const POSTS: Record<string, string> = {
  'pr create': 'opening pull requests',
  'pr edit': 'changing pull requests',
  'pr comment': 'comments on pull requests',
  'issue create': 'opening issues',
  'issue edit': 'changing issues',
  'issue comment': 'comments on issues',
  'issue close': 'closing issues',
  'issue reopen': 'opening closed issues again',
};
/** They change nothing about which branch is pushed, or where to: none of them writes a file. */
const AROUND = new Set(['cd', 'echo', 'printf', 'cat', 'head', 'tail', 'grep', 'wc', 'true', 'sleep', 'date', 'ls', 'pwd', 'jq', 'cut', 'tr', 'test', '[', '[[']);
const AROUND_GIT = new Set(['add', 'commit', 'status', 'diff', 'log', 'show', 'rev-parse', 'rev-list', 'ls-files', 'describe', 'push']);
/** With one of these another place, program or repository can be meant than the one that is read here. */
const SETS_PLACE = /^(GIT_|GH_|GITHUB_|GITLAB_|SSH_|XDG_|HOME$|PATH$|path$|CDPATH$|IFS$)/;
/** Often the one that others build on or that is put online, also when git does not call it the default. */
const SHARED = /^(main|master|trunk|develop|development|dev|prod|production|staging|stable|(release|releases|hotfix)([/-].*)?|gh-pages)$/i;

/** What would let Puffin skip its question about this command in this chat. Null when there is no such thing. */
export async function choiceFor(command: string, cwd: string, folders: string[]): Promise<Choice | null> {
  const found = sendingsIn(command);
  const sends = found?.filter(({ sending }) => sending.kind !== 'unclear') ?? [];
  if (!sends.length || !sends.every(({ sending }) => isCertain(sending))) return null;
  const { commands, scope } = filled(command);
  // A file that is written first can be the settings of git.
  if (commands.some(({ words, writes }) => !writes.every(isNowhere) || words.some(({ text }) => /^--?o(u|$)/.test(text)))) return null;
  if (scope.functions.size || [...scope.variables.keys()].some((name) => SETS_PLACE.test(name))) return null;
  const at = placeIn(command, commands.map(({ words }) => words.map(({ text }) => text)), cwd, folders);
  const choices: { rule: string; words: string }[] = [];
  for (const { words } of sends) {
    const texts = words.map(({ text }) => text);
    const one = texts[0] === 'git' ? at && words.every(({ known }) => known) && (await pushOf(texts.slice(1), at)) : texts[0] === 'gh' ? await postOf(words, at) : null;
    if (!one) return null;
    if (!choices.some(({ rule }) => rule === one.rule)) choices.push(one);
  }
  return { rules: choices.map(({ rule }) => rule), words: choices.map(({ words }) => words).join(' and ') };
}

/** Whether the user chose this for the chat. */
export async function isChosen(rules: string[], command: string, cwd: string, folders: string[]): Promise<boolean> {
  if (!rules.length) return false;
  const choice = await choiceFor(command, cwd, folders).catch(() => null);
  return choice !== null && choice.rules.every((rule) => rules.includes(rule));
}

/** The folder where all of it runs, when nothing in it can change which branch or repository that is. */
function placeIn(command: string, commands: string[][], cwd: string, folders: string[]): string | null {
  const [, to] = /^\s*cd\s+("[^"$`\\]+"|'[^']+'|[^\s"'$`\\;&|()<>*?[\]{}~]+)\s*&&/.exec(command) ?? [];
  const started = commands.filter((words) => words.length > 0);
  if (started.filter(([program]) => program === 'cd').length !== (to ? 1 : 0)) return null;
  if (!started.every(([program = '', sub = '']) => AROUND.has(program) || program === 'gh' || (program === 'git' && AROUND_GIT.has(sub)))) return null;
  const at = realPath(to ? resolve(cwd, to.replace(/^(["'])(.*)\1$/s, '$2')) : cwd);
  return folders.some((folder) => isInside(realPath(folder), at)) ? at : null;
}

async function pushOf([, ...args]: string[], at: string): Promise<{ rule: string; words: string } | null> {
  const names = args.filter((text) => !/^(-u|--set-upstream|-q|--quiet|-v|--verbose|--progress|--no-progress|--porcelain)$/.test(text));
  if (names.length > 2 || names.some((text) => !/^[\w][\w./-]*$/.test(text))) return null;
  const ask = (...words: string[]) => git(at, words).catch(() => '');
  const [named, ref] = names;
  const open = await ask('symbolic-ref', '--quiet', '--short', 'HEAD');
  if (!open) return null;
  let remote = named;
  let branch = ref === 'HEAD' ? open : ref;
  if (branch === undefined) {
    const place = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(await ask('for-each-ref', '--format=%(push)', `refs/heads/${open}`));
    if (!place || (remote !== undefined && remote !== place[1])) return null;
    [, remote, branch] = place;
  } else if (!(await ask('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)) || (await ask('rev-parse', '--verify', '--quiet', `refs/tags/${branch}`))) return null;
  // With these a push goes elsewhere, or takes more along.
  const settings = await ask('config', '--get-regexp', String.raw`^(push\.(default|followtags|recursesubmodules)|remote\..*\.(push|mirror))$`);
  if (!settings.split('\n').filter(Boolean).every((line) => /^push\.(default (simple|current|nothing)|followtags false|recursesubmodules (no|false|check))$/i.test(line))) return null;
  const trunk = await ask('symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`);
  if (!trunk || trunk === `${remote}/${branch}` || SHARED.test(branch!)) return null;
  const urls = (await ask('remote', 'get-url', '--push', '--all', remote!)).split('\n').filter(Boolean);
  if (urls.length !== 1) return null;
  const url = urls[0]!;
  if (withoutPassword(url) !== url) return null; // It would be kept.
  return { rule: `push ${url}`, words: `pushes to ${nameOf(url) ?? url}` };
}

async function postOf(words: Word[], at: string | null): Promise<{ rule: string; words: string } | null> {
  const repositories = new Set<string>();
  const names: string[] = [];
  for (let index = 1; index < words.length; index++) {
    const { text, known, splits } = words[index]!;
    if (/^(-R|--repo)$/.test(text) || /^(-R|--repo=)./.test(text)) {
      const given = /^(-R|--repo)$/.test(text) ? words[++index] : { text: text.replace(/^(-R=?|--repo=)/, ''), known };
      const name = given?.known ? /^(?:https:\/\/)?(?:([\w.-]+\.[\w.-]+)\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(given.text) : null;
      if (!name) return null;
      repositories.add(shown(name[1] ?? 'github.com', name[2]!));
      continue;
    }
    // What can become several words can also be another repository, or an option that deletes.
    if (/^--?[\w-]*delete/.test(text) || (!known && (splits || text.startsWith('-') || !words[index - 1]!.text.startsWith('-')))) return null;
    const link = /^https:\/\/([\w.-]+)\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/\d+(?:[/?#].*)?$/.exec(text);
    if (link) repositories.add(shown(link[1]!, link[2]!));
    else if (!text.startsWith('-') && names.length < 2) names.push(text);
  }
  const kind = names.join(' ');
  if (!Object.hasOwn(POSTS, kind)) return null;
  if (!repositories.size) {
    const own = at && (await ownRepository(at));
    if (!own) return null;
    repositories.add(own);
  }
  const [repository, ...others] = repositories;
  return others.length ? null : { rule: `gh ${kind} ${repository!.toLowerCase()}`, words: `${POSTS[kind]} in ${repository}` };
}

/** The repository that `gh` takes here by itself. Only when it can be just one. */
async function ownRepository(at: string): Promise<string | null> {
  if (process.env.GH_REPO || process.env.GH_HOST) return null;
  const remotes = (await git(at, ['remote']).catch(() => '')).split('\n').filter(Boolean);
  if (remotes.length !== 1) return null;
  return nameOf(await git(at, ['remote', 'get-url', remotes[0]!]).catch(() => ''));
}

const shown = (host: string, name: string) => (host.toLowerCase() === 'github.com' ? name : `${host}/${name}`);

/** As in "owner/name". */
function nameOf(url: string): string | null {
  const [, host, name] = /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/(?:[^@/]*@)?|[^@/:]+@)([\w.-]+)(?::\d+)?[/:]([\w./-]+?)(?:\.git)?\/?$/.exec(url) ?? [];
  return host && name ? shown(host, name) : null;
}
