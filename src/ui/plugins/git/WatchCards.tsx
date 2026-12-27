import { useState, type FormEvent } from 'react';
import type { Item, ResultItem, RoundItem, WatchItem } from '../../../protocol/index.ts';
import { openChanges } from '../../changes/open.ts';
import { useAnswering, useTyped } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { money, raised } from '../../chat/limit.ts';
import { Markdown } from '../../chat/markdown/Markdown.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { Files, Tests } from '../../chat/Result.tsx';
import { totalUse } from '../../chat/turns.ts';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { WorkingMark } from '../../components/Mark.tsx';
import { Words } from '../../components/Words.tsx';
import { listed, plainOutput, plural } from '../../lib/text.ts';
import { canRead } from './github.ts';
import { useCall } from './proposals.ts';
import { Link, Thread, type Remark } from './Thread.tsx';
import { answerWatch } from './watching.ts';

// The chat of a pull request that Puffin watches: what came in, what was done with it, and where it stopped.

type FromOthers = RoundItem['comments'][number];

/** Of someone else, so it looks like nothing that the user wrote. What is in one thread on GitHub is one here too. */
function Comments({ item: { comments, threads = [], source } }: { item: RoundItem | WatchItem }) {
  const shown = (one: FromOthers): Remark => ({ id: one.id, by: one.author, text: one.text, url: one.url });
  const drawn = new Set<string>();
  return comments.map((one) => {
    const thread = threads.find(({ order }) => order.includes(one.id));
    if (!thread) return <Thread key={one.id} path={null} line={null} said={[shown(one)]} more={0} url={source.url} />;
    if (drawn.has(thread.id)) return null;
    drawn.add(thread.id);
    const said = thread.order.flatMap((id): Remark[] => {
      const isNew = comments.find((it) => it.id === id);
      const before = thread.before.find((it) => it.id === id);
      return isNew ? [shown(isNew)] : before ? [{ id, by: before.isMine ? 'you' : before.author, text: before.text }] : [];
    });
    return <Thread key={thread.id} path={thread.path} line={thread.line} said={said} more={thread.more} url={source.url} />;
  });
}

/** What began this turn. Before the round is there, only the text for the agent is known. */
export function CameIn({ items }: { items: Item[] }) {
  const round = items.find((item) => item.kind === 'round');
  const text = items.find((item) => item.kind === 'text' && item.from === 'user');
  if (round) return <Comments item={round} />;
  return (
    text?.kind === 'text' &&
    text.text.trim() && (
      <article className="said" aria-label="From the pull request">
        <p className="dim">From the pull request</p>
        <p className="asis">{text.text}</p>
      </article>
    )
  );
}

function outcome({ state, comments, answers, pushed, files }: RoundItem): string {
  if (state === 'working') return `Working on ${plural(comments.length, 'comment')}`;
  if (state === 'sending') return 'Pushing and answering';
  const sent = answers.filter(({ url }) => url).length;
  const done = [pushed && 'Pushed', sent && `${pushed ? 'answered' : 'Answered'} ${plural(sent, 'comment')}`].filter(Boolean).join(' and ');
  if (state === 'stopped') return done ? `${done}, then stopped` : 'Stopped. Nothing was pushed or answered';
  return `${done || 'Finished'}${files.length ? '' : ', without a change'}`;
}

/** One line for each time that an agent worked on comments. Opens to everything that went to GitHub. */
export function Round({ item, result }: { item: RoundItem; result: ResultItem | undefined }) {
  const [isOpen, setOpen] = useState(false);
  const { round, state, comments, answers, files, tests, pushed, askedAgain } = item;
  if (state === 'working') return null; // The turn itself says so.
  return (
    <Entering as="div" kind="rise" className="msg round" id={`${item.id}-end`}>
      <div className="row">
        {state === 'sending' && <WorkingMark />}
        {state === 'done' && <Icon name="check_circle" filled className="good" />}
        {state === 'stopped' && <Icon name="pause_circle" />}
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>
            Round {round}: {outcome(item)}
          </span>
        </button>
      </div>
      {isOpen && (
        <div className="round-body">
          {files.length > 0 && <Files files={files} {...(result && { onOpen: (path: string) => openChanges(result, result.repositories[0]?.repositoryId, path) })} />}
          {tests && <Tests tests={tests} />}
          {pushed && (
            <p className="dim">
              Pushed <code>{pushed.commit.slice(0, 7)}</code> to <code>{pushed.branch}</code>.
            </p>
          )}
          {answers.map(({ commentId, text, url, isResolved }) => (
            <article key={commentId} className="said" aria-label="Answer under your name">
              <p className="dim">
                Answer to <b>{comments.find(({ id }) => id === commentId)?.author ?? 'a comment'}</b>
                {!url && ', not sent yet'}
                {isResolved && ', marked as solved'}. {url && <Link url={url}>Open</Link>}
              </p>
              <Markdown text={text} isStreaming={false} />
            </article>
          ))}
          {askedAgain.length > 0 && <p className="dim">Asked {listed(askedAgain)} to look again.</p>}
        </div>
      )}
    </Entering>
  );
}

const TITLES: Record<WatchItem['why'], string> = {
  disagrees: 'The agent does not agree',
  unclear: 'It is not clear how to go on',
  'too-much': 'A comment asks for more than this',
  stranger: 'A comment of someone else',
  'tests-fail': 'The tests fail',
  clash: 'The branch changed meanwhile',
  sensitive: 'Look at this before it is sent',
  rounds: 'There are new comments',
  limit: 'Stopped at the limit',
  'signed-out': 'Nobody is signed in to the agent',
  'unknown-send': 'It is not sure that this was sent',
  ready: 'Ready to push and answer',
  left: 'One point is left',
  check: 'This check fails without your change too',
};
/** On these words for the agent would go nowhere, or solve nothing. */
const WITHOUT_WORDS: WatchItem['why'][] = ['stranger', 'unknown-send', 'signed-out'];

export function WatchCard({ item }: { item: WatchItem }) {
  const { why, state, asksFor = [] } = item;
  const { isBusy, problem } = useCall(item.id);
  const { isInbox, give: carryOut } = useAnswering();
  const [text, setText] = useTyped(item.id);
  const [open, setOpen] = useState<string[]>([]);
  const chat = useEngine((all) => all.chats.get(item.chatId));
  const authors = [...new Set(item.comments.map(({ author }) => author))];

  if (state !== 'open') {
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        <p className="dim">
          <Icon name="check" /> {TITLES[why]}. {state === 'done' ? 'You answered this.' : 'This needs no answer any more.'}
        </p>
      </Entering>
    );
  }
  const isStranger = why === 'stranger';
  const limit = why === 'limit' && chat?.chat.limit != null ? raised({ limit: chat.chat.limit, used: totalUse(chat)?.dollars ?? 0 }) : undefined;
  const give = async (goOn: boolean, also: string[] = []) => {
    const works = await answerWatch(item, { goOn, text, also, open, ...(goOn && limit !== undefined && { limit }) }); // What went wrong stands in the card.
    if (works && isInbox) await carryOut(item.chatId, () => Promise.resolve(), goOn ? 'It goes on' : 'Stopped watching');
  };
  const goOnText = limit !== undefined ? `Go on, up to ${money(limit)}` : open.length ? `Open ${open.length === 1 ? 'it' : open.length} and go on` : why === 'sensitive' && !text.trim() ? 'Send it as it is' : 'Go on';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isBusy) void give(true, isStranger ? authors : []);
  };

  return (
    <Entering as="section" kind="grow" className="card ask watchcard" id={item.id} label={TITLES[why]}>
      <h3>
        <Icon name="visibility" />
        {TITLES[why]}
      </h3>
      <p>
        <Words text={item.text} />
      </p>
      <Comments item={item} />
      {item.note &&
        (why === 'tests-fail' ? (
          <pre tabIndex={0} role="group" aria-label="What the tests said">
            {plainOutput(item.note)}
          </pre>
        ) : (
          <div>
            <small className="dim">The agent says</small>
            <Markdown text={item.note} isStreaming={false} />
          </div>
        ))}
      {!canRead() ? (
        <p className="dim">The plugin Git is off. Turn it on under Plugins to go on with this.</p>
      ) : (
        <form onSubmit={submit}>
          {asksFor.length > 0 && (
            <fieldset>
              <legend>What do you want to open? It can end up in the pull request.</legend>
              {asksFor.map((place) => (
                <label key={place} className="tickline">
                  <input type="checkbox" checked={open.includes(place)} onChange={() => setOpen((all) => (all.includes(place) ? all.filter((one) => one !== place) : [...all, place]))} />
                  <code>{place}</code>
                </label>
              ))}
            </fieldset>
          )}
          {!WITHOUT_WORDS.includes(why) && <input className="input" {...(isInbox && { 'data-letter': 'R', 'aria-keyshortcuts': 'R' })} aria-label="What the agent should know" placeholder="Say how to go on, if you like" value={text} onChange={(event) => setText(event.target.value)} />}
          {isStranger && <p className="dim">When you let it, later comments of {listed(authors)} on this pull request count too.</p>}
          {problem && <Notice problem={problem} />}
          <div className="row">
            <button className="filled" aria-disabled={isBusy || undefined}>
              {isStranger ? `Work on comments of ${listed(authors)}` : goOnText}
            </button>
            <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void give(isStranger)}>
              {isStranger ? 'Do nothing with it' : 'Stop watching'}
            </button>
          </div>
        </form>
      )}
    </Entering>
  );
}
