import { KINDS, type Kind, type SafeRules, type Stop } from './contract.ts';
import { globOf } from './globs.ts';
import type { Facts } from './pull-facts.ts';
import type { Accounts, ReadFile } from './read-facts.ts';
import { listed } from './shared.ts';
import { startsWhat } from './sensitive.ts';

// What is safe to approve without a look of the user. All rules have to hold. They go by what git and GitHub
// say of the exact commit that the agent read, and of the agent only by whether it found nothing: it can say
// no, and nothing that is written in a pull request can say yes. Whatever is not known does not hold.
// Nothing in here asks anybody, so that other rules can be tried on what came in before.

/** One commit of a pull request that an agent read, with all that the rules need to know of it. */
export interface Look {
  commit: string;
  /** The branch that it went into when the agent read it, and where it left that. Null when that was not one place. Absent for one of an earlier version. */
  into?: string;
  base?: string | null;
  at: number;
  /** Null until the agent is done. */
  said: { isClean: boolean; comments: number } | null;
  /** Null when there are too many to judge. */
  files: ReadFile[] | null;
  /** Null when GitHub did not say it. */
  accounts: Accounts | null;
  /** As GitHub said it when all of that could be approved, and until then the last time. */
  facts: Facts;
  /** Since when the agent is done, and the checks and the rest of GitHub are as they have to be. */
  settledAt: number | null;
  /** The user wrote a review of this commit, which changes what GitHub says of it. */
  hasActed: boolean;
  you: 'approved' | 'changes-asked' | null;
}

export interface Known {
  /** Who is signed in. */
  login: string;
  /** Approvals of the user, for the rule about people. */
  approved: { login: string; at: number; url: string }[];
}

const DAY = 24 * 60 * 60_000;
const APPROVED_WITHIN = 90 * DAY;
/** The account of GitHub itself, for what is written on its website. */
const WEBSITE = 'web-flow';

const TESTS = /(^|\/)(__tests__|__mocks__|__snapshots__|tests?|specs?|e2e|fixtures)\/|[._-](test|spec)\.[^./]+$|(^|\/)test_[^/]*\.py$/;
const TEXTS = /\.(po|pot|xlf|xliff|strings|stringsdict|arb|ftl|resx)$|(^|\/)(locales?|i18n|l10n|lang|languages?|translations?)\/(.*\/)?[^/]*\.(json|ya?ml|properties|txt|md)$/;
// Any other `.txt` can be a list that a program reads.
const DOCS = /\.(md|markdown|rst|adoc|asciidoc)$|(^|\/)docs?\/(.*\/)?[^/]*\.txt$|(^|\/)(readme|licen[cs]e|changelog|contributing|authors|notice)(\.txt)?$/;
const STYLES = /\.(css|scss|sass|less|styl|pcss)$/;

export function kindOf(path: string): Kind {
  const name = path.toLowerCase();
  if (TESTS.test(name)) return 'tests';
  if (TEXTS.test(name)) return 'texts';
  if (DOCS.test(name)) return 'docs';
  return STYLES.test(name) ? 'styles' : 'code';
}
/** A file with another name now counts by both. */
const namesOf = ({ path, oldPath }: ReadFile) => [...new Set([path, oldPath])];
const kindIn = ({ sign }: ReadFile, path: string): Kind => (sign === 'runs' ? 'code' : kindOf(path));
export const kindsOf = (files: ReadFile[]) => KINDS.filter((kind) => files.some((file) => namesOf(file).some((path) => kindIn(file, path) === kind)));

const PLACES: [RegExp, string][] = [
  [/(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|bun\.lockb?|deno\.(jsonc?|lock)|jsr\.json|requirements[^/]*\.(txt|in)|constraints[^/]*\.txt|pipfile(\.lock)?|pyproject\.toml|poetry\.lock|uv\.lock|setup\.(py|cfg)|environment\.ya?ml|go\.(mod|sum|work)|cargo\.(toml|lock)|gemfile(\.lock)?|[^/]*\.gemspec|composer\.(json|lock)|pom\.xml|[^/]*\.gradle(\.kts)?|gradle-wrapper\.[^/]*|gradle\.lockfile|libs\.versions\.toml|[^/]*\.(cs|fs|vb)proj|directory\.(build|packages)\.(props|targets)|packages\.(config|lock\.json)|nuget\.config|package\.(swift|resolved)|podfile(\.lock)?|cartfile[^/]*|pubspec\.(yaml|lock)|mix\.(exs|lock)|flake\.(nix|lock)|brewfile|conanfile[^/]*|vcpkg\.json)$|(^|\/)requirements\/[^/]*$/i, 'a list of packages'],
  [/(^|\/)(dockerfile[^/]*|[^/]*\.dockerfile|(docker-)?compose[^/]*\.ya?ml|makefile|gnumakefile|justfile|rakefile|taskfile\.ya?ml|build\.rs|(pre|post)?install(\.(sh|ps1|bat|cmd|[cm]?[jt]s|py|rb))?|(setup|bootstrap)\.(sh|ps1|bat|cmd))$/i, 'something that runs when somebody installs or builds it'],
  [/(^|\/)\.changeset\//i, 'which version comes out next'],
  [/(^|\/)(prompts?|skills)\/|(^|\/)skill\.md$|\.(prompt|instructions)\.md$/i, 'what agents are told or start with'],
];
const placeOf = (path: string) => startsWhat(path) ?? PLACES.find(([place]) => place.test(path))?.[1];

/** Those that some languages cannot do without, and wide or narrow spaces. None that turns the order of a whole line. */
const NEEDED = /[\u00A0\u00AD\u061C\u200B-\u200F\u202F]/g;
const EMOJI = /\p{Extended_Pictographic}(\uFE0F|\p{Emoji_Modifier}|\u200D(?=\p{Extended_Pictographic}))*|[0-9#*]\uFE0F?\u20E3/gu;
// U+FFFD is what is left of bytes that are no text.
const UNSEEN = /(?![ \t])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\uFFFD]/u;
const isMixed = (word: string) => /\p{Script=Latin}/u.test(word) && /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}]/u.test(word);

/** What a person cannot see in a line that came in. */
export function hiddenIn(line: string, kind: Kind): 'unseen' | 'mixed' | null {
  const text = line.replace(/\r$/, '').replace(EMOJI, '');
  if (UNSEEN.test(kind === 'texts' ? text.replace(NEEDED, '') : text)) return 'unseen';
  return kind !== 'docs' && kind !== 'texts' && (text.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).some(isMixed) ? 'mixed' : null;
}

/** In a page of a website, whatever makes it: scripts, parts of a program, and what is filled in from somewhere else. */
const RUNS = [
  /<\/?(script|iframe|frame|object|embed|applet|link|meta|base|form|svg|math|template)\b/i,
  /<[a-z][^>]*\son[a-z]+\s*=/i,
  /\b(javascript|vbscript|data\s*:\s*text\/html)\s*:/i,
  /!(ruby|!python)\//,
];
/** Only in documentation: texts have places to fill in too. Tools read `.md` as a program as well, such as Docusaurus and VitePress. */
const RUNS_IN_DOCS = [
  /<\/?(style\b|[A-Z][\w.]*[\s/>]|(?!https?:|mailto:)[a-z][\w]*[-.:][\w.:-]*[\s/>]|[^>]*\s[:@v][\w-]*=)/,
  /\{\{|\{%|<%|<\?(php|=)|--8<--|\$\{|\$\(/,
  /^\s*(import|export)\s+(.*\bfrom\b|["'{*]|default\b|const\b|let\b|function\b|class\b|async\b)/,
  /\{[^{}]*([(=;`.[]|=>)[^{}]*\}/, // What stands between these is a program there, and a name in it can be one too.
  /^\s*[-+*>]*\s*(`{3,}|~{3,}|:{3,})\s*\{/, // A block that is carried out, such as of Quarto or MyST.
  /^\s*(include|ifdef|ifndef|ifeval|link|pass|stem|eval)::|\bpass:/,
  /^\s*:[\w-]+:\s.*\b(exec|eval)|\b(raw|eval|exec|include|download)\b.*::/,
];
/** Directives of reStructuredText that only say how something looks. All others can bring in a file or run a program. */
const DIRECTIVE = /^\s*\.\.\s+(?:\|[^|]*\|\s+)?([\w:.-]+)::/;
const LOOKS = ['note', 'warning', 'tip', 'hint', 'important', 'caution', 'danger', 'attention', 'error', 'admonition', 'seealso', 'image', 'figure', 'code', 'code-block', 'contents', 'toctree', 'versionadded', 'versionchanged', 'deprecated', 'rubric', 'table', 'list-table', 'epigraph', 'topic', 'sidebar', 'index', 'centered', 'glossary', 'math', 'parsed-literal'];

/** Something in a line of documentation or texts that can run when a tool makes pages of it. Rather once too often: then the user looks. */
export function runsIn(line: string, kind: Kind): boolean {
  if (kind !== 'docs' && kind !== 'texts') return false;
  if (RUNS.some((one) => one.test(line))) return true;
  const directive = kind === 'docs' ? DIRECTIVE.exec(line)?.[1] : undefined;
  return kind === 'docs' && ((directive !== undefined && !LOOKS.includes(directive.toLowerCase())) || RUNS_IN_DOCS.some((one) => one.test(line)));
}

const SIGNS: Record<Exclude<ReadFile['sign'], 'runs' | null>, string> = {
  unseen: 'It has characters that nobody sees, or that change the order of others.',
  mixed: 'It has a word with letters of two alphabets, which can look like another word.',
  key: 'There is something in it that looks like a key or a password.',
  unread: 'It is too large for Puffin to look through.',
};
const LINK = '120000';
const SUBMODULE = '160000';
const PROGRAM = '100755';

function hides({ path, oldPath, mode, oldMode, added, isInLfs, sign }: ReadFile): string | null {
  const modes = [mode, oldMode];
  if (modes.includes(LINK)) return 'It changes a link to another file.';
  if (modes.includes(SUBMODULE)) return 'It changes which commit of another repository is used.';
  if (mode === PROGRAM && oldMode !== PROGRAM) return 'It makes a file one that can be run.';
  if (isInLfs) return 'The content of a file is somewhere else (Git LFS).';
  if ([path, oldPath].some((name) => hiddenIn(name, 'code') !== null)) return 'The name of a file has characters that nobody sees, or letters of two alphabets.';
  if (added === null) return 'It changes a file that is no text, so nobody read what is in it.';
  return sign && sign !== 'runs' ? SIGNS[sign] : null;
}

export const NAMES: Record<Kind, string> = { docs: 'documentation', texts: 'texts and translations', tests: 'tests', styles: 'styles', code: 'code' };
const lower = (text: string) => text.toLowerCase();
const stop = (rule: Stop['rule'], why: string, about: string | null = null): Stop => ({ rule, why, about });

function ofGitHub({ commit, facts }: Pick<Look, 'commit' | 'facts'>): Stop[] {
  const { isDraft, openThreads, hasMoreThreads, hasMoreVerdicts, review, verdicts, checks: all, hasRun, base, trunk, head, mergesItself } = facts;
  // What GitHub says of another commit says nothing of this one.
  if (head !== commit) return [stop('open', 'Another commit came before GitHub said how this one is.')];
  const no = verdicts.find(({ isYes }) => !isYes);
  const checks = all === 'passed' && !hasRun ? 'none' : all;
  return [
    ...(isDraft ? [stop('open', 'It is still a draft.')] : openThreads || hasMoreThreads ? [stop('open', 'A comment is still open.')] : no || review === 'changes-asked' ? [stop('open', 'Somebody asked for changes.', no?.login)] : hasMoreVerdicts ? [stop('open', 'It has more reviews than Puffin looks through.')] : []),
    ...(checks === 'passed' ? [] : [stop('checks', { none: 'No check ran, so nothing says that it works.', running: 'Its checks are not done.', failed: 'A check failed.' }[checks])]),
    ...(trunk === null || base !== trunk ? [stop('target', 'It does not go into the default branch.')] : mergesItself ? [stop('target', 'GitHub merges it by itself after an approval.')] : []),
  ];
}
/** The agent is done, and at GitHub nothing is in the way. From here on Puffin would approve it. */
export const isSettled = (look: Pick<Look, 'said' | 'commit' | 'facts'>) => look.said !== null && ofGitHub(look).length === 0;

export const isKnown = ({ approved }: Known, login: string, at: number, url: string) => approved.some((one) => lower(one.login) === lower(login) && one.url !== url && one.at <= at && one.at > at - APPROVED_WITHIN);

function ofPeople({ accounts, facts, commit, at }: Look, rules: SafeRules, known: Known): Stop[] {
  const no = (why: string, about?: string | null) => [stop('people', why, about)];
  const all = rules.people?.map(lower);
  const counts = (login: string) => lower(login) === lower(known.login) || (all ? all.includes(lower(login)) : isKnown(known, login, at, facts.url));
  if (!counts(facts.author.login)) return no(all ? 'It is of somebody who is not in your list.' : 'It is of somebody of whom you approved nothing in the last 90 days.', facts.author.login);
  if (!accounts?.pushes) return no('GitHub does not say who pushed to it.');
  const { commits, hasMore, pushes } = accounts;
  if (hasMore || hasMorePushes(accounts)) return no('It has more commits or pushes than Puffin looks through.');
  if (commits.at(-1)?.commit !== commit || pushes[0]?.commit !== commit) return no('GitHub does not say who pushed this commit.');
  // On its website GitHub itself makes the commit, and signs it. Without that anybody can write its name.
  const accountsOf = commits.flatMap(({ author, committer, isSigned }) => [author, committer === WEBSITE && isSigned ? author : committer]);
  if (accountsOf.includes(null)) return no('It has a commit of which GitHub knows no account.');
  const other = [...accountsOf, ...pushes.map(({ by }) => by)].find((login) => login === null || !counts(login));
  return other === undefined ? [] : no(other === null ? 'GitHub does not say who pushed to it.' : 'Somebody else also worked on it.', other);
}
const hasMorePushes = ({ pushes }: Accounts) => (pushes?.length ?? 0) >= 100;

export const linesOf = (files: ReadFile[]) => files.reduce((sum, { added, removed }) => sum + (added ?? 0) + (removed ?? 0), 0);

/** The rules that do not hold, the most telling first. All but the one about the day, which is about all of them together. */
export function judge(look: Look, rules: SafeRules, known: Known): Stop[] {
  const { said, files } = look;
  const all = files?.flatMap((file) => namesOf(file).map((path) => ({ file, path }))) ?? [];
  const place = all.find(({ path }) => placeOf(path));
  const hidden = files?.find((file) => hides(file));
  const kinds = files ? kindsOf(files) : [];
  const other = all.find(({ file, path }) => !rules.kinds.includes(kindIn(file, path)));
  const beside = kinds.includes('tests') ? all.find(({ file, path }) => ['styles', 'code'].includes(kindIn(file, path))) : undefined;
  const never = rules.paths.map(globOf);
  const barred = all.find(({ path }) => never.some((one) => one.test(path)));
  const lines = files ? linesOf(files) : 0;
  return [
    ...(said === null ? [stop('read', 'The agent is not done.')] : said.comments ? [stop('read', 'The agent has comments.')] : said.isClean ? [] : [stop('read', 'The agent does not say that all of it is fine.')]),
    ...(files === null ? [stop('read', 'It changes more files than Puffin judges, or its history is too tangled to say what a merge brings.')] : files.length ? [] : [stop('read', 'It changes nothing.')]),
    ...(place ? [stop('places', `It changes ${placeOf(place.path)}.`, place.path)] : []),
    ...(hidden ? [stop('hides', hides(hidden)!, hidden.path)] : []),
    ...ofGitHub(look),
    ...(other ? [stop('kinds', `It changes ${other.file.sign === 'runs' ? 'a page with something that can run when a website is made of it, which counts as code' : NAMES[kindOf(other.path)]}, and ${rules.kinds.length ? `your rules allow only ${listed(KINDS.filter((kind) => rules.kinds.includes(kind)).map((kind) => NAMES[kind]))}` : 'your rules allow no kind of file'}.`, other.path)] : beside ? [stop('kinds', 'It changes tests together with what they test.', beside.path)] : []),
    ...(lines > rules.lines ? [stop('lines', `It changes ${lines} lines, and your rules allow ${rules.lines}.`)] : []),
    ...ofPeople(look, rules, known),
    ...(barred ? [stop('paths', 'It changes something that you never want approved by itself.', barred.path)] : []),
  ];
}

export const dayIsFull = ({ perDay }: SafeRules): Stop => stop('day', `Your rules allow ${perDay} in a day, and they were used up.`);

// ---- The trial ----

/** One pull request of somebody else that an agent read, with what the user did with it. */
export interface Tried {
  url: string;
  repositoryId: string;
  number: number;
  title: string;
  author: Facts['author'];
  state: 'open' | 'merged' | 'closed';
  /** Each commit that was read, the oldest first. Never empty. */
  looks: Look[];
  /** It is gone, and GitHub still has to say what the user did with it. */
  isAsked: boolean;
}
export interface Verdict {
  look: Look;
  stops: Stop[];
  /** What the user did with it, when Puffin would have approved it. */
  is: 'missed' | 'agreed' | 'alone' | 'stopped';
  /** The rules that do not hold, by commit. */
  each: Map<string, Stop[]>;
}

/** What these rules would have done with each, by address. */
export function tryOut(all: Tried[], rules: SafeRules, known: Known): Map<string, Verdict> {
  const looks = all.flatMap(({ url, looks: some }) => some.map((look) => ({ url, look, stops: judge(look, rules, known) }))).sort((a, b) => (a.look.settledAt ?? a.look.at) - (b.look.settledAt ?? b.look.at));
  const onDay = new Map<string, number>();
  for (const one of looks) {
    if (one.stops.length) continue;
    const day = new Date(one.look.settledAt ?? one.look.at).toDateString();
    const count = onDay.get(day) ?? 0;
    if (count >= rules.perDay) one.stops.push(dayIsFull(rules));
    else onDay.set(day, count + 1);
  }
  const verdict = (some: typeof looks): Verdict => {
    const would = some.filter(({ stops }) => !stops.length);
    const missed = would.find(({ look }) => look.you === 'changes-asked');
    const agreed = would.find(({ look }) => look.you === 'approved');
    const { look, stops } = missed ?? agreed ?? would.at(-1) ?? some.at(-1)!;
    return { look, stops, is: missed ? 'missed' : agreed ? 'agreed' : would.length ? 'alone' : 'stopped', each: new Map(some.map((one) => [one.look.commit, one.stops])) };
  };
  return new Map([...Map.groupBy(looks, ({ url }) => url)].map(([url, some]) => [url, verdict(some)]));
}

/** What to leave out for one that the user did not agree with: the deepest folder with all of it, or the file. */
export function repairOf(files: ReadFile[] | null): string | null {
  const paths = [...new Set((files ?? []).flatMap(namesOf))];
  if (!paths.length) return null;
  if (paths.length === 1 && !paths[0]!.includes('/')) return paths[0]!;
  const [first, ...rest] = paths.map((path) => path.split('/').slice(0, -1));
  const same = first!.findIndex((part, at) => rest.some((other) => other[at] !== part));
  const folder = same === -1 ? first! : first!.slice(0, same);
  return folder.length ? `${folder.join('/')}/**` : null;
}
