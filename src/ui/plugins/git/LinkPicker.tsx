import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type SyntheticEvent } from 'react';
import type { CallResult } from '../../../plugin-api/index.ts';
import type { git } from '../../../plugins/git/contract.ts';
import { MOST_LINKS, toProblem, type Problem, type Source } from '../../../protocol/index.ts';
import { linksOf, nameOf, namesOf } from '../../chat/linked.ts';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { focusInside, showOver } from '../../lib/focus.ts';
import { enter } from '../../lib/motion.ts';
import { cx, when } from '../../lib/text.ts';
import { say } from '../../shell/state.ts';
import { Slow } from '../Refused.tsx';
import { learn, nameOfAuthor } from './github.ts';
import { changeLinks, choosing } from './linking.ts';
import { link } from './repository.ts';

type Found = CallResult<typeof git, 'find'>;

const TYPE_FOR = 300;
/** That the engine takes. */
const MOST_REPOSITORIES = 20;

/** Issues and pull requests to choose from, for a message. What is ticked stays while the user looks for more. */
export function LinkPicker({ tabId, draftKey, repositoryIds }: { tabId: string; draftKey: string; repositoryIds: string[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [there] = useState(() => linksOf(draftKey));
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<Source[]>([]);
  const [last, setLast] = useState<{ text: string; found: Found } | null>(null);
  const text = typed.trim();
  const isNow = last?.text === text;
  const isFull = there.length + picked.length >= MOST_LINKS;

  useLayoutEffect(() => {
    const own = dialog.current!;
    const hide = showOver(own);
    own.querySelector('input')!.focus();
    enter(own, 'quick');
    return hide;
  }, []);

  useEffect(() => {
    let isOld = false;
    const look = async () => {
      const refused = (problem: Problem): Found => ({ found: [], problem });
      const found = repositoryIds.length
        ? await link.call('find', { repositoryIds: repositoryIds.slice(0, MOST_REPOSITORIES), text }).catch((error: unknown) => refused(toProblem(error)))
        : refused({ code: 'invalid', message: 'Choose a folder first.', fix: 'The issues and pull requests of that project show up here then.' });
      if (!isOld) setLast({ text, found });
    };
    const timer = setTimeout(() => void look(), text ? TYPE_FOR : 0);
    return () => {
      isOld = true;
      clearTimeout(timer);
    };
  }, [text, repositoryIds]);

  const close = () => {
    choosing.set(null);
    focusInside(tabId);
  };
  const toggle = (source: Source) => setPicked((now) => (now.some(({ url }) => url === source.url) ? now.filter(({ url }) => url !== source.url) : isFull ? now : [...now, source]));
  const all = last?.found.found ?? [];
  const has = (list: Source[], { url }: Source) => list.some((one) => one.url === url);

  /** Enter after typing ticks the first one that is found, so that the user sees what a second Enter adds. */
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const isTyping = document.activeElement?.matches('input[type=text]');
    const first = all.find(({ source }) => !has(there, source))?.source;
    if (isTyping && (text || !picked.length)) {
      if (!isNow) return; // What stands there is for other words.
      if (first && !isFull && !has(picked, first)) return toggle(first);
    }
    if (picked.length) {
      picked.forEach(learn);
      changeLinks(draftKey, [...linksOf(draftKey), ...picked.filter((one) => !has(linksOf(draftKey), one))].slice(0, MOST_LINKS));
      say(`${nameOf(picked[0]!)}${picked.length > 1 ? ` and ${picked.length - 1} more` : ''} ${picked.length > 1 ? 'go' : 'goes'} with your message`);
      close();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const fields = [...dialog.current!.querySelectorAll('input')];
    fields[Math.min(fields.length - 1, Math.max(0, fields.indexOf(document.activeElement as HTMLInputElement) + step))]?.focus();
  };
  const cancel = (event: SyntheticEvent) => {
    event.preventDefault();
    close();
  };
  const isMixed = repositoryIds.length > 1;

  return (
    <dialog ref={dialog} className="palette linkpicker" aria-label="Add issues or pull requests" onKeyDown={onKeyDown} onCancel={cancel} onClose={() => dialog.current?.open || close()} onClick={(event) => event.target === dialog.current && close()}>
      <form onSubmit={submit}>
        <div className="pal-box">
          <Icon name="search" />
          <input type="text" aria-label="Find an issue or pull request" placeholder="Find by title, number or address" autoComplete="off" spellCheck={false} maxLength={300} value={typed} onChange={(event) => setTyped(event.target.value)} />
        </div>
        <div className={cx('pal-list', !isNow && last && 'older')} role="group" aria-label="Issues and pull requests" aria-busy={!isNow}>
          {last?.found.problem && <Notice problem={last.found.problem} />}
          {!last && <Slow text="Asking GitHub…" />}
          {last && !text && all.length > 0 && <h3>Open ones, changed last</h3>}
          {all.map(({ source, author, isMine, isOpen, updatedAt }) => {
            const isThere = has(there, source);
            const isPicked = has(picked, source);
            return (
              <label key={source.url} className={cx('linkrow', isPicked && 'on')}>
                <input type="checkbox" checked={isThere || isPicked} disabled={isThere || (isFull && !isPicked)} onChange={() => toggle(source)} />
                <Icon name={source.kind === 'issue' ? 'adjust' : 'merge'} />
                <span className="two">
                  <span>{source.title}</span>
                  <small className="dim">
                    {[`${nameOf(source)}${isMixed ? ` in ${source.repository.split('/').at(-1)}` : ''}`, isThere ? 'in your message already' : !isOpen && 'closed', `by ${nameOfAuthor({ author, isMine })}`, `changed ${when(updatedAt)}`].filter(Boolean).join(' · ')}
                  </small>
                </span>
              </label>
            );
          })}
          {isNow && !all.length && !last.found.problem && <p className="pal-none">{text ? 'Nothing found. A closed one shows up by its number or address.' : 'Nothing is open.'}</p>}
        </div>
        <div className="linkfoot">
          <p className="dim" role="status">
            {isFull ? `A message can have ${MOST_LINKS} links.` : picked.length ? `Chosen: ${namesOf(picked)}` : 'Your agent reads what you tick, with your message.'}
          </p>
          <button type="button" className="text" onClick={close}>
            Cancel
          </button>
          <button className="filled" aria-disabled={!picked.length || undefined}>
            {picked.length > 1 ? `Add ${picked.length} links` : 'Add link'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
