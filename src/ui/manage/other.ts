import type { PluginProposal } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';

/**
 * The name of the plugin that the user has from the place where another one is now, so this is no update of it.
 * `askedId` is the plugin of which they looked for an update.
 */
export const useOther = (proposal: PluginProposal | null, askedId?: string): string | null =>
  useEngine(({ plugins }) => {
    const { manifest, origin, before } = proposal ?? {};
    if (!manifest || !origin || manifest.id === askedId || (before && !askedId)) return null;
    const had = plugins.find(({ id, outside }) => (askedId ? id === askedId : id !== manifest.id && outside && !outside.removed && outside.origin.kind === origin.kind && outside.origin.address === origin.address));
    return had?.manifest.name ?? null;
  });

export const notUpdate = (name: string, other: string) => `“${name}” is another plugin, and not an update of “${other}”, which you have from this place. “${other}” stays as it is.`;
