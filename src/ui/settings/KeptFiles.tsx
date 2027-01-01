import { LOCAL } from '../components/Waits.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fileSize, toProblem, visible, type Kept, type Result } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { onBack, request } from '../client.ts';
import { day, listed, plural } from '../lib/text.ts';
import { useProblem } from '../lib/problems.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { say } from '../shell/state.ts';
import { showPlace, showWords } from '../shell/place.ts';

const FILES_NAMED = 3;

/** What it is, in words. */
function whatOf(one: Kept): string {
  const { kind, chatTitle } = one;
  const chat = chatTitle === null ? 'a chat' : `“${chatTitle}”`;
  switch (kind) {
    case 'replaced':
      return chatTitle === null ? 'Files that an Accept replaced' : `Files that Accept of ${chat} replaced`;
    case 'replaced-by-git':
      return one.fileCount === 0 && one.commits.length ? 'Commits that are on no branch any more' : 'Files that you discarded, or that a pull, another branch or going back replaced';
    case 'brought-back':
      return `What you changed in the copy of ${chat}, before it went back`;
    case 'removed-chat':
      return `The copy of ${chat}, which you removed`;
    case 'unused-copy':
      return `The copy of ${chat}, which lay still`;
    case 'repository':
      return `A broken git repository from the copy of ${chat}`;
    case 'removed-file':
      return 'What you removed in Puffin';
    case 'other':
      return chatTitle === null ? 'Something that Puffin took away' : `Something that Puffin took away, from ${chat}`;
  }
}

/** No date, because days on which Puffin is off do not count. */
const howLong = (daysLeft: number | null) => {
  if (daysLeft === null) return 'and it stays, because Puffin is not sure that it made this';
  return daysLeft > 0 ? `for ${plural(daysLeft, 'more day')} that you use Puffin` : 'and today is its last day';
};

const filesOf = ({ files, fileCount }: Kept) => {
  const named = files.slice(0, FILES_NAMED);
  return fileCount > named.length ? `${named.join(', ')} and ${plural(fileCount - named.length, 'more file')}` : listed(named);
};

/** What Puffin took away or replaced, and still has. */
export function KeptFiles() {
  const page = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<Result<'listKept'> | null>(null);
  const [problem, setProblem] = useProblem();
  const [asked, setAsked] = useState<Kept | null>(null);

  const look = useCallback(async () => {
    try {
      setList(await request('listKept', {}));
      setProblem(null);
    } catch (error) {
      setProblem(toProblem(error));
    }
  }, [setProblem]);

  useEffect(() => onBack(() => void look()), [look]);
  // Each time that it comes into view, because work in a chat adds to it.
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => entry?.isIntersecting && void look());
    watcher.observe(page.current!);
    return () => watcher.disconnect();
  }, [look]);

  const remove = async (one: Kept) => {
    setAsked(null);
    try {
      await request('deleteKept', { ids: [one.id] });
      say('Deleted');
      page.current?.focus({ preventScroll: true }); // The button goes away.
      await look();
    } catch (error) {
      setProblem(toProblem(error));
    }
  };

  return (
    <div ref={page} className="kept" tabIndex={-1}>
      <h2>Kept files</h2>
      <p className="dim">Puffin deletes nothing of yours at once. What it replaces or takes away stays here for 14 days that you use Puffin.{list && ` Your disk has ${fileSize(list.free)} free.`}</p>
      {problem && (
        <>
          <Notice problem={problem} />
          <button type="button" className="tonal" onClick={() => void look()}>
            Look again
          </button>
        </>
      )}
      {!list && !problem && <p role="status">Looking for what is kept</p>}
      {list?.kept.length === 0 && <p>Nothing is kept now.</p>}
      {list && list.kept.length > 0 && (
        <ul>
          {list.kept.map((one) => (
            <KeptRow key={one.id} one={one} onDelete={() => setAsked(one)} />
          ))}
        </ul>
      )}
      {asked && <Deletion one={asked} onClose={() => setAsked(null)} onDelete={() => void remove(asked)} />}
    </div>
  );
}

function KeptRow({ one, onDelete }: { one: Kept; onDelete: () => void }) {
  const { id, from, keptAt, daysLeft, place, files, commits, leftOut } = one;
  const facts = [
    `Kept on ${day(keptAt)}, ${howLong(daysLeft)}.`,
    `${fileSize(one.size)}${leftOut.length ? `, without ${listed(leftOut)}` : ''}.`,
  ];
  return (
    <li aria-labelledby={`kept-${id}`}>
      <div>
        <b id={`kept-${id}`}>{whatOf(one)}</b>
        <code>{visible(from)}</code>
        {files.length > 0 && <small>{visible(filesOf(one))}</small>}
        {commits.map((commit) => (
          <small key={commit.id}>
            Commit “{commit.title}”. To get it back: <code>git branch a-name {commit.id.slice(0, 10)}</code>
          </small>
        ))}
        <small className="dim">{facts.join(' ')}</small>
      </div>
      <div className="row">
        <button type="button" className="text" aria-describedby={`kept-${id}`} onClick={() => showPlace(place)}>
          {showWords()}
        </button>
        <button type="button" className="text" aria-describedby={`kept-${id}`} onClick={onDelete}>
          Delete
        </button>
      </div>
    </li>
  );
}

function Deletion({ one, onClose, onDelete }: { one: Kept; onClose: () => void; onDelete: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Confirm
      title="Delete this for good?"
      safe={cancel}
      onClose={onClose}
      buttons={
        <>
          <button {...LOCAL} type="button" className="text" ref={cancel} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="filled" onClick={onDelete}>
            Delete
          </button>
        </>
      }
    >
      <p>
        <b>{whatOf(one)}</b>
        {one.files.length > 0 && `: ${filesOf(one)}`}. You cannot get it back. At most {fileSize(one.size)} comes free.
      </p>
    </Confirm>
  );
}
