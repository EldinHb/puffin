import type { TextItem } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { keepInView } from './actions.ts';
import { wordsToKeep } from './keep.ts';

/** Beside a message of an agent: it stays above the reply box until the user replies to it. */
export function KeepInView({ item: { id, chatId }, isKept }: { item: TextItem; isKept: boolean }) {
  const name = isKept ? 'Don’t keep in view' : 'Keep in view';
  return (
    <span className="keep">
      <button
        type="button"
        className="icon"
        aria-label={name}
        aria-pressed={isKept}
        data-tip={name}
        onMouseDown={(event) => event.preventDefault()} // What the user selected stays selected, and is what they keep.
        onClick={({ currentTarget }) => {
          const message = currentTarget.closest('.msg')!.querySelector<HTMLElement>('.md')!;
          void keepInView(chatId, id, isKept ? null : wordsToKeep(message.innerText, selectedIn(message)));
        }}
      >
        <Icon name="keep" filled={isKept} />
      </button>
    </span>
  );
}

/** What is selected, when that is in this message alone. */
function selectedIn(message: Element): string {
  const selection = getSelection();
  return selection && message.contains(selection.anchorNode) && message.contains(selection.focusNode) ? selection.toString() : '';
}
