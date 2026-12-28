import type { ReactNode } from 'react';
import { beforeInWords, type AnyPull, type Before } from '../../../plugins/git/contract.ts';
import { visible } from '../../../protocol/index.ts';
import { useAnswering } from '../../chat/answering.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { LongTheirs } from '../../components/Theirs.tsx';
import { holdFocus } from '../../lib/focus.ts';
import { plural } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { allPulls, takeBefore } from './all-pulls.ts';
import { nameOfAuthor } from './github.ts';
import { useCall } from './proposals.ts';

/** Whether an agent may work on what was there before agents were turned on. It stands beside what the pull request waits for. */
export function BeforeCard({ pull: { source, own }, before }: { pull: AnyPull; before: Before }) {
  const { url } = source;
  const { isInbox, give } = useAnswering();
  const { isBusy, problem } = useCall(url);
  const { comments, checks, from } = before;
  const them = comments + checks === 1 ? 'it' : 'them';
  const answer = async (button: HTMLElement, isYes: boolean) => {
    if (isInbox) return give('', () => takeBefore(url, isYes), isYes ? 'The agent works on it' : 'Left');
    const keep = holdFocus(button);
    if (await takeBefore(url, isYes)) keep();
  };
  return (
    <Entering as="section" kind="grow" className="card ask" id={`before ${url} ${from.map((one) => one.url).join(' ')} ${checks}`} label={beforeInWords(before)}>
      <h3>
        <Icon name="forum" />
        {beforeInWords(before)}
      </h3>
      <p>
        {comments ? (comments === 1 ? 'It was written' : 'They were written') : checks === 1 ? 'It failed' : 'They failed'} before you turned agents on here.
        {comments > 0 && checks > 0 && ` ${plural(checks, 'check')} failed before that too, and ${checks === 1 ? 'goes' : 'go'} with your answer.`}
      </p>
      {from.length > 0 && (
        <div className="sides">
          {from.map((one, at) => (
            <div key={`${one.url} ${at}`}>
              <span>
                <b>{nameOfAuthor({ ...one, isMine: false })}</b>
                {one.isRequest && ' asked for changes'}
              </span>
              {one.path && <code>{visible(one.path)}</code>}
              <LongTheirs text={one.text} />
              <button type="button" className="link" aria-label={`Open the comment of ${nameOfAuthor({ ...one, isMine: false })} on GitHub`} {...linkProps(one.url)}>
                Open on GitHub
              </button>
            </div>
          ))}
        </div>
      )}
      {comments > from.length && <p className="dim">And {comments - from.length} more on GitHub.</p>}
      {problem && isInbox && <Notice problem={problem} />}
      <div className="row">
        <button type="button" className="filled" aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void answer(currentTarget, true)}>
          Let the agent {comments ? 'work on' : 'fix'} {them}
        </button>
        <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void answer(currentTarget, false)}>
          Leave {them}
        </button>
      </div>
      <p className="dim">{own?.does === 'by-itself' ? 'It then pushes and answers without asking, as you chose.' : 'Nothing is pushed or answered before your yes.'}</p>
    </Entering>
  );
}

/** For the Inbox. */
export function BeforeOf({ url, otherwise }: { url: string; otherwise: ReactNode }) {
  const { value, state } = allPulls.use({});
  if (!value && state?.is !== 'refused') return null; // In a moment.
  const pull = value?.pulls.find(({ source }) => source.url === url);
  return pull?.before ? <BeforeCard pull={pull} before={pull.before} /> : otherwise;
}
