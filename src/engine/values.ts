import { readScript, RESERVED, RUNNERS, type Command, type Part, type Script, type Word } from './shell.ts';

// Fills in what a command says about its own variables: what is set in it, the words of a loop, what a
// function is called with, and what `echo` prints. It runs nothing. Where a variable can have several
// values, the command is given once for each of them. What comes from elsewhere stays unknown.

/** What a variable can be: one word, or the words of a list. */
type Values = Word[][];

export interface Scope {
  variables: Map<string, Values>;
  functions: Map<string, Command[][]>;
  /** Used before they were set here, so that they can also have a value from outside. */
  early: Set<string>;
}

/** More values than this, and it counts as unknown. */
const MOST_VALUES = 500;
/** More ways to fill in one command than this, and its words vary one by one. */
const MOST_WAYS = 64;
const MOST_COMMANDS = 5_000;
const DEEPEST = 6;

const UNKNOWN: Word = { text: '', known: false, splits: false, pattern: false };
const sure = (text: string): Word => ({ text, known: true, splits: false, pattern: false });
const SETS = /^([a-zA-Z_]\w*)(\[[^\]]*\])?(\+?)=/;
const DECLARES = new Set(['export', 'local', 'declare', 'typeset', 'readonly']);
/** These give variables a value that is only known when they run. */
const READS = new Set(['read', 'mapfile', 'readarray', 'getopts', 'printf', 'let', 'vared']);

/** The commands of a script as they run, each function where it is called. `args` is what `$1` and further are. */
export function filled(source: string, scope: Scope = { variables: new Map(), functions: new Map(), early: new Set() }, args: Word[] | null = null): Script & { scope: Scope } {
  const script = readScript(source);
  return { ...new Filler(script, scope).fill(args), scope };
}

class Filler {
  private readonly bodies = new Set<number>();
  private readonly called = new Set<string>();
  private out: Command[] = [];
  private complete: boolean;

  constructor(
    private readonly script: Script,
    private readonly scope: Scope,
  ) {
    this.complete = script.complete;
  }

  fill(args: Word[] | null): Script {
    const { commands } = this.script;
    const own = this.findFunctions(commands);
    // Twice, because a loop can use what is only set further on in it.
    for (let round = 0; round < 2; round++) {
      this.out = [];
      for (const [index, command] of commands.entries()) if (!this.bodies.has(index)) this.run(command, args, 0);
      // Something that cannot be read here can call it, with anything.
      for (const [name, body] of own) if (!this.called.has(name)) for (const command of body) this.run(command, null, 1);
    }
    return { commands: this.out, complete: this.complete };
  }

  private findFunctions(commands: Command[]): [string, Command[]][] {
    const own: [string, Command[]][] = [];
    for (const [index, { defines }] of commands.entries()) {
      if (defines === undefined) continue;
      this.bodies.add(index);
      let depth = 0;
      let end = index + 1;
      do {
        const words = commands[end]?.words ?? [];
        for (const { text } of words) {
          if (!RESERVED.has(text)) break;
          if (text === '{') depth++;
        }
        if (words[0]?.text === '}') depth--;
        end++;
      } while (depth > 0 && end < commands.length);
      if (depth > 0) this.complete = false;
      const body = commands.slice(index + 1, end);
      for (let at = index + 1; at < end; at++) this.bodies.add(at);
      own.push([defines, body]);
      this.scope.functions.set(defines, [...(this.scope.functions.get(defines) ?? []), body]);
    }
    return own;
  }

  private run(command: Command, args: Word[] | null, depth: number) {
    if (this.out.length > MOST_COMMANDS) {
      this.complete = false;
      return;
    }
    const { words } = command;
    let start = 0;
    while (words[start] && (RESERVED.has(words[start]!.text) || setsIn(words[start]!))) start++;
    const isDeclaring = DECLARES.has(words[start]?.text ?? '');
    const sets = words.filter((word, index) => setsIn(word) && (index < start || isDeclaring));
    const values = words.map((word) => (sets.includes(word) ? this.valuesOfSetting(word, args) : this.valuesOf(word, args)));
    for (const word of sets) this.set(word, args);
    this.setByCommand(words.slice(start), values.slice(start), args);

    const all = (some: Word[]) => some.flatMap((word) => this.valuesOf(word, args).flat());
    const more = { files: all(command.files), writes: all(command.writes), input: this.inputOf(command, args) };
    for (const way of this.waysOf(words, values)) {
      this.out.push({ ...command, ...more, words: way });
      this.call(way, depth);
    }
  }

  /** Goes on in the function that this starts. */
  private call(words: Word[], depth: number) {
    let start = 0;
    while (words[start] && (RESERVED.has(words[start]!.text) || SETS.test(words[start]!.text))) start++;
    const program = words[start]?.text ?? '';
    const isRunner = RUNNERS.has(program);
    for (let at = start; at < (isRunner ? words.length : start + 1); at++) {
      const name = words[at];
      const bodies = name?.known ? this.scope.functions.get(name.text) : undefined;
      if (!bodies) continue;
      this.called.add(name!.text);
      if (depth >= DEEPEST) {
        this.complete = false;
        return;
      }
      const given = [...words.slice(at + 1), ...(program === 'xargs' || program === 'parallel' ? [{ ...UNKNOWN, splits: true }] : [])];
      const isShifted = bodies.some((body) => body.some((command) => command.words.some(({ text }) => text === 'shift')));
      for (const body of bodies) {
        for (let from = 0; from <= (isShifted ? given.length : 0); from++) for (const command of body) this.run(command, given.slice(from), depth + 1);
      }
    }
  }

  /** The command with each combination of the values of its words. */
  private waysOf(words: Word[], values: Values[]): Word[][] {
    if (values.reduce((count, one) => count * one.length, 1) <= MOST_WAYS) return values.reduce<Word[][]>((ways, one) => ways.flatMap((way) => one.map((value) => [...way, ...value])), [[]]);
    const without = (index: number) => (values[index]!.length > 1 ? [bare(words[index]!)] : values[index]![0]!);
    const some = words.map((_, index) => without(index));
    return [some.flat(), ...values.flatMap((one, index) => (one.length > 1 ? one.map((value) => some.map((word, at) => (at === index ? value : word)).flat()) : []))];
  }

  private inputOf({ input }: Command, args: Word[] | null): Command['input'] {
    if (input?.kind === 'pipe') {
      const printed = this.printed([input.from], args);
      return printed.length === 1 && printed[0]!.known ? { kind: 'text', text: printed[0]! } : input;
    }
    if (input?.kind !== 'text' || input.text.known) return input;
    const values = this.valuesOf({ ...input.text, parts: input.text.parts?.map((part) => ('splits' in part ? { ...part, splits: false } : part)) }, args);
    // A script for each value, one after the other.
    return values.every((value) => value.length === 1 && value[0]!.known) ? { kind: 'text', text: sure(values.map(([word]) => word!.text).join('\n')) } : input;
  }

  /** What these commands print, or one unknown word. */
  private printed(commands: Command[], args: Word[] | null): Word[] {
    const [command, ...others] = commands.filter(({ words }) => words.length > 0);
    if (!command || others.length || command.writes.length) return [UNKNOWN];
    const [program, ...rest] = command.words.slice(command.words.findIndex(({ text }) => !RESERVED.has(text)));
    if (program?.text === 'cat' && !rest.length && command.input?.kind === 'text') {
      const input = this.inputOf(command, args);
      return input?.kind === 'text' && input.text.known ? [sure(input.text.text.trimEnd())] : [UNKNOWN];
    }
    if (program?.text !== 'echo' && program?.text !== 'printf') return [UNKNOWN];
    const ways = this.waysOf(rest, rest.map((word) => this.valuesOf(word, args)));
    return unique(ways.map((words) => [textOf(program.text, words)])).map(([word]) => word!);
  }

  /** The words that this one can become. */
  private valuesOf(word: Word, args: Word[] | null): Values {
    if (word.list) return [[word]];
    if (word.known || !word.parts || word.parts.every((part) => 'text' in part || !('name' in part || 'output' in part))) return [[bare(word)]];
    let found: Values = [[]];
    for (const part of word.parts) {
      const values = this.valuesOfPart(part, args);
      if (found.length * values.length > MOST_VALUES) return [[bare(word)]];
      found = unique(found.flatMap((words) => values.map((value) => joined(words, value, part))));
    }
    // Nothing without quotes is no word at all.
    const isQuoted = word.parts.some((part) => 'splits' in part && !part.splits);
    return isQuoted ? found : unique(found.map((words) => words.filter(({ text, known }) => text !== '' || !known)));
  }

  private valuesOfPart(part: Part, args: Word[] | null): Values {
    if ('text' in part) return [[part.wild ? { text: part.text, known: false, splits: true, pattern: true } : sure(part.text)]];
    if ('name' in part) return this.valuesOfVariable(part.name, part.change, args);
    if ('output' in part) return this.printed(part.output, args).map((word) => [word]);
    return [[UNKNOWN]];
  }

  private valuesOfVariable(name: string, change: string, args: Word[] | null): Values {
    if (/^[\d@*]$/.test(name)) {
      if (args === null || name === '0') return [[UNKNOWN]];
      if (/\d/.test(name)) return changed([[args[Number(name) - 1] ?? sure('')]], change);
      return change ? [[UNKNOWN]] : [args];
    }
    const values = this.scope.variables.get(name);
    if (!values) this.scope.early.add(name);
    const found = values ?? [[UNKNOWN]];
    const [, index, rest = ''] = /^\[([^\]]*)\]([^]*)$/.exec(change) ?? [];
    if (index === undefined) {
      // Of a list without a number, one shell takes the first word and another takes them all.
      return changed(unique(found.flatMap((words) => (words.length > 1 ? [words, words.slice(0, 1)] : [words]))), change);
    }
    return changed(index === '@' || index === '*' ? found : found.flatMap((words) => words.map((word) => [word])), rest);
  }

  private valuesOfSetting(word: Word, args: Word[] | null): Values {
    // The value of a variable is never split.
    return this.valuesOf({ ...word, parts: word.parts?.map((part) => ('splits' in part ? { ...part, splits: false } : part)) }, args).map((words) => (words.length === 1 ? words : [{ ...UNKNOWN, text: words[0]?.text ?? '' }]));
  }

  private set(word: Word, args: Word[] | null) {
    const [start, name, , adds] = SETS.exec(word.text)!;
    let values: Values;
    if (word.list) {
      const items = word.list.map((item) => this.valuesOf(item, args).map((words) => words.map((one) => ({ ...one, text: one.text.replace(/^\[[^\]]*\]=/, '') }))));
      values = items.reduce((count, one) => count * one.length, 1) <= MOST_WAYS ? this.waysOf(word.list, items) : [[UNKNOWN]];
    } else values = this.valuesOfSetting(word, args).map(([one]) => [{ ...one!, text: one!.text.slice(start.length) }]);
    if (adds) {
      const before = this.scope.variables.get(name!) ?? [[UNKNOWN]];
      const isList = word.list !== undefined;
      const after = before.length * values.length > MOST_VALUES ? [[UNKNOWN]] : before.flatMap((old) => values.map((value) => (isList ? [...old, ...value] : [...old.slice(0, -1), ...glued(old.at(-1) ?? sure(''), value[0]!)])));
      values = after;
    }
    this.add(name!, values);
  }

  private setByCommand([first, ...rest]: Word[], [, ...values]: Values[], args: Word[] | null) {
    const program = first?.text;
    if (program === 'for' || program === 'select') {
      const name = rest[0]?.text;
      if (!name || !/^[a-zA-Z_]\w*$/.test(name)) return;
      const items = rest[1]?.text === 'in' ? values.slice(2).flatMap((one) => one.flat()) : (args ?? [UNKNOWN]);
      const isSplit = !this.scope.variables.has('IFS'); // Else it can be split in another way than before.
      this.add(name, items.map((item) => [item.splits && !item.pattern ? { ...item, splits: false, ...(isSplit && { isSplit }) } : item]));
    } else if (program !== undefined && READS.has(program)) {
      if (program === 'printf' && rest[0]?.text !== '-v') return;
      for (const { text } of rest) if (/^[a-zA-Z_]\w*$/.test(text)) this.add(text, [[UNKNOWN]]);
    } else if (program === 'alias') {
      for (const words of values.flat()) {
        const [, name, body] = /^([\w.-]+)=([^]*)$/.exec(words[0]?.text ?? '') ?? [];
        if (name && words[0]!.known && !this.scope.functions.has(name)) this.scope.functions.set(name, [readScript(`${body} "$@"`).commands]);
      }
    }
  }

  private add(name: string, values: Values) {
    const { variables, early } = this.scope;
    const all = unique([...(variables.get(name) ?? (early.has(name) ? [[UNKNOWN]] : [])), ...values]);
    variables.set(name, all.length > MOST_VALUES ? [[UNKNOWN]] : all);
  }
}

const setsIn = (word: Word) => (word.list ? true : SETS.test(word.parts && word.parts.length > 0 ? ('text' in word.parts[0]! ? word.parts[0].text : '') : word.text));

const bare = ({ text, known, splits, pattern, list }: Word): Word => ({ text, known, splits, pattern, ...(list && { list }) });

const unique = (values: Values): Values => (values.length < 2 ? values : [...new Map(values.map((words) => [JSON.stringify(words), words])).values()]);

const glued = (one: Word, next: Word): Word[] => [{ text: one.text + next.text, known: one.known && next.known, splits: one.splits || next.splits, pattern: (one.pattern || one.known) && (next.pattern || next.known) && !(one.known && next.known) }];

/** These words, with a value behind the last one. Without quotes, spaces in it make more words. */
function joined(words: Word[], value: Word[], part: Part): Word[] {
  const isText = 'text' in part;
  const splits = !isText && 'splits' in part && part.splits;
  const pieces = splits
    ? value.flatMap((word): Word[] => {
        if (!word.known) return [{ ...word, splits: !word.isSplit }];
        return word.text.split(/\s+/).map((text) => (/[*?[]/.test(text) ? { text, known: false, splits: true, pattern: true } : sure(text)));
      })
    : value;
  const [first, ...more] = pieces;
  if (!first) return words;
  const last = words.at(-1);
  return [...words.slice(0, -1), ...(last ? glued(last, first) : [first]), ...more];
}

/** What is printed with these words. */
function textOf(program: string, given: Word[]): Word {
  let words = given;
  if (program === 'echo') while (words[0]?.known && /^-[neE]+$/.test(words[0].text)) words = words.slice(1);
  if (!words.every(({ known }) => known)) return UNKNOWN;
  const texts = words.map(({ text }) => text);
  const lines = (text: string) => text.replaceAll('\\n', '\n').replaceAll('\\t', '\t').trimEnd();
  if (program === 'echo') return sure(lines(texts.join(' ')));
  const [format = '', ...rest] = texts;
  const holes = format.split('%s');
  if (holes.some((part) => part.includes('%') || /\\[^nt]/.test(part)) || format.startsWith('-')) return UNKNOWN;
  if (holes.length === 1) return sure(lines(format));
  let text = '';
  for (let at = 0; at < Math.max(rest.length, 1); at += holes.length - 1) text += holes.map((part, index) => lines(`${part}.`).slice(0, -1) + (index < holes.length - 1 ? (rest[at + index] ?? '') : '')).join('');
  return sure(text.trimEnd());
}

/** With what `${name…}` does to it, for the simple ones. */
function changed(values: Values, change: string): Values {
  if (!change) return values;
  const [, , instead] = /^(:?[-=])([^$`"'\\]*)$/.exec(change) ?? [];
  if (instead !== undefined) return unique([...values, [sure(instead)]]);
  const [, , other] = /^(:?\+)([^$`"'\\]*)$/.exec(change) ?? [];
  if (other !== undefined) return [[sure('')], [sure(other)]];
  const apply = changeOf(change);
  return unique(values.map((words) => words.map((word) => (word.known && apply ? sure(apply(word.text)) : UNKNOWN))));
}

function changeOf(change: string): ((text: string) => string) | null {
  const cased = { '^^': (text: string) => text.toUpperCase(), ',,': (text: string) => text.toLowerCase(), '^': (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1), ',': (text: string) => text.slice(0, 1).toLowerCase() + text.slice(1) }[change];
  if (cased) return cased;
  const [, from, , length] = /^:(\d+)(:(\d+))?$/.exec(change) ?? [];
  if (from !== undefined) return (text) => text.slice(Number(from), length === undefined ? undefined : Number(from) + Number(length));
  const [, sign, cut] = /^(##?|%%?)([^]+)$/.exec(change) ?? [];
  if (sign) {
    const pattern = patternOf(cut!);
    if (pattern === null) return null;
    const matches = new RegExp(`^(?:${pattern})$`, 's');
    return (text) => {
      const ends = [...Array(text.length + 1).keys()];
      if (sign.length === 2) ends.reverse(); // The longest first.
      const end = ends.find((count) => matches.test(sign[0] === '#' ? text.slice(0, count) : text.slice(text.length - count)));
      return end === undefined ? text : sign[0] === '#' ? text.slice(end) : text.slice(0, text.length - end);
    };
  }
  const [, all, old, next] = /^\/(\/?)([^/#%][^/]*)(?:\/([^$`"'\\&]*))?$/.exec(change) ?? [];
  const pattern = old === undefined ? null : patternOf(old);
  return pattern === null ? null : (text) => text.replace(new RegExp(pattern, all ? 'gs' : 's'), () => next ?? '');
}

/** A pattern of a shell with only the simple signs. */
function patternOf(given: string): string | null {
  const text = given.replace(/^"([^"]*)"$|^'([^']*)'$/, (_, one: string | undefined, two: string | undefined) => (one ?? two ?? '').replace(/[*?]/g, '\\$&'));
  if (/[$`"'[\]()|]|\\[^*?]/.test(text)) return null;
  return text.replace(/\\[*?]|[.+^{}]|[*?]/g, (sign) => (sign === '*' ? '.*' : sign === '?' ? '.' : sign.length === 2 ? sign : `\\${sign}`));
}
