import { z } from 'zod';
import { contract } from '../../plugin-api/index.ts';
import { Manifest, Place } from '../../protocol/index.ts';

export const manifest = Manifest.parse({
  id: 'search', name: 'Search', description: 'Finds text in the files of your projects.', version: '1', api: 1, permissions: ['files:read'],
  categories: [{ id: 'search', name: 'Search', icon: 'search', order: 20 }],
  commands: [{ id: 'search', name: 'Search in files', icon: 'search', also: 'find text grep' }],
});

export const Question = z.strictObject({
  /** One for each repository of a project or chat. */
  places: z.array(Place).min(1).max(20),
  text: z.string().min(1),
  isPattern: z.boolean().default(false),
  matchCase: z.boolean().default(false),
  wholeWord: z.boolean().default(false),
  /** Paths such as `src/*.ts`. With `!` in front: not those. */
  only: z.array(z.string()).max(20).default([]),
});
export type Question = z.infer<typeof Question>;

export const Found = z.object({
  place: Place,
  path: z.string(),
  /** Counts from 1. */
  line: z.number().int(),
  /** The line, cut off around the first match when it is long. */
  text: z.string(),
  /** Where it is in `text`: from and to. */
  matches: z.array(z.tuple([z.number().int(), z.number().int()])),
});
export type Found = z.infer<typeof Found>;

export const search = contract({
  calls: {},
  topics: {
    /** Finds in parts, once. It does not follow later changes. Ending it stops the search. */
    results: {
      permission: 'files:read',
      params: Question,
      value: z.discriminatedUnion('type', [
        /** Add these. They come by place, and in it by path. */
        z.object({ type: z.literal('found'), found: z.array(Found) }),
        /** `isCut`: there is more than the 5,000 that are shown. */
        z.object({ type: z.literal('done'), isCut: z.boolean() }),
        /** The pattern is not one. In words of the program that reads it. */
        z.object({ type: z.literal('wrong'), message: z.string() }),
      ]),
    },
  },
});
