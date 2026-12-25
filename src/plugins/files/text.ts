/** How the characters of a file are kept. `Windows-1252` is what is left when a text is not UTF. */
type Encoding = 'UTF-8' | 'UTF-8 with BOM' | 'UTF-16 LE' | 'UTF-16 BE' | 'Windows-1252';

/** The characters of Windows-1252 from 0x80 to 0x9f. The empty places stay what they are. */
const EXTRA = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const LINE_END = /\r\n|\n|\r/;

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Null for a file that is no text. */
export function decode(bytes: Buffer): { text: string; encoding: Encoding } | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes.length % 2 === 0) return { text: bytes.subarray(2).toString('utf16le'), encoding: 'UTF-16 LE' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff && bytes.length % 2 === 0) return { text: Buffer.from(bytes.subarray(2)).swap16().toString('utf16le'), encoding: 'UTF-16 BE' };
  if (bytes.includes(0)) return null;
  try {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: strict.decode(bytes.subarray(3)), encoding: 'UTF-8 with BOM' };
    return { text: strict.decode(bytes), encoding: 'UTF-8' };
  } catch {
    return { text: bytes.toString('latin1').replace(/[\u0080-\u009f]/g, (one) => EXTRA[one.charCodeAt(0) - 0x80]!), encoding: 'Windows-1252' };
  }
}

/** The first character that this encoding does not have, or the bytes. */
export function encode(text: string, encoding: Encoding): Buffer | { misses: string } {
  if (encoding === 'UTF-8') return Buffer.from(text);
  if (encoding === 'UTF-8 with BOM') return Buffer.from(`\ufeff${text}`);
  if (encoding === 'UTF-16 LE') return Buffer.from(`\ufeff${text}`, 'utf16le');
  if (encoding === 'UTF-16 BE') return Buffer.from(`\ufeff${text}`, 'utf16le').swap16();
  const bytes: number[] = [];
  for (const one of text) {
    const code = one.codePointAt(0)!;
    const extra = EXTRA.indexOf(one);
    if (extra < 0 && (code > 0xff || (code >= 0x80 && code < 0xa0))) return { misses: one };
    bytes.push(extra < 0 ? code : 0x80 + extra);
  }
  return Buffer.from(bytes);
}

/** An editor has one kind of line end. */
export const withPlainEnds = (text: string) => text.replace(/\r\n?/g, '\n');

/** Lines that stayed keep the line end they had in `old`. New ones get the one that is there most. */
export function withEndsOf(old: string, text: string): string {
  const were = old.split(LINE_END);
  const ends = old.match(new RegExp(LINE_END, 'g')) ?? [];
  const count = (end: string) => ends.filter((one) => one === end).length;
  const most = ['\n', '\r\n', '\r'].reduce((best, end) => (count(end) > count(best) ? end : best));
  if (count(most) === ends.length) return most === '\n' ? text : text.replaceAll('\n', most);

  const lines = text.split('\n');
  const least = Math.min(were.length, lines.length);
  let first = 0;
  while (first < least && were[first] === lines[first]) first++;
  let last = 0;
  while (last < least - first && were[were.length - 1 - last] === lines[lines.length - 1 - last]) last++;
  return lines.map((line, at) => {
    if (at === lines.length - 1) return line;
    const was = at < first ? at : at >= lines.length - last ? at - lines.length + were.length : -1;
    return line + (ends[was] ?? most);
  }).join('');
}
