import type { Source } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { useEngine } from '../client.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { chooseLinks, leaveOutLink } from '../plugins/git/linking.ts';
import { openMenu } from '../shell/state.ts';
import { chooseFiles } from './add-files.ts';
import { links, nameOf } from './linked.ts';
import { isMixed, SourceLink } from './SourceLink.tsx';

const NONE: Source[] = [];

/** What the message takes along from GitHub. */
export function DraftLinks({ tabId, draftKey }: { tabId: string; draftKey: string }) {
  const all = useStore(links, (now) => now[draftKey] ?? NONE);
  if (!all.length) return null;
  return (
    <ul className={cx('about', all.length > 1 && 'several')} aria-label="What this message is about">
      {all.map((source) => (
        <li key={source.url}>
          <SourceLink source={source} withRepository={isMixed(all)} />
          <button type="button" className="icon" aria-label={`Leave out ${nameOf(source).toLowerCase()}`} data-tip="Leave it out" onClick={() => leaveOutLink(tabId, draftKey, source)}>
            <Icon name="close" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What went with a message. */
export const SentLinks = ({ all }: { all: Source[] }) => (
  <div className={cx('sentlinks', all.length > 1 && 'several')}>
    {all.map((source) => (
      <SourceLink key={source.url} source={source} withRepository={isMixed(all)} />
    ))}
  </div>
);

/** Files, and what is on GitHub. Without that plugin there are only files. */
export function AddButton({ tabId }: { tabId: string }) {
  const hasGitHub = useEngine((state) => state.plugins.some(({ id, isOn }) => id === 'git' && isOn));
  const open = (anchor: HTMLElement) =>
    openMenu(anchor, 'Add to your message', [
      { ...(window.puffin.afar ? { text: 'Files from this device…', sub: 'Photos, videos or other files' } : { text: 'Files…', sub: 'Images, videos or other files' }), icon: 'attach_file', run: () => void chooseFiles(tabId) },
      { text: 'Issue or pull request…', sub: 'Your agent reads it with your message', icon: 'adjust', run: () => chooseLinks(tabId) },
    ]);
  if (!hasGitHub)
    return (
      <button type="button" className="icon" aria-label="Add files" data-tip="Add images, videos or files" onClick={() => void chooseFiles(tabId)}>
        <Icon name="attach_file" />
      </button>
    );
  return (
    <button type="button" className="icon" aria-label="Add files or links" aria-haspopup="menu" data-tip="Add files, issues or pull requests" onClick={(event) => open(event.currentTarget)}>
      <Icon name="attach_file" />
    </button>
  );
}
