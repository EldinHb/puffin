import { readScript, type Command, type Script, type Word } from './shell.ts';

// Finds commands that send something to another computer: push, merge or post to a remote.
//
// This helps, and is not a boundary. It reads a command, not what a script inside it does. With the
// sandbox on, what it misses still has no way out except an address that the user allows. Without
// the sandbox, what it misses is sent. When it cannot be sure about a program that can send, it counts.

export interface Sending {
  /**
   * "push" and "post" are certain. "maybe" can be one of them. "unclear" can reach another computer or
   * cannot be read, and nothing says that it pushes or posts.
   */
  kind: 'push' | 'post' | 'maybe' | 'unclear';
  reason: string;
}

/** Git commands that send nothing. Anything else counts, since it may be an alias of push. */
const LOCAL_GIT = new Set(
  `add am apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout cherry cherry-pick clean clone
  commit config count-objects describe diff diff-tree diff-files diff-index difftool fetch format-patch for-each-ref fsck gc
  grep hash-object help init log ls-files ls-remote ls-tree maintenance merge merge-base merge-tree mergetool mv name-rev
  notes pull range-diff read-tree rebase reflog remote replace rerere reset restore rev-list rev-parse revert rm shortlog
  show show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var
  verify-commit version whatchanged worktree write-tree`.split(/\s+/),
);
const PUSHING_GIT = new Set(['push', 'send-pack', 'http-push']);
export const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path', '--super-prefix', '--attr-source']);

/** Parts of GitHub's command line that only read, or only change this computer. */
const READING_GH = /^(pr|issue|repo|run|release|workflow|gist|label|cache|ruleset) (view|list|diff|status|checks|watch|download|clone|checkout)$/;
/** The same for GitLab's. */
const READING_GLAB = /^(mr|issue|ci|pipeline|pipe|job|repo|project|release|label|milestone|schedule|variable|snippet|incident|iteration) (view|list|ls|show|get|diff|status|trace|lint|checkout|clone|download|artifact|issues|search|contributors|approvers|for)$/;
const READING_GH_GROUPS = new Set(['search', 'status', 'help', 'version', '--version', '--help']);

/** Programs whose purpose is to send. */
const SENDERS = new Set(['hub', 'tea', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'netcat', 'socat', 'telnet', 'twine', 'sendmail', 'mail']);
/** Programs that publish with one of their commands. */
const PUBLISHERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'gem', 'poetry', 'uv', 'docker', 'podman', 'helm', 'dotnet', 'az', 'aws', 'gcloud', 'vsce', 'mvn', 'gradle']);
const PUBLISHING = new Set(['publish', 'push', 'upload', 'create', 'update', 'merge', 'delete', 'deploy']);
const WEB = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const SENDING_WEB =
  /^(--request|--data.*|--form.*|--json|--upload-file|--url-query|--variable|--post-.*|--method.*|--body-.*|--config|--execute|--quote)(=|$)|^-[a-zA-Z#]*[XdFTKQ]|^-e|^(post|put|patch|delete)$/i;
const SENDING_CURL_SHORT = /^-[a-zA-Z#]*[XdFTKQ]/;

export const SHELLS = /^(ba|z|da|k|fi|a|mk)?sh$/;
/** Programs that take a piece of code as a word. That is not read, only searched. */
const INTERPRETERS = /^(python[\d.]*|node|deno|bun|perl|ruby|php|osascript|awk|gawk|tclsh|lua|swift|expect)$/;
/** Programs that start the program in one of their words. */
export const RUNNERS = new Set([
  'sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'xargs', 'find', 'timeout', 'gtimeout', 'stdbuf', 'parallel', 'watch',
  'script', 'caffeinate', 'arch', 'setsid', 'builtin', 'coproc', 'npx', 'bunx', 'sandbox-exec', 'open', 'trap',
]);
export const RESERVED = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'function']);
const NAMES_SENDER = /\b(git|gh|glab|hub|curl|wget|ssh|scp|rsync|sftp|npm|pnpm|yarn|docker|twine|cargo|sendmail)\b/i;

const maybe = (reason: string): Sending => ({ kind: 'maybe', reason });
const unclear = (reason: string): Sending => ({ kind: 'unclear', reason });
const UNKNOWN_SCRIPT = unclear('It runs a script that is only known when it runs.');
const UNKNOWN_PROGRAM = unclear('The program it runs is only known when it runs.');
/** The purpose of such a program is to reach another computer. */
const REACHES = unclear('It can send something to another computer.');
const CAN_SEND = maybe('It can send data to another computer.');

/** For the record of what was done: why this command counts as sending, or null. Without a server on this computer, and without what nobody can read. */
export function sentBy(command: string): string | null {
  const sending = sendsSomething(command);
  return sending && (sending.kind !== 'unclear' || sending.reason === REACHES.reason) ? sending.reason : null;
}

/** What this command sends, or null when it sends nothing that we can see. */
export function sendsSomething(source: string, depth = 0): Sending | null {
  if (depth > 5) return UNKNOWN_SCRIPT;
  let script: Script;
  try {
    script = readScript(source);
  } catch {
    return UNKNOWN_SCRIPT; // Brackets in brackets in brackets, more than anyone writes.
  }
  const { commands, complete } = script;
  const found = commands.map((command) => ofCommand(command, depth)).filter((one) => one !== null);
  if (!complete && NAMES_SENDER.test(source.replace(/[\\'"\n]/g, ''))) found.push(maybe('Puffin cannot read this command with certainty.'));
  const first = found.find(({ kind }) => kind === 'push' || kind === 'post') ?? found.find(({ kind }) => kind === 'maybe') ?? found[0] ?? null;
  // Many builds start a program by a variable. That only counts when a sending one is named somewhere.
  return depth === 0 && first === UNKNOWN_PROGRAM && !/push/i.test(source) && !NAMES_SENDER.test(source.replace(/\\\n|[\\'"]/g, '')) ? null : first;
}

function ofCommand(command: Command, depth: number): Sending | null {
  if (command.files.some(({ text }) => /^\/dev\/(tcp|udp)\//.test(text))) return unclear(CAN_SEND.reason);
  let { words } = command;
  while (words[0] && (RESERVED.has(words[0].text) || /^\w+\+?=/.test(words[0].text))) words = words.slice(1);
  return ofWords(words, command, depth);
}

function ofWords(words: Word[], command: Command, depth: number): Sending | null {
  const [first, ...rest] = words;
  if (!first) return null;
  if (!first.known) return UNKNOWN_PROGRAM;
  const program = first.text.split('/').at(-1)!.toLowerCase();
  const inside = (script: string) => sendsSomething(script, depth + 1);

  if (SHELLS.test(program)) return ofShell(rest, command, inside);
  if (program === 'eval') return rest.every(({ known }) => known) ? inside(rest.map(({ text }) => text).join(' ')) : unclear('It builds a command that is only known when it runs.');
  if (RUNNERS.has(program)) return ofRunner(program, rest, command, depth);
  if (INTERPRETERS.test(program)) {
    const code = [...rest, ...(command.input?.kind === 'text' ? [command.input.text] : [])];
    return code.some(({ text }) => NAMES_SENDER.test(text) || /urlopen|requests\.|fetch\(|https?\b.*(post|put)/i.test(text))
      ? unclear('It runs code that can send something.')
      : null;
  }
  if (program === 'git') return ofGit(rest, inside);
  if (program.startsWith('git-')) return ofGit([{ ...first, text: program.slice(4) }, ...rest], inside);
  if (program === 'gh' || program === 'glab') return ofGh(program, rest);
  if (WEB.has(program)) {
    const isUnclear = rest.some(({ text, known, splits }) => splits || (!known && (text === '' || text.startsWith('-'))));
    const sends = rest.some(({ text }) => (program === 'curl' ? SENDING_CURL_SHORT.test(text) || (text.startsWith('--') && SENDING_WEB.test(text)) : SENDING_WEB.test(text)));
    if (!isUnclear && !sends) return null;
    const places = rest.filter(({ text }) => /^(https?:\/\/|localhost\b|\w[\w.-]*\.\w+[/:])/i.test(text));
    const isHere = !isUnclear && places.length > 0 && places.every(({ text, known }) => known && /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(text));
    return isHere ? unclear(CAN_SEND.reason) : CAN_SEND; // Such as a server under test.
  }
  if (SENDERS.has(program)) return ['hub', 'tea'].includes(program) ? { kind: 'post', reason: 'It can post something.' } : REACHES;
  if (PUBLISHERS.has(program)) {
    const names = rest.filter(({ text, known }) => !known || !text.startsWith('-')).slice(0, 4);
    if (names.some(({ text }) => PUBLISHING.has(text)) || (names[0] && !names[0].known)) return maybe('It can publish something.');
  }
  return null;
}

function ofShell(rest: Word[], { input }: Command, inside: (script: string) => Sending | null): Sending | null {
  const isCode = rest.findIndex(({ text }) => /^-[a-z]*c[a-z]*$/i.test(text));
  if (isCode >= 0) {
    const script = rest.slice(isCode + 1).find(({ text, known }) => !known || !/^[-+]/.test(text));
    if (!script) return null;
    return script.known ? inside(script.text) : UNKNOWN_SCRIPT;
  }
  if (rest.some(({ known, splits }) => !known && splits)) return UNKNOWN_SCRIPT;
  const isFile = rest.some(({ text, known }) => !known || !/^[-+]/.test(text));
  if (isFile && !rest.some(({ text }) => text === '-s')) return null; // What is in a file is for the sandbox.
  if (!input) return null;
  if (input.kind !== 'text' || !input.text.known) return UNKNOWN_SCRIPT;
  return inside(input.text.text);
}

/** The options of all these programs are not worth knowing: any word that names a program that sends counts. */
function ofRunner(program: string, rest: Word[], command: Command, depth: number): Sending | null {
  const added: Word[] = program === 'xargs' || program === 'parallel' ? [{ text: '', known: false, splits: true, pattern: false }] : [];
  for (const [index, { text, known, splits }] of rest.entries()) {
    if (program === 'env' && (text.startsWith('-S') || text.startsWith('--split-string'))) return UNKNOWN_SCRIPT;
    if (!known) {
      // The value of an option or a variable is harmless; a word that can be the program is not.
      const before = rest.slice(0, index).every((word) => /^(-|\w+=)/.test(word.text));
      if (before && !/^\w+=/.test(text) && (splits || program !== 'find')) return UNKNOWN_PROGRAM;
      continue;
    }
    if (/\s/.test(text)) {
      const found = program === 'env' ? null : sendsSomething(text, depth + 1); // As in: watch "git push"
      if (found) return found;
      continue;
    }
    const name = text.split('/').at(-1)!.toLowerCase();
    const starts =
      SHELLS.test(name) || INTERPRETERS.test(name) || RUNNERS.has(name) || SENDERS.has(name) || PUBLISHERS.has(name) || WEB.has(name) || name === 'gh' || name === 'eval' || /^git(-|$)/.test(name);
    const found = starts ? ofWords([...rest.slice(index), ...added], command, depth) : null;
    if (found) return found;
  }
  return null;
}

function ofGit(rest: Word[], inside: (script: string) => Sending | null): Sending | null {
  let index = 0;
  for (; index < rest.length; index++) {
    const { text, known, splits } = rest[index]!;
    if (!known) return maybe('It gives git a command that is only known when it runs.');
    if (!text.startsWith('-')) break;
    if (text === '--version' || text === '--help') return null;
    if (splits || !GIT_OPTIONS_WITH_VALUE.has(text)) continue;
    const value = rest[++index];
    if (value?.splits || (text !== '-C' && value && !value.known)) return maybe('It gives git a command that is only known when it runs.');
    if (value && /^alias\./i.test(value.text)) return maybe('It uses a git alias, which can push.');
  }
  const command = rest[index]?.text.toLowerCase();
  const after = rest.slice(index + 1);
  if (command === undefined) return null;
  if (PUSHING_GIT.has(command)) return { kind: 'push', reason: 'It pushes to a remote.' };
  if ((command === 'subtree' || command === 'lfs') && after[0]?.text === 'push') return { kind: 'push', reason: 'It pushes to a remote.' };
  if (!LOCAL_GIT.has(command)) return maybe(`“git ${command}” can send something to a remote.`);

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

function ofGh(program: 'gh' | 'glab', rest: Word[]): Sending | null {
  const post: Sending = { kind: 'post', reason: `It can change something on ${program === 'gh' ? 'GitHub' : 'GitLab'}.` };
  const texts = rest.map(({ text }) => text);
  if (!rest.length || READING_GH_GROUPS.has(texts[0]!)) return null;
  if (rest.some(({ splits }) => splits)) return maybe(post.reason);
  let index = 0;
  while (texts[index]?.startsWith('-')) index += texts[index]!.includes('=') ? 1 : 2; // Such as -R owner/name.
  const [group, action] = texts.slice(index);
  if (!rest[index]?.known || (rest[index + 1] && !rest[index + 1]!.known)) return maybe(post.reason);
  if (group === 'api') {
    const sends = texts.some((word) => /^(-X|--method|-F|-f|--field|--raw-field|--input|--form)/.test(word)) || action === 'graphql';
    return sends ? post : rest.every(({ known }) => known) ? null : maybe(post.reason);
  }
  if (group === 'auth' && action === 'status') return null;
  return (program === 'gh' ? READING_GH : READING_GLAB).test(`${group} ${action}`) ? null : post;
}
