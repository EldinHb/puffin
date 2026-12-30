import { RESERVED, RUNNERS, type Command, type Word } from './shell.ts';
import { filled, type Scope } from './values.ts';

// Finds commands that send something to another computer: push, merge or post to a remote.
//
// This helps, and is not a boundary. It reads a command, not what a script inside it does. With the
// sandbox on, what it misses still has no way out except an address that the user allows. Without
// the sandbox, what it misses is sent. When it cannot be sure about a program that can send, it is a
// "maybe": Ask, Accept edits, Plan and the safeguards ask then. In Auto nothing here is looked at.
//
// Variables, loops and functions are filled in first (`values.ts`). What is still unknown then does no
// harm in the place of a value, such as a number or the name of a repository, of something that only
// reads. It counts where it could become the command itself, a method or a field.

export interface Sending {
  /**
   * "push" and "post" are certain. Of "maybe" Puffin cannot tell. "unclear" can reach another computer
   * or cannot be read, and nothing says that it pushes or posts.
   */
  kind: 'push' | 'post' | 'maybe' | 'unclear';
  reason: string;
}

/** Git commands that send nothing. Anything else counts, since it may be an alias of push. */
const LOCAL_GIT = new Set(
  `add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout cherry cherry-pick clean clone
  commit config check-mailmap check-ref-format column commit-graph commit-tree count-objects describe diff diff-tree diff-files diff-index difftool fetch fmt-merge-msg format-patch for-each-ref fsck gc
  grep hash-object help init interpret-trailers log ls-files ls-remote ls-tree maintenance merge merge-base merge-file merge-tree mergetool mv name-rev
  notes pack-refs prune pull range-diff read-tree rebase reflog remote repack replace request-pull rerere reset restore rev-list rev-parse revert rm shortlog
  show show-branch show-ref sparse-checkout stash status stripspace submodule switch symbolic-ref tag update-index update-ref var
  verify-commit verify-pack verify-tag version whatchanged worktree write-tree`.split(/\s+/),
);
const PUSHING_GIT = new Set(['push', 'send-pack', 'http-push']);
export const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path', '--super-prefix', '--attr-source']);

/** Parts of GitHub's command line that only read, or only change this computer. With any option. */
const READING_GH =
  /^((pr|issue|repo|run|release|workflow|gist|label|cache|ruleset|project|org|variable|ssh-key|gpg-key|codespace|cs) (view|list|ls|diff|status|checks|check|watch|download|clone|checkout|get|item-list|field-list|logs)|release (verify|verify-asset)|repo (set-default|gitignore|license|credits)|secret list|extension (list|search|browse)|alias list|config (get|list)|attestation (verify|download|trusted-root))$/;
/** The same for GitLab's. */
const READING_GLAB = /^(mr|issue|ci|pipeline|pipe|job|repo|project|release|label|milestone|schedule|variable|snippet|incident|iteration) (view|list|ls|show|get|diff|status|trace|lint|checkout|clone|download|artifact|issues|search|contributors|approvers)$/;
const READING_GH_GROUPS = new Set(['search', 'status', 'help', 'version', 'browse', 'completion', '--version', '--help']);
/** Without more words these only tell how they work. */
const GROUPS = /^(pr|mr|issue|repo|project|run|ci|pipeline|job|release|workflow|gist|snippet|label|milestone|schedule|cache|ruleset|org|variable|secret|ssh-key|gpg-key|codespace|cs|auth|alias|config|extension|attestation|incident|iteration)$/;
/** What certainly changes something there. Of another word nobody here knows, such as of an alias or an extension. */
const CHANGING_GH =
  /^(create|new|edit|update|close|reopen|merge|comment|note|review|approve|unapprove|revoke|rebase|ready|lock|unlock|pin|unpin|transfer|develop|delete|remove|rm|rename|archive|unarchive|fork|sync|revert|update-branch|upload|delete-asset|run|trigger|enable|disable|rerun|retry|cancel|play|set|add|link|unlink|copy|mark-template|publish|subscribe|unsubscribe|item-(create|add|edit|delete|archive)|field-(create|delete)|deploy-key|autolink|mirror|for|import|board|stop|rebuild|ports)$/;
/** Of `gh api`: options with the next word as their value. */
const API_VALUES = new Set(['--cache', '--header', '--hostname', '--jq', '--preview', '--template', '--output', '-H', '-q', '-p', '-t', '--method', '-X', '--field', '-F', '--raw-field', '-f', '--input', '--form']);

/** Programs whose purpose is to send. */
const SENDERS = new Set(['hub', 'tea', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'netcat', 'socat', 'telnet', 'sendmail', 'mail']);
/** Programs that publish with one of their commands. */
const CLOUD = /^(create|update|delete|merge|deploy|push|upload|publish)(-|$)/;
const PUBLISHERS: Record<string, RegExp> = {
  ...Object.fromEntries(['npm', 'pnpm', 'yarn', 'bun'].map((name) => [name, /^(publish|unpublish|deprecate|dist-tag|owner)$/])),
  cargo: /^(publish|yank|owner)$/, gem: /^(push|yank|owner)$/, poetry: /^publish$/, uv: /^publish$/, twine: /^upload$/,
  docker: /^push$/, podman: /^push$/, helm: /^push$/, dotnet: /^(push|delete)$/, vsce: /^(publish|unpublish)$/, mvn: /^(deploy|release:perform)$/, gradle: /^publish(?!ToMavenLocal)/,
  az: CLOUD, aws: CLOUD, gcloud: CLOUD,
};
/** Before a word that a project itself can have given a meaning: `npm run deploy`. */
const OWN_SCRIPTS = new Set(['run', 'run-script', 'exec', 'x', 'dlx']);
const WEB = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const SENDING_WEB =
  /^(--request|--data.*|--form.*|--json|--upload-file|--variable|--post-.*|--method.*|--body-.*|--config|--execute|--quote)(=|$)|^-[a-zA-Z#]*[XdFTKQ]|^-e|^(post|put|patch|delete)$/i;
const SENDING_CURL_SHORT = /^-[a-zA-Z#]*[XdFTKQ]/;
/** Of these a value follows, which is not an address. */
const CURL_VALUES = /^(-[a-zA-Z#]*[oHuAebcmwEr]|--(output|header|user|user-agent|referer|cookie|cookie-jar|max-time|connect-timeout|write-out|retry|retry-delay|retry-max-time|cacert|cert|key|range|resolve|proxy|interface|limit-rate))$/;

export const SHELLS = /^(ba|z|da|k|fi|a|mk)?sh$/;
/** Programs that take a piece of code as a word. That is not read, only searched. */
const INTERPRETERS = /^(python[\d.]*|node|deno|bun|perl|ruby|php|osascript|awk|gawk|tclsh|lua|swift|expect)$/;
const NAMES_SENDER = /\b(git|gh|glab|hub|curl|wget|ssh|scp|rsync|sftp|npm|pnpm|yarn|docker|twine|cargo|sendmail)\b/i;

// Git and `gh` start programs that a setting names: for the pager, the editor, the connection, a password, a
// filter, a hook. There are many of those and each version can bring more. So these are the harmless ones, and of
// any other setting Puffin cannot tell what it does.
const HARMLESS_SETTINGS =
  /^((user|author|committer)\.(name|email|signingkey|useconfigonly)|(color|column|advice|rerere|versionsort|i18n|status)\..*|core\.(abbrev|autocrlf|bare|commentchar|commentstring|compression|eol|filemode|ignorecase|logallrefupdates|longpaths|precomposeunicode|preloadindex|quotepath|safecrlf|sharedrepository|symlinks|trustctime|untrackedcache|whitespace)|(commit|tag)\.(gpgsign|sort|verbose|cleanup|status|forcesignannotated)|init\.defaultbranch|pull\.(rebase|ff|octopus)|rebase\.(autosquash|autostash|updaterefs|stat|missingcommitscheck|abbreviatecommands|rebasemerges|forkpoint)|merge\.(conflictstyle|ff|log|autostash|renames|renamelimit|directoryrenames|stat|verbosity|branchdesc|defaulttoupstream)|diff\.(algorithm|colormoved|colormovedws|context|dirstat|ignoresubmodules|indentheuristic|interhunkcontext|mnemonicprefix|noprefix|orderfile|relative|renames|renamelimit|statgraphwidth|statnamewidth|submodule|suppressblankempty|wordregex|wserrorhighlight)|log\.(abbrevcommit|date|decorate|diffmerges|follow|mailmap|showroot|showsignature)|format\.pretty|fetch\.(all|parallel|prune|prunetags|recursesubmodules|showforcedupdates|writecommitgraph)|branch\.(sort|autosetupmerge|autosetuprebase)|push\.(autosetupremote|default|followtags)|http\.(lowspeedlimit|lowspeedtime|maxrequests|postbuffer|version)|gc\.(auto|autodetach|autopacklimit)|maintenance\.auto|pack\.(threads|windowmemory|depth|window)|index\.(threads|version)|checkout\.(defaultremote|guess|workers)|grep\.(column|linenumber|patterntype|extendedregexp|fullname|threads)|blame\.(coloring|date|showemail|showroot)|stash\.(showpatch|showstat|showincludeuntracked)|submodule\.(fetchjobs|recurse)|help\.autocorrect)$/;
/** Their value is a program, so that one can be harmless too. */
const PROGRAM_SETTINGS = /^(core\.(pager|editor|sshcommand|askpass|fsmonitor)|pager\..+|sequence\.editor|diff\.external|interactive\.difffilter|credential\.(.+\.)?helper)$/;
const HARMLESS_PROGRAM = /^(|true|false|:|cat|less( -[a-zA-Z]+)*|more|ssh( -[4Tq]| -o ?(BatchMode|ConnectTimeout|StrictHostKeyChecking|ServerAliveInterval)[= ][\w-]+)*)$/;
/** Variables that git, or `gh` with git, looks at. An own one with such a name is harmless, but nobody can know that. */
const PROGRAM_VARIABLES = /^(GIT_\w+|(GH|GLAB|GLAMOUR)_(PAGER|EDITOR|BROWSER|PATH|CONFIG_DIR)|(SSH_|SUDO_)?ASKPASS|SSH_ASKPASS_REQUIRE|PAGER|EDITOR|VISUAL|BROWSER|LESSOPEN|LESSCLOSE|HOME|XDG_CONFIG_HOME)$/;
const HARMLESS_VARIABLES =
  /^GIT_((AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|TERMINAL_PROMPT|MERGE_AUTOEDIT|OPTIONAL_LOCKS|DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR|NAMESPACE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|LFS_SKIP_SMUDGE|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS|NO_REPLACE_OBJECTS|ADVICE|PROGRESS_DELAY|REFLOG_ACTION|DIFF_OPTS|TRACE\w*|CURL_VERBOSE|SHA|HASH|COMMIT|COMMIT_\w+|BRANCH|REF|TAG|ROOT|REPO|STATUS|LOG|VERSION)$/;
/** With these words git itself starts what follows, here or on the other side. An option can be cut short. */
const STARTING_OPTIONS: Record<string, { long: string[]; short?: RegExp }> = {
  ...Object.fromEntries(['fetch', 'pull', 'ls-remote'].map((name) => [name, { long: ['--upload-pack', '--exec'] }])),
  clone: { long: ['--upload-pack', '--template'], short: /^-[a-z]*u/ },
  init: { long: ['--template'] },
  archive: { long: ['--exec'] },
  grep: { long: ['--open-files-in-pager'], short: /^-[a-zA-Z]*O/ },
  difftool: { long: ['--extcmd', '--tool'], short: /^-[a-z]*[xt]/ },
  mergetool: { long: ['--tool'], short: /^-[a-z]*t/ },
};

const maybe = (reason: string): Sending => ({ kind: 'maybe', reason });
const unclear = (reason: string): Sending => ({ kind: 'unclear', reason });
const UNKNOWN_SCRIPT = unclear('It runs a script that is only known when it runs.');
const UNKNOWN_PROGRAM = unclear('The program it runs is only known when it runs.');
/** The purpose of such a program is to reach another computer. */
const REACHES = unclear('It can send something to another computer.');
const CAN_SEND = maybe('It can send data to another computer.');
const SENDS: Sending = { kind: 'post', reason: 'It sends data to another computer.' };
const UNKNOWN_GIT = maybe('Puffin cannot tell which command this gives to git. It could push.');
const STARTS_PROGRAM = maybe('It names a program or a setting for git, and Puffin cannot tell what that starts. It could send something.');

/** Without quotes a value with spaces in it becomes several words, and each of those can be an option. A pattern becomes names of files, of which only the start is certain. */
const canAdd = ({ text, splits, pattern }: Word) => splits && (!pattern || /^[-*?[]/.test(text));

/** What was found on the way while `everySending` reads a script. */
let seen: Sending[] | null = null;

/** The one to tell the user. */
const worst = (found: (Sending | null)[]): Sending | null => {
  const all = found.filter((one) => one !== null);
  seen?.push(...all);
  // An unknown program comes last: alone it often counts for nothing, so it must not stand in the place of another.
  return all.find(isCertain) ?? all.find(({ kind }) => kind === 'maybe') ?? all.find((one) => one !== UNKNOWN_PROGRAM) ?? all[0] ?? null;
};
/** Sure to send something, and not only maybe. */
export const isCertain = (sending: Sending | null): sending is Sending & { kind: 'push' | 'post' } => sending?.kind === 'push' || sending?.kind === 'post';

/** For the record of what was done: why this command counts as sending, or null. Without a server on this computer, and without what nobody can read. */
export function sentBy(command: string): string | null {
  const sending = sendsSomething(command);
  return sending && (sending.kind !== 'unclear' || sending.reason === REACHES.reason) ? sending.reason : null;
}

/**
 * All that a command sends and may send, the one to tell the user first: also what `sendsSomething` leaves out because
 * something else in it says more. For what asks about each kind apart.
 */
export function everySending(source: string): Sending[] {
  seen = [];
  try {
    const first = sendsSomething(source);
    // Without a first one, what was seen on the way counts for nothing either.
    return first ? [first, ...seen.filter((one) => one !== first && one !== UNKNOWN_PROGRAM)] : [];
  } finally {
    seen = null;
  }
}

/** Whether what may be sent could be a push. Another program that only reaches a computer could not. */
export const couldPush = ({ reason }: Sending) => reason !== REACHES.reason && reason !== CAN_SEND.reason;

/** What this command sends, or null when it sends nothing that we can see. */
export function sendsSomething(source: string, depth = 0, scope?: Scope, args: Word[] | null = null): Sending | null {
  if (depth > 5) return UNKNOWN_SCRIPT;
  let script: ReturnType<typeof filled>;
  try {
    script = filled(source, scope, args);
  } catch {
    return UNKNOWN_SCRIPT; // Brackets in brackets in brackets, more than anyone writes.
  }
  const { commands, complete } = script;
  const found = commands.map((command) => ofCommand(command, depth, script.scope));
  if (commands.some(setsProgram) && /\b(git|gh|glab)\b/.test(source.replace(/\\\n|[\\'"]/g, ''))) found.push(STARTS_PROGRAM);
  if (!complete && NAMES_SENDER.test(source.replace(/[\\'"\n]/g, ''))) found.push(maybe('Puffin cannot read this command with certainty.'));
  const first = worst(found);
  // Many builds start a program by a variable. That only counts when a sending one is named somewhere.
  return depth === 0 && first === UNKNOWN_PROGRAM && !/push/i.test(source) && !NAMES_SENDER.test(source.replace(/\\\n|[\\'"]/g, '')) ? null : first;
}

/** Each command of a script that sends something, with its own words from the program on. Null when not all of it can be read. */
export function sendingsIn(source: string): { sending: Sending; words: Word[] }[] | null {
  try {
    const { commands, complete, scope } = filled(source);
    const own = (words: Word[]) => words.slice(words.findIndex(({ text }) => !RESERVED.has(text) && !/^\w+\+?=/.test(text)));
    const found = commands.map((command) => ({ sending: ofCommand(command, 0, scope), words: own(command.words) }));
    return complete ? found.filter((one): one is { sending: Sending; words: Word[] } => one.sending !== null) : null;
  } catch {
    return null;
  }
}

function ofCommand(command: Command, depth: number, scope: Scope): Sending | null {
  if (command.files.some(({ text }) => /^\/dev\/(tcp|udp)\//.test(text))) return unclear(CAN_SEND.reason);
  let { words } = command;
  while (words[0] && (RESERVED.has(words[0].text) || /^\w+\+?=/.test(words[0].text))) words = words.slice(1);
  return ofWords(words, command, depth, scope);
}

/** Whether it sets a variable that says which program git or `gh` starts, for itself or for what comes after it. */
function setsProgram({ words }: Command): boolean {
  const isSetting = ({ text }: Word) => /^\w+\+?=/.test(text);
  const start = words.findIndex((word) => !RESERVED.has(word.text) && !isSetting(word));
  const program = words[start]?.text ?? '';
  const isDeclaring = /^(export|declare|typeset)$/.test(program);
  return words.some((word, index) => {
    if (start >= 0 && index >= start && !isDeclaring && !RUNNERS.has(program)) return false;
    const [, name, value] = /^(\w+)(?:\+?=([^]*))?$/.exec(word.text) ?? [];
    if (!name || (value === undefined && !isDeclaring) || !PROGRAM_VARIABLES.test(name) || HARMLESS_VARIABLES.test(name)) return false;
    return value === undefined || !word.known || !HARMLESS_PROGRAM.test(value) || /^(HOME|XDG_CONFIG_HOME)$/.test(name);
  });
}

function ofWords(words: Word[], command: Command, depth: number, scope: Scope): Sending | null {
  const [first, ...rest] = words;
  if (!first) return null;
  if (!first.known) return UNKNOWN_PROGRAM;
  const program = first.text.split('/').at(-1)!.toLowerCase();
  const inside: Inside = (script, args) => sendsSomething(script, depth + 1, scope, args);

  if (SHELLS.test(program)) return ofShell(rest, command, inside);
  if (program === 'eval') return rest.every(({ known }) => known) ? inside(rest.map(({ text }) => text).join(' ')) : unclear('It builds a command that is only known when it runs.');
  if (RUNNERS.has(program)) return ofRunner(program, rest, command, depth, scope);
  if (INTERPRETERS.test(program)) {
    const code = [...rest, ...(command.input?.kind === 'text' ? [command.input.text] : [])];
    return code.some(({ text }) => NAMES_SENDER.test(text) || /urlopen|requests\.|fetch\(|https?\b.*(post|put)/i.test(text))
      ? unclear('It runs code that can send something.')
      : null;
  }
  if (program === 'git') return ofGit(rest, inside);
  if (program.startsWith('git-')) return ofGit([{ ...first, text: program.slice(4) }, ...rest], inside);
  if (program === 'gh' || program === 'glab') return ofGh(program, rest, command, inside);
  if (WEB.has(program)) return ofWeb(program, rest);
  if (program === 'hub' || program === 'tea') {
    if (rest.some(({ text }) => PUSHING_GIT.has(text))) return { kind: 'push', reason: 'It pushes to a remote.' };
    return rest.some(({ text }) => CHANGING_GH.test(text)) ? { kind: 'post', reason: 'It posts something.' } : maybe(`“${program}” can post something.`);
  }
  if (SENDERS.has(program)) return REACHES;
  const publishes = Object.hasOwn(PUBLISHERS, program) ? PUBLISHERS[program] : undefined;
  if (publishes) {
    const names = rest.filter(({ text, known }) => !known || !text.startsWith('-')).slice(0, 4);
    const own = publishes === CLOUD ? -1 : names.findIndex(({ text }) => OWN_SCRIPTS.has(text));
    const isList = (index: number) => /^(ls|list)$/.test(names[index + 1]?.text ?? '');
    if (rest.some(({ text }) => text === '--push') || names.some(({ text }, index) => publishes.test(text) && (own < 0 || index < own) && !isList(index))) return { kind: 'post', reason: 'It publishes or changes something on another computer.' };
    if (/^(docker|podman)$/.test(program) && names.some(({ text }) => /^(build|bake)$/.test(text)) && rest.some(canAdd)) return maybe('It can publish something.'); // With --push.
    if (names.some(({ text }) => publishes.test(text)) || (names[0] && !names[0].known)) return maybe('It can publish something.');
  }
  return null;
}

type Inside = (script: string, args?: Word[]) => Sending | null;

function ofWeb(program: string, rest: Word[]): Sending | null {
  const isCurl = program === 'curl';
  const plain = rest.filter((_, index) => !(isCurl && index > 0 && CURL_VALUES.test(rest[index - 1]!.text)));
  const isUnclear = rest.some(canAdd) || plain.some(({ text, known, pattern }) => !pattern && !known && text.startsWith('-'));
  const texts = plain.map(({ text }) => text);
  const isSending = ({ text }: Word) => (isCurl ? SENDING_CURL_SHORT.test(text) || (text.startsWith('--') && SENDING_WEB.test(text)) : SENDING_WEB.test(text) || (program !== 'wget' && /^\w[\w.-]*(:=|=(?!=))/.test(text)));
  let sending = plain.filter(isSending);
  if (isCurl) {
    // To only read, with a method that says so, or with the data in the address.
    const asks = texts.some((text) => /^(-[a-zA-Z#]*G|--get)$/.test(text));
    const isMethod = (text: string) => /^(-[a-zA-Z#]*X|--request)$/.test(text);
    const reads = (text: string | undefined) => /^(GET|HEAD)$/i.test(text ?? '');
    sending = sending.filter(({ text }) => {
      if (isMethod(text)) return !reads(texts[texts.indexOf(text) + 1]);
      const [, joined] = /^(?:-[a-zA-Z#]*X|--request=)(.+)$/.exec(text) ?? [];
      return joined !== undefined ? !reads(joined) : !(asks && /^(-[a-zA-Z#]*d|--data)/.test(text));
    });
  }
  if (!isUnclear && !sending.length) return null;
  const places = plain.filter(({ text }) => /^(https?:\/\/|localhost\b|\w[\w.-]*\.\w+[/:])/i.test(text));
  const isLocal = ({ text, known }: Word) => known && /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(text);
  if (!isUnclear && places.length > 0 && places.every(isLocal)) return unclear(CAN_SEND.reason); // Such as a server under test.
  const isFromFile = sending.every(({ text }) => /^(-[a-zA-Z#]*K|--config)/.test(text));
  return !isFromFile && places.some((place) => !isLocal(place)) ? SENDS : CAN_SEND;
}

function ofShell(rest: Word[], { input }: Command, inside: Inside): Sending | null {
  const isCode = rest.findIndex(({ text }) => /^-[a-z]*c[a-z]*$/i.test(text));
  if (isCode >= 0) {
    const at = rest.findIndex(({ text, known }, index) => index > isCode && (!known || !/^[-+]/.test(text)));
    if (at < 0) return null;
    return rest[at]!.known ? inside(rest[at]!.text, rest.slice(at + 2)) : UNKNOWN_SCRIPT;
  }
  if (rest.some(({ known, splits }) => !known && splits)) return UNKNOWN_SCRIPT;
  const isFile = rest.some(({ text, known }) => !known || !/^[-+]/.test(text));
  if (isFile && !rest.some(({ text }) => text === '-s')) return null; // What is in a file is for the sandbox.
  if (!input) return null;
  if (input.kind !== 'text' || !input.text.known) return UNKNOWN_SCRIPT;
  return inside(input.text.text);
}

/** Stands for what xargs and find put in the place of {}, where that is code. */
const ANYTHING = '$PUFFIN_ANYTHING';

/** The options of all these programs are not worth knowing: any word that names a program that sends counts. */
function ofRunner(program: string, given: Word[], command: Command, depth: number, scope: Scope): Sending | null {
  const fill = (words: Word[]) => ofWords(words, { ...command, input: null }, depth, scope);
  if (program === 'command' && /^-[pvV]*[vV]/.test(given[0]?.text ?? '')) return null; // Only says where it is.
  if (program === 'find') {
    const starts = given.flatMap(({ text }, index) => (/^-(exec|execdir|ok|okdir)$/.test(text) ? [index + 1] : []));
    return worst(starts.map((start) => {
      const end = given.findIndex(({ text }, index) => index > start && (text === ';' || text === '+'));
      return fill(instead(given.slice(start, end < 0 ? undefined : end), '{}', null));
    }));
  }
  if (program === 'xargs') {
    const start = startOf(given);
    if (start !== null) {
      const options = given.slice(0, start).map(({ text }) => text);
      const at = options.findIndex((text) => /^(-[IJ]|-i|--replace)/.test(text));
      const mark = at < 0 ? null : /^-[IJ]$/.test(options[at]!) ? options[at + 1]! : options[at]!.replace(/^(-[IJi]|--replace=?)/, '') || '{}';
      const lines = command.input?.kind === 'text' && command.input.text.known ? command.input.text.text.split('\n').slice(0, 64) : null;
      const words = given.slice(start);
      if (mark !== null) return worst((lines ?? [null]).map((line) => fill(instead(words, mark, line))));
      const known = (lines ?? []).flatMap((line) => line.split(/\s+/)).filter(Boolean);
      // With an option for how many at a time, each of them can come first.
      const more = lines === null ? [[{ text: '', known: false, splits: true, pattern: false }]] : [known, ...known.slice(0, 64).map((text) => [text])].map((texts) => texts.map((text) => ({ text, known: true, splits: false, pattern: false })));
      return worst(more.map((added) => fill([...words, ...added])));
    }
  }
  const added: Word[] = program === 'xargs' || program === 'parallel' ? [{ text: '', known: false, splits: true, pattern: false }] : [];
  const rest = program === 'parallel' ? instead(given, '{}', null) : given;
  const found: (Sending | null)[] = [];
  for (const [index, { text, known }] of rest.entries()) {
    if (program === 'env' && rest.slice(0, index).every((word) => /^(-|\w+=)/.test(word.text)) && (text.startsWith('-S') || text.startsWith('--split-string'))) return UNKNOWN_SCRIPT;
    if (!known) {
      // The value of an option or a variable is harmless; a word that can be the program is not.
      const before = rest.slice(0, index).every((word) => /^(-|\w+=)/.test(word.text));
      if (before && !/^\w+=/.test(text)) found.push(UNKNOWN_PROGRAM);
      continue;
    }
    if (/\s/.test(text)) {
      if (program !== 'env') found.push(sendsSomething(text, depth + 1, scope)); // As in: watch "git push"
      continue;
    }
    const name = text.split('/').at(-1)!.toLowerCase();
    const starts =
      SHELLS.test(name) || INTERPRETERS.test(name) || RUNNERS.has(name) || SENDERS.has(name) || Object.hasOwn(PUBLISHERS, name) || WEB.has(name) || name === 'gh' || name === 'glab' || name === 'eval' || /^git(-|$)/.test(name);
    if (starts) found.push(ofWords([...rest.slice(index), ...added], command, depth, scope));
  }
  return worst(found);
}

/** Where the program of xargs begins, or null with an option that is not known here. */
function startOf(words: Word[]): number | null {
  for (let index = 0; index < words.length; index++) {
    const { text } = words[index]!;
    if (!text.startsWith('-')) return words[index]!.known ? index : null;
    if (/^-([IJLnPsERSd]|-(max-args|max-procs|max-lines|max-chars|delimiter|arg-file|eof))$/.test(text)) index++;
    else if (!/^-([0rtxpo]+|i.*|[IJLnPsERSd].+|-(null|no-run-if-empty|verbose|interactive|open-tty|exit|replace.*|(max-args|max-procs|max-lines|max-chars|delimiter|arg-file|eof)=.*))$/.test(text)) return null;
  }
  return null;
}

/** These words with something in the place of a mark. It is unknown when `value` is null. */
const instead = (words: Word[], mark: string, value: string | null): Word[] =>
  words.map((word) => {
    if (!word.text.includes(mark)) return word;
    if (value !== null) return { ...word, text: word.text.replaceAll(mark, value) };
    return /\s/.test(word.text) ? { ...word, text: word.text.replaceAll(mark, ANYTHING) } : { ...word, text: word.text.replaceAll(mark, ''), known: false, splits: false, pattern: false };
  });

function ofGit(rest: Word[], inside: Inside): Sending | null {
  let index = 0;
  let starts: Sending | null = null;
  const setting = (name: string, value: Word) => {
    if (!isHarmlessSetting(name, value)) starts = worst([starts, value.known && PROGRAM_SETTINGS.test(name.toLowerCase()) ? inside(value.text.replace(/^!/, '')) : null, STARTS_PROGRAM]);
  };
  for (; index < rest.length; index++) {
    const { text, known } = rest[index]!;
    if (canAdd(rest[index]!)) return UNKNOWN_GIT;
    // Of `--git-dir=$x` only the place is unknown. A setting could be an alias.
    if (!known && !/^--(git-dir|work-tree|namespace)=/.test(text)) return UNKNOWN_GIT;
    if (!text.startsWith('-')) break;
    if (text === '--version' || text === '--help') return null;
    if (text.startsWith('--exec-path=')) starts = worst([starts, STARTS_PROGRAM]);
    const isSetting = text === '-c' || /^--config-env(=|$)/.test(text);
    if (!isSetting && !GIT_OPTIONS_WITH_VALUE.has(text)) continue;
    const value = text.startsWith('--config-env=') ? { ...rest[index]!, text: text.slice('--config-env='.length) } : rest[++index];
    if (!value) continue;
    if (canAdd(value)) return UNKNOWN_GIT;
    if (!isSetting) continue;
    if (!value.known && !/^[\w-]+\.[\w.-]+=/.test(value.text)) return UNKNOWN_GIT;
    if (/^alias\./i.test(value.text)) return maybe('It uses a git alias, which can push.');
    const [, name = '', given] = /^([^=]*)(?:=([^]*))?$/.exec(value.text)!;
    // Of `--config-env` the value is in a variable.
    setting(name, { ...value, text: given ?? 'true', known: value.known && text === '-c' });
  }
  return worst([ofGitCommand(rest[index]?.text.toLowerCase(), rest.slice(index + 1), inside), starts]);
}

function ofGitCommand(command: string | undefined, after: Word[], inside: Inside): Sending | null {
  if (command === undefined) return null;
  if (PUSHING_GIT.has(command)) return { kind: 'push', reason: 'It pushes to a remote.' };
  if ((command === 'subtree' || command === 'lfs') && after[0]?.text === 'push') return { kind: 'push', reason: 'It pushes to a remote.' };
  if (command === 'subtree' && /^(add|merge|split|pull)$/.test(after[0]?.text ?? '')) return null;
  if (command === 'lfs' && (!after.length || /^(ls-files|status|track|untrack|env|version|logs|pointer|fetch|pull|install|checkout|prune|migrate|help)$/.test(after[0]!.text))) return null;
  if (!LOCAL_GIT.has(command)) return maybe(`“git ${command}” can send something to a remote.`);

  if (startsByOption(command, after)) return STARTS_PROGRAM;
  if (command === 'config') return ofConfig(after);
  // These start a command that is in their words.
  const run = (words: Word[]) => (words.every(({ known }) => known) ? inside(words.map(({ text }) => text).join(' ')) : UNKNOWN_SCRIPT);
  if (command === 'submodule' && after.some(({ text }) => text === 'foreach')) {
    return run(after.slice(after.findIndex(({ text }) => text === 'foreach') + 1).filter(({ text }) => text !== '--recursive'));
  }
  if (command === 'bisect' && after[0]?.text === 'run') return run(after.slice(1));
  if (command === 'rebase') {
    for (const [place, { text, known }] of after.entries()) {
      const isNext = text === '-x' || text === '--exec';
      if (!isNext && !/^(-x|--exec=)/.test(text)) continue;
      const found = isNext ? run(after.slice(place + 1, place + 2)) : known ? inside(text.replace(/^(-x|--exec=)/, '')) : UNKNOWN_SCRIPT;
      if (found) return found;
    }
  }
  return null;
}

function isHarmlessSetting(given: string, { text, known }: Word): boolean {
  const name = given.toLowerCase();
  if (HARMLESS_SETTINGS.test(name)) return true;
  if (name === 'core.hookspath') return known && /^(|\/dev\/null)$/.test(text);
  return known && PROGRAM_SETTINGS.test(name) && HARMLESS_PROGRAM.test(text);
}

function startsByOption(command: string, after: Word[]): boolean {
  if (command === 'clone') {
    const values = after.flatMap(({ text }, index) => (/^(-c|--config)$/.test(text) ? [after[index + 1]] : /^(-c|--config=)./.test(text) ? [{ ...after[index]!, text: text.replace(/^(-c|--config=)/, '') }] : []));
    if (values.some((value) => value && !isHarmlessSetting(value.text.split('=')[0]!, { ...value, text: value.text.slice(value.text.indexOf('=') + 1) }))) return true;
  }
  const isStrategy = /^(merge|pull|rebase|cherry-pick|revert)$/.test(command);
  // Another strategy than those of git is a program with that name.
  if (isStrategy && after.some(({ text }, index) => /^(-s|--strategy)$/.test(text) && !/^(ort|recursive|resolve|octopus|ours|subtree)$/.test(after[index + 1]?.text ?? ''))) return true;
  const options = Object.hasOwn(STARTING_OPTIONS, command) ? STARTING_OPTIONS[command] : undefined;
  return options !== undefined && after.some((word) => {
    const [name = ''] = word.text.split('=');
    if (canAdd(word) || (!word.known && !word.pattern && /^-*$/.test(word.text))) return true;
    return name.startsWith('--') ? name.length > 4 && options.long.some((long) => long.startsWith(name)) : (options.short?.test(name) ?? false);
  });
}

/** What it writes counts from then on for each git command. */
function ofConfig(after: Word[]): Sending | null {
  if (after.some(canAdd)) return STARTS_PROGRAM;
  if (after.some(({ text }) => /^(--(get|list|unset|remove-section|name-only|show-)|-l$|get$|list$|unset$|remove-section$)/.test(text))) return null;
  if (after.some(({ text }) => /^(-e|--edit|edit)$/.test(text))) return null; // An editor, for a person.
  const words = after.filter(({ text }, index) => !text.startsWith('-') && !/^(-f|--file|--blob|--type|--comment|--value|--default)$/.test(after[index - 1]?.text ?? ''));
  const [name, value] = words[0]?.text === 'set' ? words.slice(1) : words;
  if (!name || !value) return name?.known === false ? STARTS_PROGRAM : null;
  return name.known && isHarmlessSetting(name.text, value) ? null : STARTS_PROGRAM;
}

function ofGh(program: 'gh' | 'glab', rest: Word[], command: Command, inside: Inside): Sending | null {
  const place = program === 'gh' ? 'GitHub' : 'GitLab';
  const post: Sending = { kind: 'post', reason: `It changes something on ${place}.` };
  const cannotTell = maybe(`Puffin cannot tell what this does on ${place}. It could change something there.`);
  let index = 0;
  while (rest[index]?.text.startsWith('-') && !READING_GH_GROUPS.has(rest[index]!.text)) index += rest[index]!.text.includes('=') ? 1 : 2; // Such as -R owner/name.
  if (rest.slice(0, index).some(canAdd)) return cannotTell; // Of `-R $repo` it can be another command.
  const [group, ...others] = rest.slice(index);
  let from = 0;
  while (others[from]?.text.startsWith('-') && others[from]!.text !== '--help') from += others[from]!.text.includes('=') ? 1 : 2;
  const [action, ...after] = others.slice(from);
  if (!group) return null;
  if (!group.known || others.slice(0, from).some(canAdd)) return cannotTell;
  if (READING_GH_GROUPS.has(group.text)) return null;
  if (group.text === 'api') return ofApi(rest.slice(index + 1), command, post, cannotTell);
  if (!action && !GROUPS.test(group.text)) return maybe(`Puffin does not know “${program} ${group.text}”. It could change something on ${place}.`); // Such as an alias or an extension.
  if (!action || action.text === '--help' || (after[0]?.known && after[0].text === '--help')) return null;
  if (!action.known) return cannotTell;
  if (group.text === 'auth') return action.text === 'status' ? null : maybe(`It does something with your sign-in to ${place}.`);
  if (group.text === 'label' && action.text === 'clone') return post; // To a repository there.
  if (/^(deploy-key|autolink)$/.test(action.text) && /^(list|ls|view)$/.test(after[0]?.text ?? '')) return null;
  if (action.text === 'clone') {
    // What stands behind the two lines is for git.
    const more = after.findIndex(({ text }) => text === '--');
    return after.some(canAdd) ? cannotTell : more < 0 ? null : ofGitCommand('clone', after.slice(more + 1), inside);
  }
  // Of the ones below, no option that a value could bring along changes anything on the other side: they look, choose
  // what is shown, open a browser or write a file here. `gh` only takes options that are written in full.
  if ((program === 'gh' ? READING_GH : READING_GLAB).test(`${group.text} ${action.text}`)) return null;
  if (['alias', 'config', 'extension'].includes(group.text)) return maybe(`It changes the settings of ${program}, which can start a program.`);
  return CHANGING_GH.test(action.text) ? post : maybe(`Puffin does not know “${program} ${group.text} ${action.text}”. It could change something on ${place}.`);
}

/** A request reads, unless its method, a field or what it sends says something else. */
function ofApi(rest: Word[], command: Command, post: Sending, cannotTell: Sending): Sending | null {
  const fields: Word[] = [];
  const inputs: Word[] = [];
  let address: Word | null = null;
  let method: Word | null = null;
  let isUnclear = false;
  for (let index = 0; index < rest.length; index++) {
    const word = rest[index]!;
    const { text, known } = word;
    if (canAdd(word)) isUnclear = true;
    if (!text.startsWith('-')) {
      // One word of its own is the address.
      if (address) isUnclear = true;
      else address = word;
      continue;
    }
    // Short options can stand together, and with their value: -iXPOST.
    const [, letter, close] = /^-[a-zA-Z]*?([HqptXFf])([^]*)$/.exec(text) ?? [];
    const [name, long] = letter ? [`-${letter}`, close ? close.replace(/^=/, '') : undefined] : [text.split('=')[0]!, text.includes('=') ? text.slice(text.indexOf('=') + 1) : undefined];
    if (!API_VALUES.has(name)) {
      if (!known) isUnclear = true;
      continue;
    }
    const value: Word | undefined = long === undefined && known ? rest[++index] : { ...word, text: long ?? '' };
    if (!value) continue;
    if (canAdd(value)) isUnclear = true;
    if (name === '-X' || name === '--method') method = method && !isReading(method) ? method : value;
    else if (name === '--input') inputs.push(value);
    else if (/^(-F|-f|--field|--raw-field|--form)$/.test(name)) fields.push(value);
    else if (/^(-H|--header)$/.test(name) && /method-override/i.test(value.text)) return post;
  }
  if (method && !method.known) return cannotTell;
  if (method && !isReading(method)) return post;
  if (address && /(^|\/)graphql$/.test(address.text)) return worst([ofGraphql(fields, inputs, command, post, cannotTell), isUnclear ? cannotTell : null]);
  if (!method && (fields.length || inputs.length)) return post;
  return isUnclear ? cannotTell : null;
}

const isReading = ({ text }: Word) => /^(GET|HEAD)$/i.test(text);

/** One question can hold several, so a change anywhere in it counts. */
function ofGraphql(fields: Word[], inputs: Word[], { input }: Command, post: Sending, cannotTell: Sending): Sending | null {
  const given = input?.kind === 'text' ? input.text : null;
  const asked: Word[] = [];
  for (const word of fields) {
    if (!/^query=/.test(word.text)) {
      if (!word.known && !/^\w[\w[\]]*=/.test(word.text)) return cannotTell;
      continue;
    }
    const text = word.text.slice('query='.length);
    if (text === '@-' && given) asked.push(given);
    else asked.push({ ...word, text });
  }
  for (const word of inputs) {
    try {
      const { query } = JSON.parse(word.text === '-' && given?.known ? given.text : '') as { query?: unknown };
      asked.push({ text: String(query), known: true, splits: false, pattern: false });
    } catch {
      return given && MUTATES.test(given.text) ? post : cannotTell;
    }
  }
  if (asked.some(({ text }) => MUTATES.test(text.replace(/#[^\n]*/g, '')))) return post;
  return asked.length && asked.every(({ text }) => /^\s*(query\b|\{|fragment\b)/.test(text.replace(/#[^\n]*/g, ''))) ? null : cannotTell;
}

const MUTATES = /(^|[\s}"])mutation\b\s*(\w+\s*)?[({@]/;
