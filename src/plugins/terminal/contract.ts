import { z } from 'zod';
import { contract } from '../../plugin-api/index.ts';
import { Manifest, Place } from '../../protocol/index.ts';

export const manifest = Manifest.parse({
  id: 'terminal', name: 'Terminal', description: 'Your own shell, in your folder or in the copy of a chat.', version: '1', api: 1, permissions: [],
  tabs: [{ id: 'terminal', name: 'Terminal', icon: 'terminal', isInPlus: true }],
  commands: [{ id: 'new', name: 'New terminal', icon: 'terminal', also: 'shell console', paneKey: 't' }],
});

const size = { columns: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500) };
const terminalId = z.string().min(1);

export const Terminal = z.object({
  id: terminalId,
  /** Where it started. The user can go anywhere from there. */
  place: Place,
  startedAt: z.number(),
  /** The program that runs in the shell now. Null while the shell waits. */
  program: z.string().nullable(),
  /** Null while it runs. */
  endedWith: z.number().int().nullable(),
});
export type Terminal = z.infer<typeof Terminal>;

/**
 * The user's own: no agent can see it or type in it, nothing in it is asked, and no other plugin gets it.
 * It goes on when its tab or the window closes, and ends with the engine.
 */
export const terminal = contract({
  calls: {
    open: { permission: null, params: z.strictObject({ place: Place, ...size }), result: Terminal },
    write: { permission: null, params: z.strictObject({ terminalId, text: z.string().max(1_000_000) }), result: z.object({}) },
    /** `by` is a name that a window made up for itself: the others that look then take this size, and it knows its own. */
    resize: { permission: null, params: z.strictObject({ terminalId, ...size, by: z.string().max(40).optional() }), result: z.object({}) },
    /** How much was drawn, in characters, of what `screen` sent, "all" too. Without this the program waits after 500,000. */
    drawn: { permission: null, params: z.strictObject({ terminalId, characters: z.number().int().min(0), by: z.string().max(40).optional() }), result: z.object({}) },
    close: { permission: null, params: z.strictObject({ terminalId }), result: z.object({}) },
  },
  topics: {
    all: { permission: null, params: z.strictObject({}), value: z.object({ terminals: z.array(Terminal) }) },
    screen: {
      permission: null,
      /** With `by`, what this window has drawn is counted apart from what others have. */
      params: z.strictObject({ terminalId, by: z.string().max(40).optional() }),
      value: z.discriminatedUnion('type', [
        /** The screen that had the size is gone, and this one has it now. */
        z.object({ type: z.literal('holds') }),
        /** Clear the terminal and write this: the screen as it is, with the last 5,000 lines above it. */
        /** `alone`: nobody else looked when this one began to. */
        z.object({ type: z.literal('all'), text: z.string(), ...size, alone: z.boolean() }),
        /** Somebody typed in it at another size. */
        z.object({ type: z.literal('size'), ...size, by: z.string() }),
        z.object({ type: z.literal('more'), text: z.string() }),
        z.object({ type: z.literal('ended'), code: z.number().int() }),
      ]),
    },
  },
});
