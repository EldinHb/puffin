import { useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { PRODUCT, rightsOf, type Manifest, type PluginProposal, type Problem, type RightLine } from '../../protocol/index.ts';
import { Exact, ReadAll } from '../chat/Exact.tsx';
import { FixedIcon } from '../components/Icon.tsx';
import { arrived } from '../lib/arrivals.ts';
import { showOver } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { plural } from '../lib/text.ts';
import { notUpdate } from './other.ts';
import { addedWords, type Added } from './words.ts';

/** The window that asks whether a plugin may do what it wants. It has the look of an approval, which no theme reaches. */
export function Rights({ proposal, other, isKept, manifest, isBusy, problem, onYes, onClose }: { proposal: PluginProposal; /** The plugin that this one could be taken for an update of. */ other: string | null; isKept: boolean; manifest: Manifest; isBusy: boolean; problem: Problem | null; onYes: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const { before, origin, commit } = proposal;
  const rights = rightsOf(manifest, before);
  const adds = useMemo(() => addedWords(manifest, before), [manifest, before]);
  const [opened, setOpened] = useState<ReadonlySet<Added>>(new Set());
  const list = useRef<HTMLUListElement>(null);
  const closed = adds.filter((one) => one.hasToOpen && !opened.has(one));

  useLayoutEffect(() => {
    const own = dialog.current!;
    const hide = showOver(own);
    no.current!.focus();
    arrived(own); // The second click of a double one can be on its yes.
    enter(own, 'quick');
    return hide;
  }, []);

  const cancel = (event: SyntheticEvent) => {
    event.preventDefault();
    onClose();
  };

  const yes = () => {
    if (closed.length) list.current!.querySelector<HTMLElement>('[data-unread]')!.focus(); // Which also brings it in view.
    else if (!isBusy) onYes();
  };

  return (
    <dialog ref={dialog} className="approval rights" aria-labelledby="rights-title" onCancel={cancel} onClose={() => dialog.current?.open || onClose()}>
      <ReadAll label="What it may do, and what it adds">
        <div>
          <p className="by">
            <FixedIcon name="shield" /> {PRODUCT} asks for your approval
          </p>
          <h3 id="rights-title">
            {isKept ? 'Change' : before ? 'Update' : 'Add'} “<Exact text={manifest.name} />”{before && <> to version <Exact text={manifest.version} /></>}?
          </h3>
          <p>
            From{' '}
            <code>
              <Exact text={origin.address} />
            </code>
            {origin.branch && (
              <>
                , branch <Exact text={origin.branch} />
              </>
            )}
            {commit && <>, commit {commit.slice(0, 10)}</>}
          </p>
          {other && (
            <p className="more">
              <Exact text={notUpdate(manifest.name, other)} />
            </p>
          )}
          <div className="well">
            {rights.filter(({ isMarked }) => isMarked).map((one) => (
              <div key={`${one.id} marked`} className="marked">
                <Line line={one} />
              </div>
            ))}
            <h4>It may</h4>
            {rights.length ? (
              <ul>
                {rights.filter(({ isMarked }) => !isMarked).map((one) => (
                  <li key={one.id}>
                    <Line line={one} />
                  </li>
                ))}
              </ul>
            ) : (
              <p>Nothing with your files, chats or the network. It asks for no rights.</p>
            )}
            <h4>It adds</h4>
            <ul ref={list}>
              {adds.map((one, index) => (
                <li key={index}>
                  <Exact text={one.text} /> {one.isNew && <mark>{one.isChanged ? 'Changed' : 'New'}</mark>}
                  <Words added={one} onOpened={() => setOpened((now) => new Set(now).add(one))} />
                </li>
              ))}
            </ul>
          </div>
          <p className="why">{before ? `Version ${before.version} stays, and you can go back to it.` : 'You can turn it off or remove it at any time.'}</p>
        </div>
      </ReadAll>
      {closed.length > 0 && (
        <p id="rights-read" className="more">
          Your agents will follow these texts. Open {closed.length === 1 ? 'the one that you did not open yet' : `the ${plural(closed.length, 'text')} that you did not open yet`}.
        </p>
      )}
      {problem && (
        <p className="more" role="alert">
          {[problem.message, problem.fix].filter(Boolean).join(' ')}
        </p>
      )}
      <div className="answers">
        <button ref={no} type="button" onClick={onClose}>
          Not now
        </button>
        <button type="button" className="yes" aria-disabled={isBusy || closed.length > 0 || undefined} aria-describedby={closed.length ? 'rights-read' : undefined} onClick={yes}>
          {isKept ? 'Change' : before ? 'Update' : 'Add'}
        </button>
      </div>
    </dialog>
  );
}

/** What agents will read of it, as plain text. A long one is folded, and says how long it is. */
function Words({ added: { text, words, isFolded, hasToOpen }, onOpened }: { added: Added; onOpened: () => void }) {
  const [isOpen, setOpen] = useState(!isFolded);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (!words) return null;
  const toggle = () => {
    setOpen(!isOpen);
    setWasOpen(true);
    onOpened();
  };
  return (
    <>
      {isFolded && (
        <button type="button" className="unfold" aria-expanded={isOpen} aria-label={`${isOpen ? 'Fold' : 'Read'}: ${text}`} data-unread={(hasToOpen && !wasOpen) || undefined} onClick={toggle}>
          {isOpen ? 'Fold it' : `Read it, ${plural(words.length, 'line')}`}
        </button>
      )}
      {isOpen && (
        <pre>
          {words.map((line, index) =>
            line.is === 'same' ? (
              <span key={index}>
                <Exact text={`${line.text}\n`} />
              </span>
            ) : line.is === 'new' ? (
              <ins key={index}>
                <Exact text={`${line.text}\n`} />
              </ins>
            ) : (
              <del key={index}>
                <Exact text={`${line.text}\n`} />
              </del>
            ),
          )}
        </pre>
      )}
    </>
  );
}

function Line({ line: { id, text, isNew, items } }: { line: RightLine }) {
  const Item = id === 'sends' || id === 'keys' ? 'span' : 'code'; // Those are sentences.
  return (
    <>
      {text}
      {items.length > 0 && ':'} {isNew && !items.length && <mark>New</mark>}
      {items.length > 0 && (
        <ul>
          {items.map((one) => (
            <li key={one.text}>
              <Item>
                <Exact text={one.text} />
              </Item>{' '}
              {one.isNew && <mark>New</mark>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
