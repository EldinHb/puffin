import { useCallback, useState } from 'react';
import { useStore } from '../lib/store.ts';
import type { Tab } from '../panes/workspace.ts';
import { isTabInView, workspace } from '../panes/workspace.ts';
import { keepFor, keptOf } from './kept.ts';
import { SCREEN_OF, useStandIn } from './outside/stand-ins.ts';
import { StandInPanel } from './outside/StandInPanel.tsx';
import { tabTypeOf } from './registry.ts';

/** A tab of any plugin, with what the interface promises it. */
export function PluginTab({ tab: { id, kind, about } }: { tab: Tab }) {
  const isInView = useStore(workspace, () => isTabInView(id));
  // Read once: the tab is the only one that changes it.
  const [kept] = useState(() => keptOf(kind, about!));
  const keep = useCallback((value: unknown) => keepFor(kind, about!, value), [kind, about]);
  const standIn = useStandIn(SCREEN_OF[kind]);
  const found = tabTypeOf(kind);
  if (!found) return null; // It was turned off, and the tab is about to close.
  if (standIn) return <StandInPanel standIn={standIn} origin={{ projectId: about, chatId: null }} isInView={isInView} />;
  const { View } = found.type;
  return <View about={about!} isInView={isInView} kept={kept} keep={keep} />;
}
