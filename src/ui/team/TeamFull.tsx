import { AskFull } from '../components/AskFull.tsx';
import { focusInside } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { activeTab } from '../panes/workspace.ts';
import { agreeToTeamFull, askingTeamFull, closeAskingTeamFull, teamFullWords } from './asking.ts';

/** The yes to Full access for a team at work, at the place where the user asked for it. */
export function TeamFull({ chatId, at }: { chatId: string; at: 'card' | 'reply' }) {
  const asked = useStore(askingTeamFull, (all) => all[chatId]);
  if (asked?.at !== at) return null;
  const { isUndo, back, after } = asked;
  const goTo = (one: HTMLElement | null) => {
    // What was clicked for it can be gone.
    if (one?.isConnected) one.focus();
    else focusInside(activeTab().id);
  };
  return (
    <AskFull
      key={String(isUndo)}
      isHeld
      text={teamFullWords(chatId, isUndo)}
      onYes={() => {
        goTo(after);
        void agreeToTeamFull(chatId, isUndo);
      }}
      onNo={() => {
        closeAskingTeamFull(chatId);
        goTo(back);
      }}
    />
  );
}
