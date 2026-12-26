import { useLayoutEffect, useRef, type SyntheticEvent } from 'react';
import { addsOf, PRODUCT, rightsOf, type Manifest, type PluginProposal, type Problem, type RightLine } from '../../protocol/index.ts';
import { Exact, ReadAll } from '../chat/Exact.tsx';
import { FixedIcon } from '../components/Icon.tsx';
import { enter } from '../lib/motion.ts';
import { doesMore, NOT_YET } from './manage.ts';

/** The window that asks whether a plugin may do what it wants. It has the look of an approval, which no theme reaches. */
export function Rights({ proposal, isKept, manifest, isBusy, problem, onYes, onClose }: { proposal: PluginProposal; isKept: boolean; manifest: Manifest; isBusy: boolean; problem: Problem | null; onYes: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const { before, origin, commit } = proposal;
  const rights = rightsOf(manifest, before);
  const adds = addsOf(manifest, before);

  useLayoutEffect(() => {
    const own = dialog.current!;
    own.showModal();
    no.current!.focus();
    enter(own, 'quick');
    return () => own.close(); // Gives the focus back.
  }, []);

  const cancel = (event: SyntheticEvent) => {
    event.preventDefault();
    onClose();
  };

  return (
    <dialog ref={dialog} className="approval rights" aria-labelledby="rights-title" onCancel={cancel} onClose={() => dialog.current?.open || onClose()}>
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
      <ReadAll label="What it may do, and what it adds">
        <div>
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
          <ul>
            {adds.map(({ kind, text, words, isNew }) => (
              <li key={`${kind} ${text}`}>
                <Exact text={text} /> {isNew && <mark>New</mark>}
                {words && (
                  <pre>
                    <Exact text={words} />
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      </ReadAll>
      {doesMore(manifest) && <p className="why">{NOT_YET}</p>}
      <p className="why">{before ? `Version ${before.version} stays, and you can go back to it.` : 'You can turn it off or remove it at any time.'}</p>
      {problem && (
        <p className="more" role="alert">
          {[problem.message, problem.fix].filter(Boolean).join(' ')}
        </p>
      )}
      <div className="answers">
        <button ref={no} type="button" onClick={onClose}>
          Not now
        </button>
        <button type="button" className="yes" aria-disabled={isBusy || undefined} onClick={() => isBusy || onYes()}>
          {isKept ? 'Change' : before ? 'Update' : 'Add'}
        </button>
      </div>
    </dialog>
  );
}

function Line({ line: { id, text, isNew, items } }: { line: RightLine }) {
  const Item = id === 'sends' ? 'span' : 'code'; // Those are sentences.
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
