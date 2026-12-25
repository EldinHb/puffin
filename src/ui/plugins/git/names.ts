import type { GitFile } from '../../../plugins/git/contract.ts';

export const CHANGES: Record<GitFile['change'], string> = { added: 'New', changed: 'Edited', deleted: 'Removed', renamed: 'Renamed', conflict: 'Clashes' };
/** Before the old name of a file. */
export const FROM = 'Was';
