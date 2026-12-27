import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Pictures, Start } from '../types.ts';
import { sandbox } from './sandbox.ts';

/** In milliseconds: an image can be made to be slow to read. */
const LONGEST = 20_000;

const run = (command: Start, room: string) => promisify(execFile)(...sandbox.reading(command, room), { timeout: LONGEST, killSignal: 'SIGKILL', env: { TMPDIR: room } });
const sips = (args: string[], room: string) => run(['/usr/bin/sips', args], room);

/** The text, or without any the first pages as pictures. */
const OPEN_PDF = `ObjC.import('PDFKit');
ObjC.import('AppKit');
function run([from, text, page, most, size]) {
  const pdf = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(from));
  if (pdf.isNil() || pdf.isLocked) return '{}';
  const pages = Number(pdf.pageCount);
  const hasText = !pdf.string.isNil() && /\\S/.test(pdf.string.js) && pdf.string.writeToFileAtomicallyEncodingError(text, false, $.NSUTF8StringEncoding, null);
  for (let index = 0; !hasText && index < Math.min(pages, most); index++) {
    const one = pdf.pageAtIndex(index);
    const { width, height } = one.boundsForBox($.kPDFDisplayBoxCropBox).size;
    const scale = size / Math.max(width, height);
    const image = one.thumbnailOfSizeForBox($.NSMakeSize(width * scale, height * scale), $.kPDFDisplayBoxCropBox);
    const jpeg = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation).representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({}));
    jpeg.writeToFileAtomically(page + String(index + 1).padStart(2, '0') + '.jpg', false);
  }
  return JSON.stringify({ pages, hasText, ...(hasText && { letters: pdf.string.js.length }) });
}`;

export const pictures: Pictures = {
  async sizeOf(path, room) {
    const said = await sips(['-g', 'pixelWidth', '-g', 'pixelHeight', path], room).then(({ stdout }) => stdout, () => '');
    const [width, height] = ['pixelWidth', 'pixelHeight'].map((name) => Number(new RegExp(`${name}: (\\d+)`).exec(said)?.[1] ?? 0));
    return width && height ? { width, height } : null;
  },

  convert: async (from, to, room, { format, most }) => void (await sips(['-s', 'format', format, ...(most ? ['-Z', String(most)] : []), from, '--out', to], room)),

  turn: async (path, room, { by, mirror }) => void (await sips([...(by ? ['-r', String(by)] : []), ...(mirror ? ['-f', mirror] : []), path], room)),

  async openPdf(path, room, { text, page, most, size }) {
    const { stdout } = await run(['/usr/bin/osascript', ['-l', 'JavaScript', '-e', OPEN_PDF, path, text, page, String(most), String(size)]], room);
    return JSON.parse(stdout) as { pages?: number; hasText?: boolean; letters?: number };
  },
};
