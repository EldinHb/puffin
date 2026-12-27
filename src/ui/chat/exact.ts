// What you approve is shown exactly. Characters that cannot be seen, or that change the order of
// what is around them, could make a command look like another one, so they are written out. The
// engine did that already in approvals and steps, but not in names of folders and files.

/** Line ends and tabs show themselves. All other control, format and blank characters do not. */
const HIDDEN = /⟨U\+[0-9A-F]{4,6}⟩|(?![\n\t ])[\p{Cc}\p{Cf}\p{Z}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;

export interface ExactPiece {
  text: string;
  isHidden: boolean;
}

/** Cuts text in pieces that can be shown as they are, and hidden characters by their number, such as ⟨U+202E⟩. */
export function exactPieces(text: string): ExactPiece[] {
  const pieces: ExactPiece[] = [];
  let at = 0;
  for (const { 0: found, index } of text.matchAll(HIDDEN)) {
    if (index > at) pieces.push({ text: text.slice(at, index), isHidden: false });
    pieces.push({ text: found.startsWith('⟨') ? found : `⟨U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`, isHidden: true });
    at = index + found.length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), isHidden: false });
  return pieces;
}

/** The title of an approval of a command. */
export const RUN = 'Run a command';

const GIST = /^(cd (?:"[^"\n]*"|'[^'\n]*'|[^\s;&|]+) && )?(.*)([^]*)$/;
/** The first line. Agents often go to a folder first, and its long path would fill the line. */
export function gistOf(detail: string) {
  const [, folder, first = '', more] = GIST.exec(detail.trim())!;
  return { folder, first, more };
}
