import { useState } from 'react';
import { visible, type ReviewItem } from '../../../protocol/index.ts';
import { Icon } from '../../components/Icon.tsx';
import { LongTheirs, Theirs } from '../../components/Theirs.tsx';
import { plural } from '../../lib/text.ts';

const Paths = ({ paths }: { paths: string[] }) => (
  <ul>
    {paths.map((path) => (
      <li key={path}>
        <Theirs text={path} />
      </li>
    ))}
  </ul>
);

/** What a review goes by, for the user only. The paths, and what the agent says of it, are words of others. */
export function Looked({ item: { looked, commit } }: { item: ReviewItem }) {
  const [isOpen, setOpen] = useState(false);
  if (!looked) return null;
  const { said, files, more, rules } = looked;
  const count = files.length + more;
  const notRead = rules?.given.filter((path) => !rules.read.includes(path)) ?? [];
  return (
    <section className="looked" aria-label="What the agent looked at">
      {rules && rules.changed.length > 0 && (
        <div className="notice" role="note">
          <Icon name="front_hand" />
          <div>
            <p>
              This pull request changes the rules of the project itself. The agent was told to go by those on <bdi>{visible(rules.branch)}</bdi>, so look at these yourself:
            </p>
            <Paths paths={rules.changed} />
          </div>
        </div>
      )}
      <p>
        The agent had the whole repository{commit && <> at <code>{commit.slice(0, 7)}</code></>}, not only the change. {count ? `It read ${plural(count, 'other file')}.` : 'Its steps show no other file that it read.'}{' '}
        <button type="button" className="link" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          {isOpen ? 'Show less' : 'What it looked at'}
        </button>
      </p>
      {isOpen && (
        <>
          {said && (
            <div>
              <b>The agent says</b>
              <LongTheirs text={said} />
            </div>
          )}
          {count > 0 && (
            <div>
              <b>Files outside the change</b>
              <Paths paths={files} />
              {more > 0 && <p className="dim">And {more} more.</p>}
            </div>
          )}
          {rules && rules.read.length > 0 && (
            <div>
              <b>
                Rules of the project that it read, from <bdi>{visible(rules.branch)}</bdi>
              </b>
              <Paths paths={rules.read} />
            </div>
          )}
          {notRead.length > 0 && (
            <div>
              <b>Rules that it did not open, as far as its steps show</b>
              <Paths paths={notRead} />
            </div>
          )}
        </>
      )}
      <p className="dim">Only you see this. None of it is posted.</p>
    </section>
  );
}
