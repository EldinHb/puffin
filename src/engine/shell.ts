// Reads a shell command the way a shell splits it: quotes, escapes, line ends, substitutions and
// here-documents. It runs nothing, so what a variable or another command gives stays unknown.

export interface Word {
  /** What is certain. An unknown part is left out. */
  text: string;
  /** False when a part is only known when it runs. */
  known: boolean;
  /** True when it can turn out to be several words. */
  splits: boolean;
  /** True when only wildcards make it unknown. They are in the text. */
  pattern: boolean;
}

export interface Command {
  words: Word[];
  /** What it reads instead of the keyboard: another command, a file, or a text that is in the command itself. */
  input: { kind: 'pipe' | 'file' } | { kind: 'text'; text: Word } | null;
  /** The files it writes to or reads from. */
  files: Word[];
  /** Those of them that it writes to, also when it only adds. */
  writes: Word[];
}

export interface Script {
  /** All commands in it, also those inside substitutions. */
  commands: Command[];
  /** False when a quote or bracket is not closed, so that a shell may read it differently. */
  complete: boolean;
}

interface HereDocument {
  end: string;
  literal: boolean;
  tabs: boolean;
  command: Command;
}

export function readScript(source: string): Script {
  return new Reader(source).read();
}

class Reader {
  private at = 0;
  private complete = true;
  private readonly commands: Command[] = [];
  private documents: HereDocument[] = [];

  constructor(private readonly source: string) {
    this.source = source.replace(/\r\n/g, '\n');
  }

  read(): Script {
    while (this.at < this.source.length) this.list(null);
    return { commands: this.commands, complete: this.complete };
  }

  /** Reads commands up to this closing character, or to the end. */
  private list(close: ')' | '`' | null) {
    let command = this.begin(null);
    const next = (input: Command['input']) => (command = this.begin(input));
    for (;;) {
      this.skipJoins();
      const character = this.source[this.at];
      if (character === undefined) {
        if (close) this.complete = false;
        return;
      }
      if (character === close) {
        this.at++;
        return;
      }
      if (character === '\n') {
        this.at++;
        this.readDocuments();
        next(null);
      } else if (character === ' ' || character === '\t') this.at++;
      else if (character === '#') this.at = this.endOfLine();
      else if (/^\d*(<\(|>\()/.test(this.rest(12))) command.words.push(this.word());
      else if (/^(\d+|&)?[<>]/.test(this.rest(12))) this.redirect(command);
      else if (';&()'.includes(character)) {
        this.at++;
        next(null);
      } else if (character === '|') {
        const isOr = this.source[this.at + 1] === '|';
        this.at += isOr || this.source[this.at + 1] === '&' ? 2 : 1;
        next(isOr ? null : { kind: 'pipe' });
      } else command.words.push(this.word());
    }
  }

  private begin(input: Command['input']): Command {
    const command: Command = { words: [], input, files: [], writes: [] };
    this.commands.push(command);
    return command;
  }

  private redirect(command: Command) {
    const [operator] = /^(\d+|&)?(<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)/.exec(this.rest(12))!;
    this.at += operator.length;
    this.skipJoins();
    while (' \t'.includes(this.source[this.at] ?? '\n')) {
      this.at++;
      this.skipJoins();
    }
    const kind = operator.replace(/^(\d+|&)/, '');
    if (kind === '<<' || kind === '<<-') {
      const start = this.at;
      const end = this.word();
      this.documents.push({ end: end.text, literal: /["'\\]/.test(this.source.slice(start, this.at)), tabs: kind === '<<-', command });
      return;
    }
    const word = this.word();
    if (kind === '<<<') command.input = { kind: 'text', text: word };
    else {
      command.files.push(word);
      if (kind.startsWith('<')) command.input = { kind: 'file' };
      // With a number or a dash after it, `>&` is about another stream. `<>` opens to read and write.
      if (kind !== '<' && kind !== '<&' && !(kind === '>&' && /^(\d+-?|-)$/.test(word.text))) command.writes.push(word);
      // In zsh `>!` means `>|`. In other shells it writes a file with that name.
      if (kind.startsWith('>') && word.text === '!') {
        while (' \t'.includes(this.source[this.at] ?? '\n')) this.at++;
        const next = this.word();
        command.files.push(next);
        command.writes.push(next);
      }
    }
  }

  /** The texts that follow the line in which they were announced. */
  private readDocuments() {
    const documents = this.documents;
    this.documents = [];
    for (const { end, literal, tabs, command } of documents) {
      const lines: string[] = [];
      for (;;) {
        if (this.at >= this.source.length) {
          this.complete = false;
          break;
        }
        const stop = this.endOfLine();
        const line = this.source.slice(this.at, stop);
        this.at = Math.min(stop + 1, this.source.length);
        if ((tabs ? line.replace(/^\t+/, '') : line) === end) break;
        lines.push(line);
        if (this.at >= this.source.length) break;
      }
      const text = lines.join('\n');
      const known = literal || !/[$`]/.test(text);
      command.input = { kind: 'text', text: { text, known, splits: false, pattern: false } };
      if (known) continue;
      const inside = new Reader(`"${text.replace(/"/g, '\\"')}"`).read(); // Substitutions in it do run.
      this.commands.push(...inside.commands.slice(1));
      this.complete &&= inside.complete;
    }
  }

  private word(): Word {
    const word: Word = { text: '', known: true, splits: false, pattern: false };
    let onlyWildcards = true;
    const unknown = (quoted: boolean, wildcard = false) => {
      word.known = false;
      onlyWildcards &&= wildcard;
      word.pattern = onlyWildcards;
      if (!quoted) word.splits = true;
    };
    let start = true;
    for (;;) {
      this.skipJoins();
      const character = this.source[this.at];
      if (character === undefined) break;
      const isProcess = (character === '<' || character === '>') && this.source[this.at + 1] === '(';
      if (isProcess) {
        this.at += 2;
        this.list(')');
        unknown(true);
      } else if (' \t\n;&|()<>'.includes(character)) break;
      else if (character === '\\') {
        word.text += this.source[this.at + 1] ?? '';
        this.at += 2;
      } else if (character === "'") {
        const end = this.source.indexOf("'", this.at + 1);
        if (end < 0) this.complete = false;
        word.text += this.source.slice(this.at + 1, end < 0 ? undefined : end);
        this.at = end < 0 ? this.source.length : end + 1;
      } else if (character === '"') this.quoted(word, unknown);
      else if (character === '$' || character === '`') this.expansion(word, unknown, false);
      else {
        // Patterns and lists such as {a,b} become other words. A bare {} or [ does not.
        if ('*?'.includes(character) || (character === '[' && !start)) unknown(false, true);
        if (character === '{' && /^\{[^{}\s]*(,|\.\.)/.test(this.rest(200))) unknown(false, true);
        if (character === '~' && start) unknown(true);
        word.text += character;
        this.at++;
      }
      start = false;
    }
    return word;
  }

  private quoted(word: Word, unknown: (quoted: boolean) => void) {
    this.at++;
    for (;;) {
      this.skipJoins();
      const character = this.source[this.at];
      if (character === undefined) {
        this.complete = false;
        return;
      }
      if (character === '"') {
        this.at++;
        return;
      }
      if (character === '\\') {
        const next = this.source[this.at + 1] ?? '';
        word.text += '$`"\\'.includes(next) ? next : `\\${next}`;
        this.at += 2;
      } else if (character === '$' || character === '`') this.expansion(word, unknown, true);
      else {
        word.text += character;
        this.at++;
      }
    }
  }

  private expansion(word: Word, unknown: (quoted: boolean) => void, isQuoted: boolean) {
    const rest = this.rest(200);
    if (rest.startsWith('`')) {
      const end = /^`(?:[^`\\]|\\[^])*`/.exec(this.source.slice(this.at))?.[0];
      if (!end) this.complete = false;
      const script = (end ?? this.source.slice(this.at)).slice(1, end ? -1 : undefined).replace(/\\([`$\\])/g, '$1');
      this.at += end?.length ?? this.source.length;
      const inside = new Reader(script).read();
      this.commands.push(...inside.commands);
      this.complete &&= inside.complete;
      unknown(isQuoted);
    } else if (rest.startsWith('$((')) {
      // A sum, or a command that starts with a bracket. As commands, a sum is harmless words.
      this.at += 2;
      this.list(')');
      unknown(isQuoted);
    } else if (rest.startsWith('$(')) {
      this.at += 2;
      this.list(')');
      unknown(isQuoted);
    } else if (rest.startsWith('${')) {
      this.at += 2;
      this.braces();
      unknown(isQuoted);
    } else if (!isQuoted && rest.startsWith("$'")) {
      const [all, inside] = /^\$'((?:[^'\\]|\\[^])*)'/.exec(this.source.slice(this.at)) ?? [];
      if (all === undefined) this.complete = false;
      this.at += all?.length ?? this.source.length;
      word.text += inside ?? '';
      if (inside === undefined || inside.includes('\\')) unknown(true);
    } else if (!isQuoted && rest.startsWith('$"')) {
      this.at++;
    } else {
      const name = /^\$(\w+|[@*#?$!-])/.exec(rest)?.[0];
      if (name) unknown(isQuoted && name !== '$@');
      else word.text += '$';
      this.at += name?.length ?? 1;
    }
  }

  /** The inside of ${...}, which can hold substitutions of its own. */
  private braces() {
    const ignored: Word = { text: '', known: true, splits: false, pattern: false };
    for (;;) {
      const character = this.source[this.at];
      if (character === undefined) {
        this.complete = false;
        return;
      }
      if (character === '}') {
        this.at++;
        return;
      }
      if (character === '\\') this.at += 2;
      else if (character === '"') this.quoted(ignored, () => {});
      else if (character === '$' || character === '`') this.expansion(ignored, () => {}, true);
      else this.at++;
    }
  }

  /** A backslash at the end of a line joins it with the next, also in the middle of a word. */
  private skipJoins() {
    while (this.source.startsWith('\\\n', this.at)) this.at += 2;
  }

  private endOfLine() {
    const end = this.source.indexOf('\n', this.at);
    return end < 0 ? this.source.length : end;
  }

  private rest(length: number) {
    return this.source.slice(this.at, this.at + length);
  }
}
