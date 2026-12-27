import { useEffect, useState } from 'react';
import type { DiffLine, WholeChange } from '../../../plugins/git/contract.ts';
import { toProblem, type Problem, type ReviewItem } from '../../../protocol/index.ts';
import { Exact } from '../../chat/Exact.tsx';
import { cx, plural } from '../../lib/text.ts';
import { naming } from './proposals.ts';
import { usePull } from './PullFacts.tsx';
import { link } from './repository.ts';

// The change of someone else, on the card where the user can say yes to it. It is there whole, or not at all.

interface Read {
  key: string;
  value?: WholeChange;
  problem?: Problem;
}

/** Undefined until the engine has read it. It is read again when something came after it. */
export function useWholeChange(item: ReviewItem, isAsked: boolean): Omit<Read, 'key'> | undefined {
  const pull = usePull(item.source.url, null, isAsked);
  const head = pull?.head;
  const key = JSON.stringify([item.id, item.commit, head, pull?.base]);
  const [read, setRead] = useState<Read | null>(null);
  const { id, chatId, turnId } = item;
  useEffect(() => {
    if (!isAsked) return;
    let isOld = false;
    link.call('readChange', naming({ id, chatId, turnId })).then(
      (value) => !isOld && setRead({ key, value }),
      (error: unknown) => !isOld && setRead({ key, problem: toProblem(error) }),
    );
    return () => void (isOld = true);
  }, [isAsked, key, id, chatId, turnId]);
  if (!isAsked || read?.key !== key) return undefined;
  // A yes is only for what the agent read, and that has to be what is shown.
  const isSame = read.value?.commit != null && read.value.commit === item.commit && (head === undefined || head === item.commit);
  return read.value?.files && !isSame ? { value: { ...read.value, files: null, not: 'moved' } } : read;
}

const CHANGES = { added: 'New file', changed: null, deleted: 'Deleted file' };
const SIGNS = { same: '', added: '+', removed: '−' };

/** All of it: nothing folds, and long lines wrap. */
export function AllOfIt({ files }: { files: NonNullable<WholeChange['files']> }) {
  const lines = files.flatMap(({ hunks }) => hunks.flat()).filter(({ kind }) => kind !== 'same').length;
  return (
    <section className="wholechange" aria-label="The whole change">
      <p className="dim">
        {plural(lines, 'line')} changed in {plural(files.length, 'file')}
      </p>
      {files.map(({ path, change, hunks }) => (
        <div key={path} className="onefile">
          <h4>
            <code>
              <Exact text={path} />
            </code>
            {CHANGES[change] && <small className="dim">{CHANGES[change]}</small>}
          </h4>
          {hunks.length === 0 && <p className="dim">This file is empty.</p>}
          {hunks.map((hunk, index) => (
            <div key={index} className="lines">
              {hunk.map((line, at) => (
                <Line key={at} line={line} />
              ))}
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

const BLANK_END = /[ \t]+$/;

function Line({ line: { kind, old, new: now, text, hasNoEnd } }: { line: DiffLine }) {
  // Blanks at the end can be all that changed.
  const blanks = kind === 'same' ? '' : (BLANK_END.exec(text)?.[0] ?? '');
  return (
    <>
      <div className={cx('ln', kind)}>
        <span className="no">{now ?? old}</span>
        <span className="sg">{SIGNS[kind]}</span>
        <code>
          <Exact text={blanks ? text.slice(0, -blanks.length) : text} />
          {blanks && <mark title="Spaces or tabs at the end of the line">{blanks.replaceAll(' ', '·').replaceAll('\t', '→')}</mark>}
        </code>
      </div>
      {hasNoEnd && <small className="dim noend">No line end after this line</small>}
    </>
  );
}
