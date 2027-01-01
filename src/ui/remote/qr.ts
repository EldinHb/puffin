import qrcode from 'qrcode-generator';

/** White around it, in modules. A reader wants four. */
export const QUIET = 4;

/** The dark squares of a QR code with this text, by row. */
export function modulesOf(text: string): boolean[][] {
  const code = qrcode(0, 'M'); // As small as holds the text, and readable with some of it covered.
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  return Array.from({ length: count }, (_, row) => Array.from({ length: count }, (__, column) => code.isDark(row, column)));
}
