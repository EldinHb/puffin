import { useId, useRef, useState } from 'react';
import type { BranchesOf, ResultItem } from '../../../protocol/index.ts';
import { lookAtBranches, useBranches } from '../../chat/branches.ts';
import { nameOf } from '../../chat/repositories.ts';
import { Icon } from '../../components/Icon.tsx';
import { plural } from '../../lib/text.ts';
import { Confirm } from '../../shell/Confirm.tsx';
import { say } from '../../shell/state.ts';
import { canRead } from './github.ts';
import { KeyNotice } from './KeyNotice.tsx';
import { act, useCall } from './proposals.ts';
import { link } from './repository.ts';

type Branch = BranchesOf['branches'][number];
export type ToPush = Required<Pick<Branch, 'pull' | 'toPush'>>;

/** Sends what the user saw, and nothing else. False when it did not work. */
export function usePush(at: { chatId: string; repositoryId: string; branch: string }, commit: string | undefined, name: string) {
  const { chatId, repositoryId, branch } = at;
  const key = `push:${chatId}:${repositoryId}:${branch}:${commit}`;
  const { isBusy, problem } = useCall(key);
  const push = async ({ pull, toPush }: ToPush, isMeant = false) => {
    const works = await act(key, () => link.call('pushToPull', { chatId, repositoryId, ...(toPush.result ?? { branch }), url: pull.url, commit: toPush.commit, count: toPush.count, isMeant }));
    if (works) say(`Pushed to ${name}`);
    void lookAtBranches(chatId);
    return works;
  };
  return { isBusy, problem, push };
}

/** The first lines of what goes along. */
export const Subjects = ({ toPush: { count, subjects } }: Pick<ToPush, 'toPush'>) => (
  <>
    {subjects.map((subject, at) => (
      <li key={at}>
        <span className="dot" />
        <span>{subject}</span>
      </li>
    ))}
    {count > subjects.length && <li className="dim">And {count - subjects.length} more</li>}
  </>
);

/** The pull request on GitHub does not have what was accepted into its branch. Only for the newest result, because that commit has the earlier ones too. */
export function PushToPull({ item }: { item: ResultItem }) {
  const places = useBranches(item.chatId, true, true);
  if (!canRead()) return null;
  return item.repositories.map(({ repositoryId, accepted }) => {
    const { pull, toPush } = places?.find((one) => one.repositoryId === repositoryId)?.branches.find(({ name }) => name === accepted?.branch) ?? {};
    if (!pull || pull.state !== 'open' || !toPush || toPush.commit !== accepted?.commit || !toPush.result) return null;
    return <One key={repositoryId} item={item} repositoryId={repositoryId} of={item.repositories.length > 1 ? nameOf(repositoryId) : null} name={accepted.branch} branch={{ pull, toPush }} />;
  });
}

function One({ item, repositoryId, of, name: branch, branch: { pull, toPush } }: { item: ResultItem; repositoryId: string; of: string | null; name: string; branch: ToPush }) {
  const name = `pull request ${pull.number}${of ? ` of ${of}` : ''}`;
  const { isBusy, problem, push: send } = usePush({ chatId: item.chatId, repositoryId, branch }, toPush.commit, name);
  /** What the user is asked about, as it was when they clicked. */
  const [asked, setAsked] = useState<ToPush | null>(null);
  const [isPushed, setPushed] = useState(false);
  if (isPushed) return <p className="dim">Pushed to {name}.</p>;
  const push = async (branch: ToPush, isMeant?: boolean) => {
    setAsked(null);
    if (await send(branch, isMeant)) setPushed(true);
  };
  return (
    <>
      <p>Nothing is on GitHub yet: {name} does not have this.</p>
      <div className="row">
        <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => !isBusy && setAsked({ pull, toPush })}>
          <Icon name="arrow_upward" />
          {isBusy ? 'Pushing…' : `Push it to ${name}`}
        </button>
      </div>
      {problem && <KeyNotice problem={problem} onMeant={() => void push({ pull, toPush }, true)} />}
      {asked && <AskPush name={name} branch={asked} onClose={() => setAsked(null)} onPush={() => void push(asked)} />}
    </>
  );
}

/** Says exactly what goes along. The user can have made some of the commits. */
function AskPush({ name, branch: { toPush }, onClose, onPush }: { name: string; branch: ToPush; onClose: () => void; onPush: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <Confirm
      title={`Push ${plural(toPush.count, 'commit')} to ${name}?`}
      safe={cancel}
      onClose={onClose}
      buttons={
        <>
          <button ref={cancel} type="button" className="text" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="filled" onClick={onPush}>
            Push
          </button>
        </>
      }
    >
      <p id={id}>Everybody who can see the pull request sees these.</p>
      <ul className="log pushed" tabIndex={0} aria-labelledby={id}>
        <Subjects toPush={toPush} />
      </ul>
    </Confirm>
  );
}
