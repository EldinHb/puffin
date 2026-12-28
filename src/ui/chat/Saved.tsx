import type { ReactNode } from 'react';
import { visible } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { useCopy } from '../shell/copy.ts';
import type { SavedFile } from './replaced.ts';

/** Files of which the version of the user is not in its place any more, and where that is. `what` says how that came. */
export const Saved = ({ files, what }: { files: SavedFile[]; what: (path: ReactNode) => ReactNode }) =>
  files.map(({ path, place }) => (
    <div key={place} className="saved" role="status">
      <p>
        <Icon name="error" />
        <span>
          {what(<code>{visible(path)}</code>)} but Puffin keeps it here, for 14 days that you use it:
        </span>
      </p>
      <div className="row">
        <code tabIndex={0} role="group" aria-label={`Where your version of ${visible(path)} is`}>
          {visible(place)}
        </code>
        <CopyPath path={place} />
      </div>
    </div>
  ));

function CopyPath({ path }: { path: string }) {
  const [isCopied, copy] = useCopy(path);
  return (
    <button type="button" className="text" onClick={copy}>
      {isCopied ? 'Copied' : 'Copy path'}
    </button>
  );
}
