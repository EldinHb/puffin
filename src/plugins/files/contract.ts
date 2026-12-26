import { z } from 'zod';
import { contract } from '../../plugin-api/index.ts';
import { Manifest, Place } from '../../protocol/index.ts';

export const manifest = Manifest.parse({
  id: 'files', name: 'Files', description: 'The files of your projects, and an editor.', version: '1', api: 1, permissions: ['files:read', 'files:write'],
  categories: [{ id: 'files', name: 'Files', icon: 'folder', order: 10 }],
  tabs: [{ id: 'file', name: 'File', icon: 'draft' }],
  commands: [{ id: 'save', name: 'Save this file', icon: 'save' }],
});

/** From the top of the place, with `/` between names. The empty one is the top itself. */
const path = z.string();
const at = { place: Place, path: path.min(1) };

export const Entry = z.object({
  name: z.string(),
  kind: z.enum(['file', 'folder', 'link']),
  /** Git leaves it out. */
  isIgnored: z.boolean(),
  /** Against the last commit. Of a folder: of anything in it. */
  change: z.enum(['added', 'changed', 'deleted']).nullable(),
});
export type Entry = z.infer<typeof Entry>;

export const FileText = z.object({
  /** Null when `omitted` says why. */
  text: z.string().nullable(),
  omitted: z.enum(['binary', 'too-large']).nullable(),
  /** Of what is on the disk now. Send it back with `write`. */
  version: z.string(),
  /** False in a copy, and for a file that the user may not write. */
  canWrite: z.boolean(),
});
export type FileText = z.infer<typeof FileText>;

export const files = contract({
  calls: {
    /** By name, best first, at most 50, without what git ignores. For the palette. */
    find: { permission: 'files:read', params: z.strictObject({ place: Place, text: z.string() }), result: z.object({ paths: z.array(z.string()) }) },
    /**
     * Refused with "file-changed" when the file is not as `version` says: then ask the user, and read it again.
     * Without a version it has to be new. Keeps line ends, encoding and rights; replaces the file in one step.
     */
    write: { permission: 'files:write', params: z.strictObject({ ...at, text: z.string(), version: z.string().nullable() }), result: z.object({ version: z.string() }) },
    makeFolder: { permission: 'files:write', params: z.strictObject(at), result: z.object({}) },
    /** Never over something that is there. */
    move: { permission: 'files:write', params: z.strictObject({ ...at, to: path.min(1) }), result: z.object({}) },
    /** Puffin keeps it for 14 days. `undo` is for `bringBack`. */
    remove: { permission: 'files:write', params: z.strictObject(at), result: z.object({ undo: z.string() }) },
    bringBack: { permission: null, params: z.strictObject({ undo: z.string() }), result: z.object({}) },
  },
  topics: {
    /** What is in this one folder, again at every change. One for each folder that is open in the sidebar. */
    folder: { permission: 'files:read', params: z.strictObject({ place: Place, path }), value: z.object({ entries: z.array(Entry) }) },
    /** What is in the file, again at every change on the disk. Null when it is gone. */
    file: { permission: 'files:read', params: z.strictObject(at), value: FileText.nullable() },
  },
});
