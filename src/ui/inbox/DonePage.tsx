import { useState } from 'react';
import { isForOthers, NOT_ALL, type Done } from '../../protocol/index.ts';
import { openChat } from '../chat/actions.ts';
import { Exact } from '../chat/Exact.tsx';
import { Notice } from '../chat/Notice.tsx';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { focusInside } from '../lib/focus.ts';
import { nameOf as nameOfSource } from '../plugins/git/github.ts';
import { useStore } from '../lib/store.ts';
import { useNow } from '../lib/useNow.ts';
import { PauseButton } from '../plugins/git/PauseButton.tsx';
import { linkProps } from '../shell/links.ts';
import { allDone, asNow } from './done.ts';
import { inbox } from './inbox.ts';
import { dateOf, doneIn, groupsOf, nameOfStretch, timeOf, type DoneGroup, type Stretch } from './stretches.ts';

/** What was done in one stretch: first what others can see, and apart from that what only the user can. */
export function DonePage({ stretch: opened }: { stretch: Stretch }) {
  const now = useNow();
  const { done, problem } = useStore(allDone);
  useEngine((state) => state.summary); // It says where the stretches begin.
  const count = useStore(inbox, (all) => all.count);
  const stretch = asNow(opened, now);
  const all = doneIn(done ?? [], stretch);
  const forOthers = groupsOf(all.filter(isForOthers));
  const own = groupsOf(all.filter((one) => !isForOthers(one)));
  const first = forOthers[0] ?? own[0];
  return (
    <div className="col page">
      <div className="where-from">
        <div className="pagehead">
          <h2>{nameOfStretch(stretch, now)}</h2>
          <PauseButton />
        </div>
        <p className="dim">
          {dateOf(stretch)} · {count ? `${count} ${count === 1 ? 'thing still waits' : 'things still wait'} for you` : 'nothing waits for you'}
        </p>
      </div>
      {!done && problem && <Notice problem={problem} />}
      {done && !all.length && <p>Nothing was done in this time.</p>}
      {forOthers.length > 0 && (
        <section className="did" aria-label="Others can see this">
          <h3>Others can see this. It went out under your name</h3>
          {forOthers.map((group) => (
            <Group key={group.what} group={group} stretch={stretch} isFirst={group === first} />
          ))}
          <p className="dim">{NOT_ALL}</p>
        </section>
      )}
      {own.length > 0 && (
        <section className="did" aria-label="Only you can see this">
          <h3>Only you can see this</h3>
          {own.map((group) => (
            <Group key={group.what} group={group} stretch={stretch} isFirst={group === first} />
          ))}
        </section>
      )}
      {all.length > 0 && <p className="dim">Puffin keeps this for 30 days. What went to GitHub stays there.</p>}
    </div>
  );
}

const AT_ONCE = 50;

function Group({ group: { icon, text, all }, stretch, isFirst }: { group: DoneGroup; stretch: Stretch; isFirst: boolean }) {
  const [isOpen, setOpen] = useState(isFirst);
  const [most, setMost] = useState(AT_ONCE);
  return (
    <>
      <button type="button" className="rowbtn" data-steps aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name={icon} />
        <span>{text}</span>
        <Icon name="chevron_right" />
      </button>
      {isOpen && (
        <ul>
          {all.slice(0, most).map((one) => (
            <One key={one.id} one={one} stretch={stretch} />
          ))}
          {all.length > most && (
            <li>
              <button type="button" className="link" onClick={() => setMost(most + AT_ONCE)}>
                Show more
              </button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}

/** An approval and a merge say who decided. */
const BY: Record<Done['by'], string> = { itself: 'By itself', yes: 'After your yes', user: 'By you' };

function One({ one, stretch }: { one: Done; stretch: Stretch }) {
  const { what, by, project, chatId, source, about, url, commit, facts } = one;
  const hasChat = useEngine((state) => chatId !== null && state.chats.has(chatId));
  const address = url ?? source?.url;
  const name = source ? `${project?.name ?? source.repository} ${source.number}` : what === 'command' ? <code>{about && <Exact text={about} />}</code> : <bdi>{about ?? project?.name ?? 'Something'}</bdi>;
  const openIt = () => chatId && focusInside(openChat(chatId).id);
  return (
    <li>
      <div>
        {address ? (
          <button type="button" className="link" {...linkProps(address)}>
            {name}
          </button>
        ) : (
          name
        )}
        <small>
          {source && source.title !== nameOfSource(source) && (
            <>
              <bdi>“{source.title}”</bdi> ·{' '}
            </>
          )}
          {!source && about && project && `${project.name} · `}
          {(what === 'approve' || what === 'merge') && `${BY[by]} · `}
          {commit && (
            <>
              <code>{commit.slice(0, 7)}</code> ·{' '}
            </>
          )}
          <bdi>{facts.join(' ')}</bdi>{' '}
          {hasChat && (
            <button type="button" className="link" onClick={openIt}>
              Open the chat
            </button>
          )}
        </small>
      </div>
      <time dateTime={new Date(one.at).toISOString()}>{timeOf(one, stretch)}</time>
    </li>
  );
}
