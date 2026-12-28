import { useState, type ReactNode } from 'react';
import { visible } from '../../../protocol/index.ts';
import { Markdown } from '../../chat/markdown/Markdown.tsx';
import { Icon } from '../../components/Icon.tsx';
import { plural } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';

export interface Remark {
  id: string;
  /** Such as "noor", or "you". */
  by: string;
  when?: string;
  text: string;
  /** Of itself on GitHub. */
  url?: string;
  isByAgent?: boolean;
}

export const Link = ({ url, children }: { url: string; children: string }) => (
  <button type="button" className="link" {...linkProps(url)}>
    {children}
  </button>
);

/** Says what is not here, and where it is. */
export const Elsewhere = ({ url, children }: { url: string; children: string }) => (
  <p className="dim">
    {children} <Link url={url}>Open on GitHub</Link>
  </p>
);

interface About {
  path: string | null;
  line: number | null;
  isSolved?: boolean;
  /** Although it is solved: the user has something in it that is not sent. */
  startsOpen?: boolean;
  /** Oldest first. The first one began it. */
  said: Remark[];
  /** How many are not here. */
  more: number;
  /** Of the pull request or issue. */
  url: string;
  /** Below what was said. */
  children?: ReactNode;
}

/** A comment with its replies, as one block. What others wrote looks like nothing that the user wrote in a chat. */
export function Thread({ path: raw, line, isSolved = false, startsOpen = false, said: [first, ...replies], more, url, children }: About) {
  // One that is solved while the user reads it stays open, so that nothing moves.
  const [isOpen, setOpen] = useState(!isSolved || startsOpen);
  const path = raw && visible(raw);
  const where = path && (line ? `${path}:${line}` : path);
  if (!first) return null;
  return (
    <div className="said" {...(where && { role: 'group', 'aria-label': `Comments on ${where}` })}>
      {isSolved && (
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>{['Solved', plural(1 + replies.length + more, 'comment'), where].filter(Boolean).join(', ')}</span>
        </button>
      )}
      {isOpen && (
        <>
          <One remark={first} name="Comment" where={isSolved ? null : where} />
          {(replies.length > 0 || more > 0) && (
            <div className="replies">
              {more > 0 && <Elsewhere url={url}>{`${plural(more, 'comment')} of this thread ${more === 1 ? 'is' : 'are'} not shown.`}</Elsewhere>}
              {replies.map((one) => (
                <One key={one.id} remark={one} name="Reply" />
              ))}
            </div>
          )}
          {children}
        </>
      )}
    </div>
  );
}

function One({ remark: { by, when, text, url, isByAgent }, name, where }: { remark: Remark; name: 'Comment' | 'Reply'; where?: string | null }) {
  return (
    <article aria-label={`${name} by ${by}`}>
      <p className="dim">
        <b>{by === 'you' ? 'You' : by}</b>
        {when && ` · ${when}`}
        {isByAgent && <span className="byagent">written by the agent</span>}
        {url && (
          <>
            {' '}
            · <Link url={url}>Open</Link>
          </>
        )}
      </p>
      {where && <code className="where">{where}</code>}
      <Markdown text={text} isStreaming={false} />
    </article>
  );
}
