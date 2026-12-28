import type { AnyPull, PullRequest } from '../../../plugins/git/contract.ts';
import { Delta } from '../../components/Delta.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { plural } from '../../lib/text.ts';
import { visible, type Source } from '../../../protocol/index.ts';
import { allPulls } from './all-pulls.ts';
import { canRead, nameOf, nameOfAuthor, pulls } from './github.ts';

// What is known of a pull request at a glance, the same wherever it is shown.

type Known = Omit<PullRequest, 'cannotWatch'> & Partial<Pick<AnyPull, 'lines' | 'files' | 'head'>>;

/** From the list of all, which also has its size, or else from that of its repository. */
export function usePull(url: string, repositoryId: string | null, follows = true): Known | undefined {
  const canFollow = follows && canRead();
  const any = allPulls.use({}, canFollow).value?.pulls.find(({ source }) => source.url === url);
  const own = pulls.use({ repositoryId: repositoryId ?? '' }, canFollow && !any && repositoryId !== null).value?.pulls.find(({ source }) => source.url === url);
  return any ?? own;
}

/** "Pull request 38 of noor". Without the name for as long as it is not known. */
export const titled = (source: Source, pull: Known | undefined) => (pull?.isMine ? `Your ${nameOf(source).toLowerCase()}` : `${nameOf(source)}${pull ? ` of ${nameOfAuthor(pull)}` : ''}`);

/** Which one it is. The title is of someone else, so it stands below that as a quotation. */
export const Which = ({ source, pull }: { source: Source; pull: Known | undefined }) => (
  <>
    <h2>{titled(source, pull)}</h2>
    <p className="quoted">
      <Theirs text={source.title} />
    </p>
    <p className="dim">In {source.repository}</p>
  </>
);

const REVIEWS: Record<PullRequest['review'], string | null> = { none: null, asked: 'A review is asked', approved: 'Approved', 'changes-asked': 'Changes are asked' };
const CHECKS: Record<PullRequest['checks'], string | null> = { none: null, running: 'Checks run now', passed: 'Checks passed', failed: 'Checks failed' };
const STATES: Record<PullRequest['state'], string | null> = { open: null, merged: 'Merged', closed: 'Closed' };

/** `commit` is the one that a review is about, when that is not simply the newest. */
export function Facts({ pull: { branch, base, isDraft, state, review, checks, openComments, isMine, lines, files, head }, commit = head }: { pull: Known; commit?: string | undefined }) {
  const facts = [STATES[state], isDraft && 'Draft', review === 'asked' && !isMine ? 'Your review is asked' : REVIEWS[review], CHECKS[checks], openComments > 0 && `${plural(openComments, 'open comment')}`].filter(Boolean);
  return (
    <p className="facts">
      <span>
        <code>{visible(branch)}</code> into <code>{visible(base)}</code>
      </span>
      {lines && files !== undefined && (
        <span>
          <Delta {...lines} /> in {plural(files, 'file')}
        </span>
      )}
      {facts.map((fact) => (
        <span key={String(fact)}>{fact}</span>
      ))}
      {commit && (
        <span>
          Commit <code>{commit.slice(0, 7)}</code>
        </span>
      )}
    </p>
  );
}
