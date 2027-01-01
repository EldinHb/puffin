import type { Key, PanelAnswer, PanelLook, Problem } from '../protocol/index.ts';

// What the page (`panels.ts`) and the script in the frame of a panel (`panel.ts`) say to each other, over one port
// that only that script holds. All that comes from the frame is the word of the plugin, and the page checks it.

/** In the `name` of the frame, so that the script has it before anything of the plugin runs. */
export interface FrameStart {
  look: PanelLook | null;
  taken: Key[];
}

export type ToPanel =
  | { type: 'look'; look: PanelLook }
  | { type: 'keys'; taken: Key[] }
  /** Whether it is still there. It answers with `here`. */
  | { type: 'there'; count: number }
  | { type: 'answer'; id: number; reply: PanelAnswer }
  | { type: 'value'; number: number; value: unknown }
  | { type: 'over'; number: number; problem: Problem };

export type FromPanel =
  | { type: 'here'; count: number }
  /** A click or key of the user, as the browser itself says. Each is good for one thing that the user has to ask for. */
  | { type: 'used' }
  | { type: 'pointer' }
  | ({ type: 'key'; code: string } & Key)
  | { type: 'call'; id: number; pluginId: string; name: string; params: unknown }
  | { type: 'watch'; id: number; number: number; pluginId: string; topic: string; params: unknown }
  | { type: 'unwatch'; number: number };
