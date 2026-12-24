// Colours for code, small on purpose: comments, texts, numbers, keywords and calls. The editor of a
// later milestone brings real parsers; for code in a chat this reads just as well and costs nothing.

export type CodeKind = 'key' | 'str' | 'num' | 'fn' | 'dim' | 'add' | 'del';
export interface CodePiece {
  text: string;
  kind: CodeKind | null;
}

const DOUBLE = `"(?:[^"\\\\\\n]|\\\\.)*"?`;
const SINGLE = `'(?:[^'\\\\\\n]|\\\\.)*'?`;
const BACKTICK = '`(?:[^`\\\\]|\\\\.)*`?';
const NUMBER = String.raw`\b(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)[a-z%]*\b`;
const CALL = String.raw`[A-Za-z_$][\w$]*(?=\()`;

interface Rules {
  dim?: string;
  str?: string;
  key?: string;
  num?: string;
  fn?: string;
  /** Keywords in any case, as in SQL. */
  anyCase?: boolean;
}

const words = (list: string) => `\\b(?:${list.trim().split(/\s+/).join('|')})\\b`;

const SCRIPT = `import from export default const let var function return if else for while do switch case break continue new
  type interface enum class extends implements async await yield throw try catch finally null undefined true false typeof
  keyof as in of this super static readonly private public protected satisfies declare namespace delete void instanceof`;
const C_LIKE = `abstract as auto base bool boolean break byte case catch char class const constexpr continue default defer
  delegate do double else enum explicit extends extern false final finally float fn for foreach func go goto if impl
  implements import in inline int interface internal let long loop map match mod mut namespace new nil null nullptr
  operator out override package params private protected pub public range readonly record ref return sealed select self
  short signed sizeof static string struct super switch template this throw throws trait true try type typedef typename
  union unsafe unsigned use using var virtual void volatile when where while with yield chan async await dyn move val fun
  object companion data suspend is guard protocol extension some any func init`;
const PYTHON = `and as assert async await break class continue def del elif else except False finally for from global if
  import in is lambda match case None nonlocal not or pass raise return True try while with yield self`;
const RUBY = `alias and begin break case class def do else elsif end ensure false for if in module next nil not or redo
  rescue retry return self super then true undef unless until when while yield require attr_accessor attr_reader`;
const SHELL = `if then else elif fi for while until do done case esac in function return export local set unset source exit
  cd echo sudo npm npx pnpm yarn git node python pip brew docker kubectl curl mkdir rm cp mv cat ls grep sed`;
const SQL = `select from where and or not null is in like between join left right inner outer full on as group by order
  having limit offset insert into values update set delete create table index view drop alter add column primary key
  foreign references unique default distinct union all exists case when then else end with returning cascade true false`;

const LINE_COMMENT = '//[^\\n]*';
const BLOCK_COMMENT = '/\\*[\\s\\S]*?(?:\\*/|$)';
const HASH_COMMENT = '(?<![^\\s])#[^\\n]*';
const curly = (key: string): Rules => ({
  dim: `${LINE_COMMENT}|${BLOCK_COMMENT}`,
  str: `${DOUBLE}|${SINGLE}|${BACKTICK}`,
  key: words(key),
  num: NUMBER,
  fn: CALL,
});
const hashed = (key: string): Rules => ({
  dim: HASH_COMMENT,
  str: `"""[\\s\\S]*?(?:"""|$)|'''[\\s\\S]*?(?:'''|$)|${DOUBLE}|${SINGLE}`,
  key: words(key),
  num: NUMBER,
  fn: CALL,
});
const keyed: Rules = {
  dim: HASH_COMMENT,
  key: String.raw`(?<=^[ \t-]*)[\w./$-]+(?=\s*[:=])|^\s*\[[^\]\n]+\]|\b(?:true|false|null|yes|no)\b`,
  str: `${DOUBLE}|${SINGLE}`,
  num: NUMBER,
};
const markup: Rules = {
  dim: '<!--[\\s\\S]*?(?:-->|$)',
  str: `(?<==)(?:${DOUBLE}|${SINGLE})`,
  key: String.raw`</?[A-Za-z][\w:.-]*|/?>`,
  fn: String.raw`(?<=\s)[\w:@-]+(?==)`,
};

const FAMILIES: [names: string, rules: Rules][] = [
  ['ts tsx js jsx mjs cjs mts cts typescript javascript', curly(SCRIPT)],
  ['c h cpp cc hpp c++ cs csharp java kt kotlin go golang rs rust swift php scala dart zig', curly(C_LIKE)],
  ['py python', hashed(PYTHON)],
  ['rb ruby', hashed(RUBY)],
  ['sh bash zsh shell console fish powershell ps1 dockerfile makefile', { ...hashed(SHELL), fn: String.raw`(?<=\s)--?[A-Za-z][\w-]*` }],
  ['sql postgres mysql sqlite', { dim: `--[^\\n]*|${BLOCK_COMMENT}`, str: SINGLE, key: words(SQL), num: NUMBER, fn: CALL, anyCase: true }],
  ['json json5 jsonc', { dim: `${LINE_COMMENT}|${BLOCK_COMMENT}`, key: `${DOUBLE}(?=\\s*:)|\\b(?:true|false|null)\\b`, str: DOUBLE, num: NUMBER }],
  ['yaml yml toml ini env properties', keyed],
  ['html xml svg vue svelte', markup],
  [
    'css scss less',
    { dim: `${BLOCK_COMMENT}|(?<!:)${LINE_COMMENT}`, str: `${DOUBLE}|${SINGLE}`, key: String.raw`[\w-]+(?=\s*:[^{}]*[;}\n])|@[\w-]+`, num: `#[\\da-f]{3,8}\\b|${NUMBER}`, fn: CALL },
  ],
];

const ORDER = ['dim', 'str', 'key', 'num', 'fn'] as const;

/** Per language: one expression with a group for each kind. */
const LANGUAGES = new Map(
  FAMILIES.flatMap(([names, rules]) => {
    const groups = ORDER.map((kind) => `(${rules[kind] ?? '(?!)'})`).join('|');
    const pattern = new RegExp(groups, rules.anyCase ? 'gim' : 'gm');
    return names.split(' ').map((name) => [name, pattern] as const);
  }),
);

export function highlight(code: string, language: string): CodePiece[] {
  const name = language.toLowerCase();
  if (name === 'diff' || name === 'patch') return highlightDiff(code);
  const pattern = LANGUAGES.get(name);
  if (!pattern) return [{ text: code, kind: null }];
  const pieces: CodePiece[] = [];
  let at = 0;
  for (const match of code.matchAll(pattern)) {
    if (!match[0]) continue;
    if (match.index > at) pieces.push({ text: code.slice(at, match.index), kind: null });
    pieces.push({ text: match[0], kind: ORDER[match.slice(1).findIndex((group) => group !== undefined)] ?? null });
    at = match.index + match[0].length;
  }
  if (at < code.length) pieces.push({ text: code.slice(at), kind: null });
  return pieces;
}

function highlightDiff(code: string): CodePiece[] {
  return code.split(/(?<=\n)/).map((text) => {
    const kind = /^(\+\+\+|---|@@|diff |index )/.test(text) ? 'dim' : text[0] === '+' ? 'add' : text[0] === '-' ? 'del' : null;
    return { text, kind };
  });
}

/** Longer texts stay plain, because colouring them would take too long. */
const MOST_CHARACTERS = 200_000;

/** The pieces of each line of a file. A comment or text over several lines keeps its colour. */
export function highlightLines(code: string, path: string): CodePiece[][] {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const pieces: CodePiece[] = code.length > MOST_CHARACTERS ? [{ text: code, kind: null }] : highlight(code, name.slice(name.lastIndexOf('.') + 1));
  const lines: CodePiece[][] = [[]];
  for (const { text, kind } of pieces) {
    text.split(/\r?\n/).forEach((part, index) => {
      if (index) lines.push([]);
      if (part) lines.at(-1)!.push({ text: part, kind });
    });
  }
  return lines;
}
