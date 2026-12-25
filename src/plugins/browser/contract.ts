import { z } from 'zod';
import { contract } from '../../plugin-api/index.ts';
import { Allowed, Did, Manifest, Place, PageWork } from '../../protocol/index.ts';

// The pages themselves are in the app: `window.puffin.browse`, and `src/protocol/browser.ts`.

export const manifest = Manifest.parse({
  id: 'browser', name: 'Browser', description: 'Shows web pages beside a chat, such as what an agent builds.', version: '1', api: 1, permissions: [],
  tabs: [{ id: 'page', name: 'Browser', icon: 'language', isInPlus: true }],
  commands: [{ id: 'open', name: 'Open a browser', icon: 'language', also: 'web page site localhost preview' }],
});

/** The program that listens on a port of this computer. */
export const Listens = z.object({
  /** As the system names it, such as "node". */
  program: z.string(),
  /** Whose code it runs, by the folder that it works in. Null when that is no folder of the user or of a chat, as with Docker. */
  place: Place.nullable(),
});
export type Listens = z.infer<typeof Listens>;

export const browser = contract({
  calls: {
    /** For the address bar of a page on this computer. Null when nothing listens there, or it is of another user. */
    whose: { permission: null, params: z.strictObject({ port: z.number().int().min(1).max(65535) }), result: z.object({ listens: Listens.nullable() }) },
    /**
     * The one file of the project that the page means with `file`, a path as its source map has it. In the copy of the
     * chat when it has one. Null when there is none, or more than one that it can be: then it is not guessed.
     */
    whereIs: { permission: null, params: z.strictObject({ projectId: z.string().min(1), chatId: z.string().min(1).nullable(), file: z.string().max(2000) }), result: z.object({ found: z.object({ repositoryId: z.string(), path: z.string() }).nullable() }) },
    /** Where the agents of this project may be for good. */
    sites: { permission: null, params: z.strictObject({ projectId: z.string().min(1) }), result: z.object({ sites: Allowed }) },
    forgetSite: { permission: null, params: z.strictObject({ projectId: z.string().min(1), site: z.string().min(1) }), result: z.object({}) },
    /** Only for the app: how a job of `work` went. */
    did: { permission: null, params: z.strictObject({ id: z.string(), did: Did }), result: z.object({}) },
  },
  topics: {
    /** Only for the app, where the pages are. */
    work: { permission: null, params: z.strictObject({}), value: PageWork },
  },
});
