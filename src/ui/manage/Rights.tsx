import { useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { choicesAfter, PRODUCT, rightsOf, type Manifest, type PluginProposal, type Problem, type RightLine } from '../../protocol/index.ts';
import { Exact, ReadAll } from '../chat/Exact.tsx';
import { useEngine } from '../client.ts';
import { FixedIcon } from '../components/Icon.tsx';
import { arrived } from '../lib/arrivals.ts';
import { showOver } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { listed, plural } from '../lib/text.ts';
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
            {rights.filter(({ isMarked }) => isMarked).map((one, index) => (
              <div key={`${one.id} ${index}`} className="marked">
                <Line line={one} />
              </div>
            ))}
            <h4>It may</h4>
            {rights.length ? (
              <ul>
                {rights.filter(({ isMarked }) => !isMarked).map((one, index) => (
                  <li key={`${one.id} ${index}`}>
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
          <Choices proposal={proposal} />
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

/** What the user chose for its tools was for what those could do then. */
export function Choices({ proposal: { manifest, before } }: { proposal: PluginProposal }) {
  const chosen = useEngine(({ plugins }) => plugins.find(({ id }) => id === manifest?.id)?.outside?.tools);
  if (!manifest || !before || !chosen) return null;
  const { back, stays } = choicesAfter(chosen, before, manifest);
  return (
    <>
      {back.length > 0 && <p className="why">You chose when agents ask for {listed(back.map((one) => `“${one}”`))}. That goes back to what the mode of the chat says, because the plugin changed.</p>}
      {stays.length > 0 && <p className="why">Agents go on using {listed(stays.map((one) => `“${one}”`))} without asking, as you chose. Its code can be different now.</p>}
    </>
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
  const Item = ['sends', 'keys', 'account'].includes(id) ? 'span' : 'code'; // Those are sentences.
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
