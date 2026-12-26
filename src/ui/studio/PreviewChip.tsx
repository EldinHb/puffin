import type { Chat } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { openPreview, studioOf } from './studio.ts';

/** In the chat about a plugin: the way to its preview, also after that was closed. */
export function PreviewChip({ chat }: { chat: Chat }) {
  const isPlugin = useEngine((state) => studioOf(chat.id, state) !== undefined);
  if (!isPlugin) return null;
  return (
    <button type="button" className="chip quiet eye" aria-label="Show the preview" data-tip="Show the preview" onClick={() => openPreview(chat.id)}>
      <Icon name="visibility" />
      <span>Preview</span>
    </button>
  );
}
