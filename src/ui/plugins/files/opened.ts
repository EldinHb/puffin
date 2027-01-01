import { isPlaceThere } from '../where.ts';
import { readFile } from './files.ts';
import type { OpenFile } from './open-file.ts';

// What the rest of Puffin asks about file tabs, without the editor, which a page on another device gets only when a file is opened.

export const openFiles = new Map<string, OpenFile>();

export const isFileThere = (about: string) => {
  const found = readFile(about);
  return found !== null && isPlaceThere(found.place);
};
