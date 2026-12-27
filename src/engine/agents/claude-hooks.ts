import { accessSync, constants, globSync, lstatSync, readlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { RESERVED, RUNNERS, SHELLS } from '../guard.ts';
import { isInside, realPath } from '../paths.ts';
import { readScript, type Command, type Word } from '../shell.ts';
import { shell } from '../../platform/index.ts';

// Hooks in Claude settings run outside the sandbox. This finds the files in the project that they
// start, so that an agent cannot change those without a question. It reads the command of a hook and
// runs nothing. Not found: what such a file loads itself, and code behind `npm run` or `make`.

const INTERPRETERS = /^(node|nodejs|bun|deno|tsx|ts-node|python[\d.]*|pypy[\d.]*|ruby|perl|php|lua|osascript|swift|pwsh|Rscript|groovy)$/;
/** These only read or change what they name. */
const NO_CODE = new Set([
  'test', '[', '[[', 'echo', 'printf', 'cat', 'head', 'tail', 'grep', 'egrep', 'rg', 'sed', 'jq', 'wc', 'sort', 'diff', 'ls', 'stat', 'mkdir', 'touch', 'rm', 'cp', 'mv', 'ln',
  'chmod', 'tee', 'git', 'case', 'eslint', 'prettier', 'biome', 'tsc', 'ruff', 'black', 'isort', 'mypy', 'flake8', 'shellcheck', 'shfmt', 'rubocop', 'gofmt', 'rustfmt',
]);
const SCRIPT = /\.(sh|bash|zsh|fish|[cm]?[jt]s|[jt]sx|py|rb|pl|php|lua|ps1|swift|applescript|scpt)$/i;
/** Installed packages. Closing them would break installing, and there are far too many to watch. */
const INSTALLED = new Set(['node_modules', '.venv', 'venv']);

/** As in Claude settings: for each event, entries with hooks in them. */
type Hooks = Record<string, unknown[]>;
interface Hook {
  type?: unknown;
  command?: unknown;
  args?: unknown;
  shell?: unknown;
}

/** Which tool calls the hooks of a repository are for, when a chat has several. */
export interface Only {
  /** Those in one of these folders, or those outside all of them. What is no tool call is for every repository. */
  inside: boolean;
  folders: string[];
}

/**
 * Reads what `claude` tells a hook and stops when it is about another repository: by the file, or else
 * by where the command ran. The text is one line of JSON, in which a quote inside a value has a slash.
 */
function filtered({ inside, folders }: Only, script: string): string {
  const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const places = (key: string, ends: string[]) => folders.flatMap((folder) => ends.map((end) => `*${quoted(`"${key}":"${JSON.stringify(folder).slice(1, -1)}${end}`)}*`)).join('|');
  const [yes, no] = inside ? ['true', 'exit 0'] : ['exit 0', 'true'];
  const choose = (patterns: string) => `case $input in ${patterns}) ${yes} ;; *) ${no} ;; esac`;
  return `input=$(cat)
case $input in *'"tool_name":'*)
  case $input in
    *'"file_path":"'*|*'"notebook_path":"'*) ${choose(`${places('file_path', ['/'])}|${places('notebook_path', ['/'])}`)} ;;
    *) ${choose(places('cwd', ['"', '/']))} ;;
  esac ;;
esac
printf '%s' "$input" | {
${script}
}`;
}

/**
 * The same hooks, always run in the project. `claude` would run them in the folder where we keep the
 * copies of its settings, and name that as the project, so they would not find their scripts.
 */
export function hooksIn(folder: string, hooks: Hooks, only: Only | null = null): Hooks {
  const placed = (hook: Hook | null) => {
    if (hook?.type !== 'command' || typeof hook.command !== 'string') return hook;
    const { command, args } = hook;
    if (Array.isArray(args)) {
      const words = [command, ...args.map(String)].map((word) => word.replaceAll('${CLAUDE_PROJECT_DIR}', folder));
      const start = 'cd "$0" && export CLAUDE_PROJECT_DIR="$0" && exec "$@"';
      const [program, given] = shell.script(only ? filtered(only, start) : start, folder, ...words);
      return { ...hook, command: program, args: given };
    }
    if (hook.shell === 'powershell') {
      const quoted = `'${folder.replaceAll("'", "''")}'`;
      return { ...hook, command: `Set-Location -LiteralPath ${quoted} -ErrorAction Stop; $env:CLAUDE_PROJECT_DIR = ${quoted}\n${command}` };
    }
    const quoted = `'${folder.replaceAll("'", "'\\''")}'`;
    const placed = `cd ${quoted} && export CLAUDE_PROJECT_DIR=${quoted} || exit 1\n${command}`;
    return { ...hook, command: only ? filtered(only, placed) : placed };
  };
  const inEntry = (entry: unknown) => {
    const inner = (entry as { hooks?: unknown } | null)?.hooks;
    return Array.isArray(inner) ? { ...(entry as object), hooks: inner.map(placed) } : entry;
  };
  return Object.fromEntries(Object.entries(hooks).map(([event, entries]) => [event, entries.map(inEntry)]));
}

/**
 * Files that hooks start, the links on the way to them, and folders that have to be made for one that
 * is not there yet. `env` is what a hook gets.
 */
export function hookScripts(hooks: Hooks, folder: string, repository: string | null, env: Record<string, string> = {}): string[] {
  const finder = new Finder(folder, repository ?? folder, { ...env, CLAUDE_PROJECT_DIR: folder, PWD: folder });
  for (const { type, command, args } of Object.values(hooks).flat().flatMap((entry) => ((entry as { hooks?: unknown } | null)?.hooks ?? []) as (Hook | null)[]).map((hook) => hook ?? {})) {
    if (type !== 'command' || typeof command !== 'string') continue;
    if (Array.isArray(args)) finder.program([command, ...args.map(String)]);
    else finder.script(command);
  }
  return finder.found();
}

class Finder {
  private readonly places = new Set<string>();
  /** Where a relative path can start: the project, and where the hook itself goes. */
  private bases: string[];
  /** Values stand in the command as one sign, so that a space or quote in them changes nothing. */
  private readonly values: string[] = [];

  constructor(
    private readonly folder: string,
    private readonly repository: string,
    private readonly env: Record<string, string>,
  ) {
    this.bases = [folder];
  }

  found(): string[] {
    return [...this.places];
  }

  /** A command without a shell. */
  program(words: string[]) {
    this.bases = [this.folder];
    this.run(words.map((word) => sure(this.open(this.filled(word, this.env)))), null, false);
  }

  script(source: string, depth = 0) {
    if (depth > 4) return;
    if (depth === 0) this.bases = [this.folder];
    const env = { ...this.env };
    const plain = source
      .replace(/"?\$\(\s*git\s+rev-parse\s+--show-toplevel[^)]*\)"?|`\s*git\s+rev-parse\s+--show-toplevel[^`]*`/g, () => this.sign(this.repository))
      .replace(/"?\$\(\s*pwd[^)]*\)"?|`\s*pwd[^`]*`/g, () => this.sign(this.folder));
    let script = readScript(this.filled(plain, env));
    // A variable can be made from another one, so this takes a few rounds.
    for (let round = 0; round < 4; round++) {
      for (const { text, known } of script.commands.flatMap(({ words }) => words)) {
        const [, name, value] = /^([A-Za-z_]\w*)=([^]*)$/.exec(text) ?? [];
        if (name && known) env[name] = this.open(value!);
      }
      script = readScript(this.filled(plain, env));
    }
    const isFed = script.commands.some(({ input, words }) => input?.kind === 'pipe' && words[0] && isInterpreter(words[0].text));
    for (const command of script.commands) {
      const words = command.words.map((word) => ({ ...word, text: this.open(word.text) }));
      const start = words.findIndex(({ text }) => !RESERVED.has(text) && !/^[A-Za-z_]\w*=/.test(text));
      if (start >= 0) this.run(words.slice(start), command, isFed, depth);
    }
  }

  private sign(value: string): string {
    return `\uE000${this.values.push(value) - 1}\uE001`;
  }

  private open(text: string): string {
    return text.replace(/\uE000(\d+)\uE001/g, (_, index: string) => this.values[Number(index)]!);
  }

  private filled(source: string, env: Record<string, string>): string {
    return source.replace(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?[-=?]([^}]*))?\})/g, (whole, bare: string | undefined, name: string | undefined, other: string | undefined) => {
      const value = env[bare ?? name!];
      return value !== undefined ? this.sign(value) : (other ?? whole);
    });
  }

  private run(words: Word[], command: Command | null, isFed: boolean, depth = 0) {
    const [first, ...rest] = words as [Word, ...Word[]];
    const name = basename(first.text);
    const has = (...options: string[]) => rest.find(({ text }) => options.includes(text));
    if (name === 'cd' || name === 'pushd') {
      const to = rest.find(({ text }) => !text.startsWith('-'));
      if (to) this.bases.push(...this.bases.map((base) => resolve(base, to.known ? to.text : `./${to.text}`)));
      return;
    }
    if (first.text.includes('/')) this.add(first);
    if (first.text === '.' || first.text === 'source') return rest[0] && this.add(rest[0]);
    if (name === 'eval' || name === 'trap') return this.script(name === 'trap' ? (rest[0]?.text ?? '') : rest.map(({ text }) => text).join(' '), depth + 1);
    if (name === 'find') {
      const starts = rest[rest.findIndex(({ text }) => /^-(exec|ok)(dir)?$/.test(text)) + 1];
      if (has('-exec', '-execdir', '-ok', '-okdir') && starts && (starts.text === '{}' || isInterpreter(starts.text))) for (const word of rest) if (!word.text.startsWith('-') && this.isFolder(word)) this.add(word);
      return;
    }
    if (isInterpreter(name)) return this.interpreted(name, rest, command, depth);
    if (NO_CODE.has(name) && !isFed) return;
    const isRunner = RUNNERS.has(name) || name === 'run-parts';
    const inner = rest.findIndex(({ text }) => isInterpreter(text) || (isRunner && NO_CODE.has(basename(text))));
    for (const word of inner < 0 ? rest : rest.slice(0, inner)) {
      if (SCRIPT.test(word.text) || this.isProgram(word) || (isRunner && !word.text.startsWith('-') && word.text.includes('/')) || (name === 'run-parts' && this.isFolder(word))) this.add(word);
    }
    if (inner >= 0) this.run(rest.slice(inner), command, isFed, depth);
  }

  /** `node x.js`, with the files that its options load. What follows the script is only given to it. */
  private interpreted(name: string, words: Word[], command: Command | null, depth: number) {
    const isShell = SHELLS.test(name);
    if (command?.input?.kind === 'file') for (const file of command.files) this.add({ ...file, text: this.open(file.text) });
    let afterOption = false;
    for (const [index, word] of words.entries()) {
      const { text } = word;
      if (isShell && /^-\w*c$/.test(text)) return this.script(words[index + 1]?.text ?? '', depth + 1);
      if (/^-(e|p|pe|c|-eval|-print)$/.test(text)) return; // The code is in the hook itself.
      const module = text === '-m' && name.startsWith('py') ? words[index + 1]?.text.replaceAll('.', '/') : undefined;
      if (module) {
        for (const path of [`${module}.py`, `${module}/__main__.py`]) if (this.bases.some((base) => statSync(join(base, path), { throwIfNoEntry: false }))) this.add(sure(path));
        return;
      }
      if (text.startsWith('-')) {
        const value = /^--?[\w-]+=(.+)$/.exec(text)?.[1];
        if (value && looksLikeFile(value)) this.add({ ...word, text: value });
        afterOption = !value;
        continue;
      }
      if (!looksLikeFile(text) && !this.isThere(word)) continue; // Such as "run" in `deno run x.ts`.
      this.add(word);
      // These two find a file without its ending.
      if (/^(node|nodejs|bun)$/.test(name) && !extname(text)) for (const end of ['.js', '.cjs', '.mjs', '.ts']) this.add({ ...word, text: text + end });
      if (!afterOption) return;
      afterOption = false;
    }
  }

  private pathsOf({ text, known, pattern }: Word): string[] {
    if (!text) return [];
    if (/^~(?=\/|$)/.test(text)) return [homedir() + text.slice(1)];
    // Of a path that begins with something unknown, the rest is tried from the project.
    if (!known && !pattern) return [this.folder, this.repository].map((base) => join(base, text));
    return isAbsolute(text) ? [resolve(text)] : this.bases.map((base) => resolve(base, text));
  }

  private readonly isThere = (word: Word) => this.pathsOf(word).some((path) => statSync(path, { throwIfNoEntry: false }));
  private readonly isFolder = (word: Word) => this.pathsOf(word).some((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory());
  private readonly isProgram = (word: Word) =>
    this.pathsOf(word).some((path) => {
      try {
        accessSync(path, constants.X_OK);
        return isInside(this.folder, path) && statSync(path).isFile();
      } catch {
        return false;
      }
    });

  private add(word: Word) {
    for (const path of this.pathsOf(word)) {
      if (!word.pattern || !/[*?[]/.test(path)) this.close(path);
      else {
        // The folder too, because another file in it would be started as well.
        const fixed = path.slice(0, path.search(/[*?[]/));
        this.close(fixed.endsWith('/') ? fixed : dirname(fixed));
        for (const file of globSync(path)) this.close(file);
      }
    }
  }

  private close(path: string) {
    for (const place of placesOf(resolve(path))) {
      if (isInside(place, this.folder)) continue; // Never the whole project.
      const isOurs = isInside(this.folder, place);
      if (!isOurs && !WRITABLE.some((one) => isInside(one, place))) continue;
      if (isOurs && relative(this.folder, place).split(sep).some((part) => INSTALLED.has(part))) continue;
      this.places.add(place);
    }
  }
}

/** Outside the project, a sandboxed command can only write here. */
const WRITABLE = ['/tmp', realPath('/tmp')];

const sure = (text: string): Word => ({ text, known: true, splits: false, pattern: false });
const isInterpreter = (name: string) => SHELLS.test(basename(name)) || INTERPRETERS.test(basename(name));
const looksLikeFile = (text: string) => (text.includes('/') && !text.includes('://')) || SCRIPT.test(text);

/**
 * What has to stay as it is for a path to lead to the same file: that file, and each link on the way.
 * When it is not there, the first folder that is missing: otherwise a whole folder could be moved there.
 */
function placesOf(path: string, links = 0): string[] {
  const places: string[] = [];
  let at = parse(path).root;
  const parts = relative(at, path).split(sep).filter(Boolean);
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat) return [...places, at];
    if (!stat.isSymbolicLink()) continue;
    places.push(at);
    if (links > 40) return places;
    return [...places, ...placesOf(resolve(dirname(at), readlinkSync(at), ...parts.slice(index + 1)), links + 1)];
  }
  return [...places, at];
}
