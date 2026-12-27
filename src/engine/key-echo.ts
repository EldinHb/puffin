// A service can say back the key that it got, such as in an error. The plugin does not get to see that.
// One walk through the answer undoes what addresses, JSON and HTML do to a text, and then it is a plain search. So the
// time it takes does not depend on what is in the answer: a plugin can let a service say anything.

/** In the place of a key. */
const HIDDEN = Buffer.from('[key]');
const NAMES = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>' };

/** The letters of a text without how they were written, each with where it was. All are small. */
interface Read {
  signs: Buffer;
  from: Uint32Array;
  to: Uint32Array;
}

const [TAB, LINE, RETURN, SPACE, PERCENT, AND, BACKSLASH, ZERO] = [9, 10, 13, 32, 0x25, 0x26, 0x5c, 0];
/** The number that two letters of hex are, or -1. */
const hexAt = (text: Buffer, at: number) => {
  const [a, b] = [half(text[at]), half(text[at + 1])];
  return a < 0 || b < 0 ? -1 : a * 16 + b;
};
const half = (sign = 0) => (sign >= 0x30 && sign <= 0x39 ? sign - 0x30 : (sign | 32) >= 0x61 && (sign | 32) <= 0x66 ? (sign | 32) - 0x57 : -1);

/** Null when `before` was plain already. */
function read(before: Read): Read | null {
  const { signs: text } = before;
  const now: Read = { signs: Buffer.alloc(text.length), from: new Uint32Array(text.length), to: new Uint32Array(text.length) };
  let count = 0;
  let isPlain = true;
  const part = (at: number, length: number) => text.toString('latin1', at, at + length);
  for (let at = 0; at < text.length; ) {
    const start = at;
    let sign = text[at++]!;
    if (sign === BACKSLASH) {
      while (text[at] === BACKSLASH) at++;
      const code = /^(?:u00|x)([0-9a-f]{2})/i.exec(part(at, 5));
      isPlain = false;
      if (!code) {
        if (/^[rnt]$/.test(part(at, 1))) at++; // It cut the text in lines.
        continue;
      }
      at += code[0].length;
      sign = parseInt(code[1]!, 16);
    } else if (sign === PERCENT) {
      while (hexAt(text, at) === PERCENT && hexAt(text, at + 2) >= 0) at += 2; // Written twice or more.
      const code = hexAt(text, at);
      if (code >= 0) {
        sign = code;
        at += 2;
        isPlain = false;
      } else at = start + 1;
    } else if (sign === AND) {
      while (part(at, 4) === 'amp;' && /^(#|quot;|amp;|apos;|[lg]t;)/.test(part(at + 4, 5))) at += 4;
      const code = /^(?:#0{0,5}(\d{1,3});?|#x0{0,5}([0-9a-f]{1,2});?|(quot|amp|apos|lt|gt);)/.exec(part(at, 11));
      if (code) {
        at += code[0].length;
        sign = code[1] ? Number(code[1]) & 0xff : code[2] ? parseInt(code[2], 16) : NAMES[code[3] as keyof typeof NAMES].charCodeAt(0);
        isPlain = false;
      } else at = start + 1;
    }
    // With zeros between the letters it is UTF-16.
    if (sign === ZERO || sign === TAB || sign === LINE || sign === RETURN || sign === SPACE) continue;
    now.signs[count] = sign >= 0x41 && sign <= 0x5a ? sign + 32 : sign;
    now.from[count] = before.from[start]!;
    now.to[count++] = before.to[at - 1]!;
  }
  return isPlain && count === text.length && now.signs.equals(text) ? null : { signs: now.signs.subarray(0, count), from: now.from, to: now.to };
}

function whole(text: Buffer): Read {
  const [from, to] = [new Uint32Array(text.length), new Uint32Array(text.length)];
  for (let at = 0; at < text.length; at++) to[at] = (from[at] = at) + 1;
  return { signs: text, from, to };
}

const [PLUS, COMMA, MINUS, SLASH, COLON, LOW, NULL, X] = [0x2b, 0x2c, 0x2d, 0x2f, 0x3a, 0x5f, 0x30, 0x78];

/** Base64 has two ways to write two of its letters. */
function asBase64({ signs, from, to }: Read): Read {
  const now = Buffer.from(signs);
  for (let at = 0; at < now.length; at++) if (now[at] === MINUS) now[at] = PLUS; else if (now[at] === LOW) now[at] = SLASH;
  return { signs: now, from, to };
}

/** Hex can have signs between the numbers, or 0x before each. */
function asHex({ signs, from, to }: Read): Read {
  const now: Read = { signs: Buffer.alloc(signs.length), from: new Uint32Array(signs.length), to: new Uint32Array(signs.length) };
  let count = 0;
  for (let at = 0; at < signs.length; at++) {
    const sign = signs[at]!;
    if (sign === NULL && signs[at + 1] === X) at++;
    else if (sign !== COLON && sign !== COMMA && sign !== MINUS) {
      now.signs[count] = sign;
      now.from[count] = from[at]!;
      now.to[count++] = to[at]!;
    }
  }
  return { ...now, signs: now.signs.subarray(0, count) };
}

/** Base64 of whatever has the key in it, which begins at one of three places in a group. The first and last letter can be half of something else. */
function inBase64(key: Buffer): { signs: Buffer; first: number; last: number }[] {
  return [0, 1, 2].map((before) => {
    const text = Buffer.concat([Buffer.alloc(before), key]).toString('base64').replace(/=+$/, '').toLowerCase();
    const last = (before + key.length) % 3 === 0 ? 0 : 1;
    const first = before === 0 ? 0 : 1;
    return { signs: Buffer.from(text.slice(before + first, text.length - last)), first, last };
  });
}

/**
 * Takes keys out of an answer, in every form that a service is likely to give them. Only whole ones: when a part was taken
 * out too, a plugin could let the service say guesses back, and find the key letter by letter.
 */
export function withoutKeysOf(keys: string[]): (bytes: Buffer) => Buffer {
  const all = keys.map((key) => Buffer.from(key));
  if (!all.length) return (bytes) => bytes;
  const base64 = all.flatMap(inBase64);
  const hex = all.map((key) => Buffer.from(key.toString('hex')));
  return (bytes) => {
    const found: [number, number][] = [];
    const find = ({ signs, from, to }: Read, key: Buffer, first = 0, last = 0) => {
      if (!key.length) return;
      for (let at = signs.indexOf(key); at !== -1; at = signs.indexOf(key, at + 1)) found.push([from[Math.max(0, at - first)]!, to[Math.min(signs.length, at + key.length + last) - 1]!]);
    };
    const look = (text: Read, plain: Buffer[]) => {
      for (const key of plain) find(text, key);
      const other = asBase64(text);
      for (const { signs, first, last } of base64) find(other, signs, first, last);
      const numbers = asHex(text);
      for (const key of hex) find(numbers, key);
    };
    // Twice, because a text in JSON can be a piece of an address. A key is read in the same way, so it stays the same.
    const once = read(whole(bytes));
    const plain = all.map((key) => read(whole(key))?.signs ?? key);
    look(once ?? whole(bytes), plain);
    const twice = once && read(once);
    if (twice) look(twice, plain.map((key) => read(whole(key))?.signs ?? key));
    if (!found.length) return bytes;
    const left: Buffer[] = [];
    let end = 0;
    for (const [from, to] of found.sort(([a], [b]) => a - b)) {
      if (from >= end) left.push(bytes.subarray(end, from), HIDDEN);
      end = Math.max(end, to);
    }
    return Buffer.concat([...left, bytes.subarray(end)]);
  };
}
