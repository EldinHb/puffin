import { Text } from '@codemirror/state';
import { isRecord } from '../../lib/check.ts';
import { keptOf } from '../kept.ts';
import { FILE } from './files.ts';

/** What a tab with a file keeps: what is not saved yet, and how far it was scrolled. */
export interface FileDraft {
  /** Only while it is different from the disk. */
  unsaved?: {
    doc: Text;
    /** The version on the disk that it began from. */
    base: string;
  };
  /** The first line in view. */
  top: number;
}

/** What was kept over a restart is plain data. A text writes itself as its lines. */
export function readDraft(kept: unknown): FileDraft {
  if (!isRecord(kept)) return { top: 1 };
  const top = typeof kept.top === 'number' ? kept.top : 1;
  const { unsaved } = kept;
  if (!isRecord(unsaved) || typeof unsaved.base !== 'string') return { top };
  const { doc, base } = unsaved;
  if (doc instanceof Text) return { top, unsaved: { doc, base } };
  return Array.isArray(doc) && doc.length > 0 && doc.every((line) => typeof line === 'string') ? { top, unsaved: { doc: Text.of(doc), base } } : { top };
}

export const isUnsaved = (about: string) => {
  const kept = keptOf(FILE, about);
  return isRecord(kept) && isRecord(kept.unsaved);
};
