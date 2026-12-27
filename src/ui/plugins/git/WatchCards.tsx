import { useEffect, useState, type FormEvent } from 'react';
import { inWords } from '../../../plugins/git/pull-status.ts';
import { ProblemError, toProblem, type ClientState, type FailedCheck, type Item, type Problem, type ResultItem, type RoundItem, type WatchItem } from '../../../protocol/index.ts';
import { openChanges } from '../../changes/open.ts';
import { useAnswering, useTyped } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { money, raised } from '../../chat/limit.ts';
import { Markdown } from '../../chat/markdown/Markdown.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { Files, Tests } from '../../chat/Result.tsx';
import { totalUse } from '../../chat/turns.ts';
import { loadChat, useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { WorkingMark } from '../../components/Mark.tsx';
import { LongTheirs, Theirs } from '../../components/Theirs.tsx';
import { Words } from '../../components/Words.tsx';
import { focusInside } from '../../lib/focus.ts';
import { useProblem } from '../../lib/problems.ts';
import { useStore } from '../../lib/store.ts';
import { listed, plainOutput, plural } from '../../lib/text.ts';
import { withoutUnseen } from '../../lib/theirs.ts';
import { answerEdits, answerKey, answersLeft, answersOf, forgetAnswers, leaveAnswer } from './all-pulls.ts';
import { canRead, openSource } from './github.ts';
import { goesOut, type GoesOut } from './goes-out.ts';
import { KeyNotice } from './KeyNotice.tsx';
import { useCall } from './proposals.ts';
import { Link, Thread, type Remark } from './Thread.tsx';
import { answerWatch, type How } from './watching.ts';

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
  if (state === 'working') return `Working on ${comments.length ? plural(comments.length, 'comment') : 'a failed check'}`;
  if (state === 'sending') return 'Pushing and answering';
  if (state === 'ready') return 'Ready, and waits for your yes';
  const sent = answers.filter(({ url }) => url).length;
  const done = [pushed && 'Pushed', sent && `${pushed ? 'answered' : 'Answered'} ${plural(sent, 'comment')}`].filter(Boolean).join(' and ');
  if (state === 'stopped') return done ? `${done}, then stopped` : 'Stopped. Nothing was pushed or answered';
  return `${done || 'Finished'}${files.length ? '' : ', without a change'}`;
}

/** As they are on GitHub, or go there. */
const Answers = ({ round: { answers, comments } }: { round: RoundItem }) =>
  answers.map(({ commentId, text, url, isResolved }) => (
    <article key={commentId} className="said" aria-label="Answer under your name">
      <p className="dim">
        Answer to <b>{comments.find(({ id }) => id === commentId)?.author ?? 'a comment'}</b>
        {!url && ', not sent yet'}
        {isResolved && ', marked as solved'}. {url && <Link url={url}>Open</Link>}
      </p>
      <Markdown text={text} isStreaming={false} />
    </article>
  ));

function Change({ files, tests, result }: Pick<RoundItem, 'files' | 'tests'> & { result: ResultItem | undefined }) {
  return (
    <>
      {files.length > 0 && <Files files={files} {...(result && { onOpen: (path: string) => openChanges(result, result.repositories[0]?.repositoryId, path) })} />}
      {tests && <Tests tests={tests} />}
    </>
  );
}

/** One line for each time that an agent worked on comments. Opens to everything that went to GitHub. */
export function Round({ item, result }: { item: RoundItem; result: ResultItem | undefined }) {
  const [isOpen, setOpen] = useState(false);
  const { round, state, files, tests, pushed, askedAgain, checks } = item;
  if (state === 'working') return null; // The turn itself says so.
  return (
    <Entering as="div" kind="rise" className="msg round" id={`${item.id}-end`}>
      <div className="row">
        {state === 'sending' && <WorkingMark />}
        {state === 'done' && <Icon name="check_circle" filled className="good" />}
        {(state === 'stopped' || state === 'ready') && <Icon name="pause_circle" />}
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>
            Round {round}: {outcome(item)}
          </span>
        </button>
      </div>
      {isOpen && (
        <div className="round-body">
          <Change files={files} tests={tests} result={result} />
          {pushed && (
            <p className="dim">
              Pushed <code>{pushed.commit.slice(0, 7)}</code> to <code>{pushed.branch}</code>.
            </p>
          )}
          <Answers round={item} />
          {checks && <Checks checks={checks} />}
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
  const title = titleOf(item);
  if (item.state !== 'open') {
    return (
      <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
        <p className="dim">
          <Icon name="check" /> {title}. {item.state === 'done' ? 'You answered this.' : 'This needs no answer any more.'}
        </p>
      </Entering>
    );
  }
  if (item.why === 'ready') return <Ready item={item} title={title} />;
  if (item.why === 'left') return <Left item={item} title={title} />;
  return <Stopped item={item} title={title} />;
}

export const titleOf = ({ why, comments }: WatchItem) => (why === 'left' ? inWords({ is: 'left', who: authorsOf(comments) }) : TITLES[why]);
const authorsOf = (comments: FromOthers[]) => [...new Set(comments.map(({ author }) => author))];
const OFF = <p className="dim">The plugin Git is off. Turn it on under Plugins to go on with this.</p>;

/** Answers in the chat and in the Inbox. What went wrong stands in the card. */
function useAnswer(item: WatchItem) {
  const { isInbox, give } = useAnswering();
  return async (answer: Parameters<typeof answerWatch>[1], said: string) => {
    let works = false;
    const work = async () => (works = await answerWatch(item, answer)); // What went wrong stands in the card.
    await (isInbox ? give(item.chatId, work, said) : work());
    return works;
  };
}

const roundOf = (goes: GoesOut) => (goes.is === 'round' ? goes : undefined);

/** What goes out after a yes, with the whole chat behind it. Until it is here, no button of the card sends. */
function useGoesOut(item: WatchItem) {
  // Each part apart, or the card would draw again for every word that an agent writes somewhere.
  const of = (state: ClientState) => goesOut(item, (chatId) => state.chats.get(chatId));
  const is = useEngine((state) => of(state).is);
  const round = useEngine((state) => roundOf(of(state))?.round);
  const result = useEngine((state) => roundOf(of(state))?.result);
  const goes = round ? { is: 'round' as const, round, result } : { is: is as Exclude<typeof is, 'round'> };
  const mustLoad = useEngine((state) => state.connection === 'online') && goes.is === 'loading';
  const [wrong, setWrong] = useProblem();
  useEffect(() => {
    if (!mustLoad) return;
    loadChat(item.chatId).then(
      () => setWrong(null),
      (error: unknown) => setWrong(toProblem(error)),
    );
  }, [item.chatId, mustLoad, setWrong]);
  return { goes, wrong };
}

/** In the place of the buttons that send. */
function NotInView({ goes, wrong }: { goes: Pick<GoesOut, 'is'>; wrong: Problem | null }) {
  if (wrong) return <Notice problem={wrong} />;
  if (goes.is === 'loading') return <p className="dim" role="status">Loading…</p>;
  return goes.is === 'gone' && <p role="status">Puffin cannot show any more what would be sent, so it does not send it.</p>;
}

function Say({ item, label, placeholder }: { item: WatchItem; label: string; placeholder: string }) {
  const { hasKeys } = useAnswering();
  const [text, setText] = useTyped(item.id);
  return <input className="input" {...(hasKeys && { 'data-letter': 'R', 'aria-keyshortcuts': 'R' })} aria-label={label} placeholder={placeholder} value={text} onChange={(event) => setText(event.target.value)} />;
}

/** The change and the answers of a round, before any of it is sent. */
function Ready({ item, title }: { item: WatchItem; title: string }) {
  const { isBusy, problem } = useCall(item.id);
  const [text] = useTyped(item.id);
  const [wrongHere, setWrongHere] = useState<Problem | null>(null);
  const answer = useAnswer(item);
  const { goes, wrong: notHere } = useGoesOut(item);
  const edits = useStore(answerEdits, (all) => all);
  const left = useStore(answersLeft, (all) => all);
  const { files, tests, answers, comments } = goes.is === 'round' ? goes.round : { files: [], tests: null, answers: [], comments: [] };
  const isThere = goes.is === 'round';
  const count = answers.filter(({ commentId }) => !left.includes(answerKey(item.id, commentId))).length;
  const sends = [files.length > 0 && 'Push', count > 0 && `${files.length ? 'answer' : 'Answer'} ${plural(count, 'comment')}`].filter(Boolean).join(' and ') || 'Go on';
  const wantsMore = text.trim() !== '';
  const send = async (isMeant = false) => {
    if (goes.is !== 'round') return;
    setWrongHere(null);
    try {
      if (!wantsMore && !files.length && !count) throw new ProblemError('invalid', 'There is nothing to send.', 'Tick an answer, or choose Send nothing.');
      // With words for the agent it works again, and what it wrote now goes nowhere.
      if (await answer(wantsMore ? { goOn: true, text } : { goOn: true, sends: { commit: goes.round.commit ?? null, answers: answersOf(item.id, answers) }, isMeant }, wantsMore ? 'The agent works on it again' : 'Sent')) forgetAnswers(item.id);
    } catch (error) {
      setWrongHere(toProblem(error));
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isBusy && isThere) void send();
  };
  const wrong = wrongHere ?? problem;
  return (
    <Entering as="section" kind="grow" className="card ask watchcard" id={item.id} label={title}>
      <h3>
        <Icon name="merge" />
        {title}
      </h3>
      <p>
        <Words text={item.text} />
      </p>
      {isThere && <Change files={files} tests={tests} result={goes.result} />}
      {!canRead() ? (
        OFF
      ) : (
        <form onSubmit={submit}>
          {answers.map(({ commentId, text: own }) => {
            const to = comments.find(({ id }) => id === commentId);
            const name = `Answer to ${to?.author ?? 'a comment'}`;
            const key = answerKey(item.id, commentId);
            const isTicked = !left.includes(key);
            return (
              <div key={commentId} className="answer">
                <label className="tickline">
                  <input type="checkbox" aria-label={`Send the answer to ${to?.author ?? 'a comment'}`} checked={isTicked} disabled={isBusy} onChange={() => leaveAnswer(key, isTicked)} />
                  <b>{to?.author ?? 'A comment'}</b>
                </label>
                {to && <LongTheirs text={to.text} />}
                {isTicked && <textarea className="input" rows={2} aria-label={name} readOnly={isBusy} value={edits[key] ?? own} onChange={(event) => answerEdits.set((all) => ({ ...all, [key]: event.target.value }))} />}
              </div>
            );
          })}
          {isThere ? <Say item={item} label="What should be different" placeholder="Say what should be different, if you like" /> : <NotInView goes={goes} wrong={notHere} />}
          {wrong && <KeyNotice problem={wrong} onMeant={() => void send(true)} />}
          <div className="row">
            {isThere && (
              <button className="filled" aria-disabled={isBusy || undefined}>
                {wantsMore ? 'Work on it again' : sends}
              </button>
            )}
            {goes.is !== 'loading' && (
              <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void answer({ goOn: false }, 'Nothing was sent').then((works) => works && forgetAnswers(item.id))}>
                Send nothing
              </button>
            )}
          </div>
          <p className="dim">Nothing is sent before your yes.</p>
        </form>
      )}
    </Entering>
  );
}

/** After the last round: both sides, and who gives in. */
function Left({ item, title }: { item: WatchItem; title: string }) {
  const { isBusy, problem } = useCall(item.id);
  const [text] = useTyped(item.id);
  const answer = useAnswer(item);
  const { comments, threads = [], note, source } = item;
  const who = authorsOf(comments);
  const them = who.length ? listed(who) : 'them';
  const give = (how: How, said: string) => answer({ goOn: true, how, text }, said);
  const myself = async () => {
    if (await give('myself', 'You answer it yourself')) focusInside(openSource(source).id);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isBusy) void give('as-asked', 'The agent does what is asked');
  };
  return (
    <Entering as="section" kind="grow" className="card ask watchcard" id={item.id} label={title}>
      <h3>
        <Icon name="merge" />
        {title}
      </h3>
      <p>
        <Words text={item.text} />
      </p>
      <div className="sides">
        {comments.map(({ id, author, text: said }) => {
          const place = threads.find(({ order }) => order.includes(id));
          return (
            <div key={id}>
              <b>{author}</b>
              {place && <code>{place.line ? `${place.path}:${place.line}` : place.path}</code>}
              <LongTheirs text={said} />
            </div>
          );
        })}
        {note && (
          <div>
            <b>The agent</b>
            <LongTheirs text={note} />
          </div>
        )}
      </div>
      {!canRead() ? (
        OFF
      ) : (
        <form onSubmit={submit}>
          <Say item={item} label="What the agent should know" placeholder="Say how to go on, if you like" />
          {problem && <Notice problem={problem} />}
          <div className="row">
            <button className="filled" aria-disabled={isBusy || undefined}>
              Do what {who.length === 1 ? `${them} asks` : who.length ? `${them} ask` : 'they ask'}
            </button>
            <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void give('keep', 'The agent keeps it and says why')}>
              Keep it, and tell {them} why
            </button>
            <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void myself()}>
              I answer {them} myself
            </button>
          </div>
          <p className="dim">The agent then has three rounds again.</p>
        </form>
      )}
    </Entering>
  );
}

/** Checks that failed. Their names and what they said are words of others. */
const Checks = ({ checks }: { checks: FailedCheck[] }) =>
  checks.map(({ id, name, url, said }) => (
    <div key={id} className="check">
      <p>
        <Icon name="error" /> <Theirs text={name} /> {url && <Link url={url}>Open</Link>}
      </p>
      {said && (
        <pre tabIndex={0} role="group" aria-label="What the check said">
          {plainOutput(withoutUnseen(said))}
        </pre>
      )}
    </div>
  ));

function Stopped({ item, title }: { item: WatchItem; title: string }) {
  const { why, asksFor = [], checks = [] } = item;
  const { isBusy, problem } = useCall(item.id);
  const answer = useAnswer(item);
  const [text] = useTyped(item.id);
  const [open, setOpen] = useState<string[]>([]);
  const chat = useEngine((all) => all.chats.get(item.chatId));
  const { goes, wrong: notHere } = useGoesOut(item);
  const isThere = goes.is !== 'loading' && goes.is !== 'gone';
  // A no is about this point only. The chat of a watch is about nothing else, so there it ends the watch.
  const leaves = why === 'check' || !chat?.chat.byItself;
  const authors = authorsOf(item.comments);
  const isStranger = why === 'stranger';
  const limit = why === 'limit' && chat?.chat.limit != null ? raised({ limit: chat.chat.limit, used: totalUse(chat)?.dollars ?? 0 }) : undefined;
  // As it is shown above, so that a yes is never for something that changed since.
  const sends = goes.is === 'round' && { commit: goes.round.commit ?? null, answers: goes.round.answers.map(({ commentId, text }) => ({ commentId, text })) };
  const give = (goOn: boolean, also: string[] = []) => answer({ goOn, text, also, open, ...(goOn && sends && !text.trim() && { sends }), ...(goOn && limit !== undefined && { limit }) }, goOn ? 'It goes on' : leaves ? 'Left' : 'Stopped watching');
  const goOnText = limit !== undefined ? `Go on, up to ${money(limit)}` : open.length ? `Open ${open.length === 1 ? 'it' : open.length} and go on` : why === 'sensitive' && !text.trim() ? 'Send it as it is' : why === 'check' ? 'Work on it anyway' : 'Go on';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isBusy && isThere) void give(true, isStranger ? authors : []);
  };

  return (
    <Entering as="section" kind="grow" className="card ask watchcard" id={item.id} label={title}>
      <h3>
        <Icon name="visibility" />
        {title}
      </h3>
      <p>
        <Words text={item.text} />
      </p>
      <Checks checks={checks} />
      <Comments item={item} />
      {goes.is === 'round' && (
        <>
          <Change files={goes.round.files} tests={goes.round.tests} result={goes.result} />
          <Answers round={goes.round} />
        </>
      )}
      {item.note &&
        (why === 'tests-fail' ? (
          <pre tabIndex={0} role="group" aria-label="What the tests said">
            {plainOutput(item.note)}
          </pre>
        ) : (
          <div>
            <small className="dim">{why === 'unknown-send' ? 'The answer of which it is not sure' : 'The agent says'}</small>
            <Markdown text={item.note} isStreaming={false} />
          </div>
        ))}
      {!canRead() ? (
        OFF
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
          {!isThere && <NotInView goes={goes} wrong={notHere} />}
          {isThere && !WITHOUT_WORDS.includes(why) && <Say item={item} label="What the agent should know" placeholder="Say how to go on, if you like" />}
          {isStranger && <p className="dim">When you let it, later comments of {listed(authors)} on this pull request count too.</p>}
          {problem && <Notice problem={problem} />}
          <div className="row">
            {isThere && (
              <button className="filled" aria-disabled={isBusy || undefined}>
                {isStranger ? `Work on comments of ${listed(authors)}` : goOnText}
              </button>
            )}
            {goes.is !== 'loading' && (
              <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void give(isStranger)}>
                {isStranger ? 'Do nothing with it' : leaves ? 'Leave it' : 'Stop watching'}
              </button>
            )}
          </div>
        </form>
      )}
    </Entering>
  );
}
