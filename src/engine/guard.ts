// Finds commands that send something to another computer: push, merge or post to a remote.
//
// It reads the text of a command, not what a script inside it does, so it leans towards asking:
// it knows what is harmless and asks about the rest. The sandbox is the second line, because it
// asks before a program reaches a new network address. docs/development.md lists what gets past both.

/** Git commands that send nothing. Anything else is asked, since it may be an alias of push. */
const LOCAL_GIT = new Set(
  `add am apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout cherry cherry-pick clean clone
  commit config count-objects describe diff diff-tree diff-files diff-index difftool fetch format-patch for-each-ref fsck gc
  grep hash-object help init log ls-files ls-remote ls-tree maintenance merge merge-base merge-tree mergetool mv name-rev
  notes pull range-diff read-tree rebase reflog remote replace rerere reset restore rev-list rev-parse revert rm shortlog
  show show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var
  verify-commit version whatchanged worktree write-tree --version --help`.split(/\s+/),
);
const GIT_OPTIONS_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path']);

/** Parts of GitHub's command line that only read, or only change this computer. */
const READING_GH = /^(pr|issue|repo|run|release|workflow|gist|label|cache|ruleset) (view|list|diff|status|checks|watch|download|clone|checkout)$/;
const READING_GH_GROUPS = new Set(['search', 'status', 'help', 'version', '--version', '--help']);

/** Programs whose purpose is to send. */
const SENDERS = new Set(['glab', 'hub', 'tea', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'telnet', 'twine', 'sendmail', 'mail']);
/** Programs that publish with one of their commands. */
const PUBLISHERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'gem', 'poetry', 'uv', 'docker', 'podman', 'helm', 'dotnet', 'az', 'vsce']);
const PUBLISHING = new Set(['publish', 'push', 'upload', 'create', 'update', 'merge', 'delete']);
const SENDING_CURL = /^(--request|--data.*|--form.*|--json|--upload-file|--url-query|--post-.*|--method.*|--body-.*|--config)(=|$)/;

const SHELLS = /^(ba|z|da|k|fi)?sh$/;
/** Words that come before the actual program. */
const PREFIXES = /^(sudo|env|command|exec|nohup|time|xargs|then|do|else|if|while|until|!|\{|builtin|nice|\w+=.*)$/;

/** Why this command needs the user's yes, or null when it sends nothing that we can see. */
export function sendsSomething(command: string): string | null {
  // Quotes and backslashes only hide words from us, so they go.
  const plain = command.replace(/\\\r?\n/g, ' ').replace(/["'\\]/g, '');
  if (/\|\s*(\S*\/)?(sudo\s+)?(ba|z|da|k|fi)?sh(\s|$)/i.test(plain)) return 'It runs a script that is only known when it runs.';

  for (const part of plain.split(/\|\|?|&&?|[;\n()`]/)) {
    const first = part.split(/\s+/).find((word) => word && !PREFIXES.test(word) && !word.startsWith('-')) ?? '';
    if (/[$?]|\*./.test(first)) return 'The program it runs is only known when it runs.';
    if (first === 'eval') return 'It builds a command that is only known when it runs.';

    // What separates words in other languages goes too, for commands inside code: run(["git", "push"]).
    const words = part.split(/[\s,{}[\]<>]+/).filter(Boolean);
    for (const [index, word] of words.entries()) {
      const reason = reasonFor(word.split('/').at(-1)!.toLowerCase(), words.slice(index + 1), words.slice(0, index));
      if (reason) return reason;
    }
  }
  return null;
}

/**
 * True for a push and nothing else, so that a yes to it can also let it out of the sandbox, where
 * it could not work. Options that make git start another program do not count.
 */
export function isPlainPush(command: string): boolean {
  return /^git push( [\w@:./+=-]+)*$/.test(command.trim()) && !/ --(rec|e)/.test(command);
}

function reasonFor(program: string, rest: string[], before: string[]): string | null {
  if (SHELLS.test(program) && rest[0]?.startsWith('-') && rest[1]?.startsWith('$')) {
    return 'It runs a script that is only known when it runs.';
  }
  switch (program) {
    case 'git':
      if (!rest.length && before.includes('xargs')) return 'It gives git a command that is only known when it runs.';
      return gitReason(rest);
    case 'gh':
      return ghReason(rest);
    case 'curl':
    case 'wget':
      return rest.some((word) => SENDING_CURL.test(word) || /^-[a-zA-Z]*[XdFT]/.test(word)) ? 'It can send data to another computer.' : null;
    case 'http':
    case 'https':
    case 'xh':
      return rest.some((word) => /^(post|put|patch|delete)$/i.test(word)) ? 'It can send data to another computer.' : null;
  }
  if (program.startsWith('git-')) return gitReason([program.slice(4), ...rest]);
  if (SENDERS.has(program)) return 'It can send something to another computer.';
  if (PUBLISHERS.has(program) && rest.slice(0, 4).some((word) => PUBLISHING.has(word))) return 'It can publish something.';
  return null;
}

function gitReason(rest: string[]): string | null {
  let index = 0;
  while (rest[index]?.startsWith('-') && !LOCAL_GIT.has(rest[index]!)) {
    index += GIT_OPTIONS_WITH_VALUE.has(rest[index]!) ? 2 : 1;
  }
  const command = rest[index];
  if (rest.slice(0, index).some((word) => word.startsWith('alias.'))) return 'It uses a git alias, which can push.';
  if (command === undefined || LOCAL_GIT.has(command)) return null;
  if (command === 'push') return 'It pushes to a remote.';
  // "git" in the middle of a sentence, such as a commit message, is often followed by any word.
  return `“git ${command}” can send something to a remote.`;
}

function ghReason(rest: string[]): string | null {
  const words = rest.filter((word) => !word.startsWith('-'));
  if (!rest.length || READING_GH_GROUPS.has(rest[0]!)) return null;
  if (words[0] === 'api') {
    const sends = rest.some((word) => /^(-X|--method|-F|-f|--field|--raw-field|--input)/.test(word)) || words[1] === 'graphql';
    return sends ? 'It can change something on GitHub.' : null;
  }
  if (words[0] === 'auth' && words[1] === 'status') return null;
  return READING_GH.test(words.slice(0, 2).join(' ')) ? null : 'It can change something on GitHub.';
}
