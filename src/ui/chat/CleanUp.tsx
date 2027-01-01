import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { visible, type Chat, type OldBranches } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { arrived } from '../lib/arrivals.ts';
import { drawNow, focusInside } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { dayAndTime, listed } from '../lib/text.ts';
import { canRead, openPull } from '../plugins/git/github.ts';
import { useCopy } from '../shell/copy.ts';
import { branchCount, canGo, chosenOf, isAllIn, keyOf, namesOf, notInMain, ownWords, PLACES, removeWords, rowKey, type Chosen, type OldBranch, type Place } from './clean-up.ts';
import { askToRemove, cancelRemove, cleaning, closeCleanUp, listsOf, load, loadAll, openCleanUp, remove, tickAll, toggleTick, wentTo, type Cleaning } from './cleaning.ts';
import { Notice } from './Notice.tsx';
import { nameOf } from './repositories.ts';
import { macName, theComputer } from '../lib/here.ts';

// Old branches go here, on this computer and on the remote.

export function CleanUp({ tabId, chat }: { tabId: string; chat: Chat }) {
  const state = useStore(cleaning, (all) => all[chat.id]);
  const button = useRef<HTMLButtonElement>(null);
  if (!chat.repositories.length) return null;
  if (!state?.isOpen) {
    return (
      <div className="sep">
        <button
          ref={button}
          type="button"
          className="tonal"
          onClick={() => {
            openCleanUp(chat.id);
            drawNow();
          }}
        >
          <Icon name="delete" />
          Clean up branches
        </button>
        <span className="dim">Remove old ones, here and on the remote</span>
      </div>
    );
  }
  const close = () => {
    closeCleanUp(chat.id);
    drawNow();
    button.current?.focus();
  };
  return <Part tabId={tabId} chat={chat} state={state} onClose={close} />;
}

function Part({ tabId, chat, state, onClose }: { tabId: string; chat: Chat; state: Cleaning; onClose: () => void }) {
  const part = useRef<HTMLElement>(null);
  const last = useRef<HTMLElement | null>(null);
  const ids = chat.repositories.map(({ repositoryId }) => repositoryId);
  const chosen = chosenOf(listsOf(ids, state), state.ticks);
  const { goTo } = state;
  const titleId = useId();

  // Shown again after another tab was: what it has can be old.
  useEffect(() => {
    if (!Object.values(cleaning.get()[chat.id]?.repositories ?? {}).some(({ isLoading }) => isLoading)) loadAll(chat.id);
  }, [chat.id]);

  const isOurs = () => document.activeElement === document.body || !!part.current?.contains(document.activeElement);

  useLayoutEffect(() => {
    if (goTo === null) return;
    if (goTo === 'heading') {
      // Opening the panel puts the focus at its top. The user can be typing somewhere else by now.
      if (isOurs() || part.current!.parentElement!.contains(document.activeElement)) part.current!.querySelector<HTMLElement>('h3')!.focus();
    } else if (isOurs()) {
      const row = part.current!.querySelector<HTMLElement>(`[data-old="${CSS.escape(rowKey(goTo.repositoryId, goTo.name))}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      (row?.querySelector<HTMLElement>('input:not(:disabled)') ?? row)?.focus({ preventScroll: true });
    }
    wentTo(chat.id);
  });
  // A row can leave the list, and a button its place, with the focus on it.
  useLayoutEffect(() => {
    const had = last.current;
    if (!had || (had.isConnected && !had.matches(':disabled')) || document.activeElement !== document.body) return;
    last.current = null;
    part.current!.querySelector<HTMLElement>('h3')!.focus({ preventScroll: true });
  });

  const cancel = () => {
    cancelRemove(chat.id);
    drawNow();
    part.current?.querySelector<HTMLElement>('[data-remove]')?.focus();
  };
  const ask = () => {
    askToRemove(chat.id);
    drawNow();
    part.current?.querySelector<HTMLElement>('[data-confirm]')?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (state.isConfirming) cancel();
    else onClose();
  };

  return (
    <section ref={part} className="clean" aria-labelledby={titleId} onKeyDown={onKeyDown} onFocus={(event) => (last.current = event.target)}>
      <div className="cleanhead">
        <h3 id={titleId} tabIndex={-1}>
          Clean up branches
        </h3>
        <button type="button" className="text" aria-label="Close clean up" onClick={onClose}>
          Close
        </button>
      </div>
      {ids.map((repositoryId) => (
        <Repository key={repositoryId} tabId={tabId} chatId={chat.id} repositoryId={repositoryId} state={state} />
      ))}
      {state.changed.length > 0 && (
        <p className="dim" role="status">
          {listed(state.changed.map(visible))} changed since you ticked {state.changed.length === 1 ? 'it, so that tick is' : 'them, so those ticks are'} gone.
        </p>
      )}
      {state.missing !== null && (
        <p className="dim" role="status">
          <bdi>{visible(state.missing)}</bdi> is not among the old branches that can go.
        </p>
      )}
      {state.isConfirming ? (
        <Confirm chosen={chosen} state={state} onCancel={cancel} onRemove={() => void remove(chat.id)} />
      ) : (
        ids.some((id) => state.repositories[id]?.list?.branches.length) && (
          <div className="cleanbar">
            <button type="button" className="filled" data-remove aria-disabled={!chosen.length || state.isRemoving || undefined} onClick={ask}>
              {removeWords(chosen)}
            </button>
            {!chosen.length && <span className="dim">Tick what can go.</span>}
          </div>
        )
      )}
    </section>
  );
}

function Repository({ tabId, chatId, repositoryId, state }: { tabId: string; chatId: string; repositoryId: string; state: Cleaning }) {
  const name = useEngine(() => nameOf(repositoryId));
  const { list, problem, isLoading } = state.repositories[repositoryId] ?? { problem: null, isLoading: true };
  const trunk = list?.trunk ? visible(list.trunk) : 'the default branch';
  const remote = list?.remote ? visible(list.remote.name) : null;
  const groups = [
    { title: `All of it is in ${trunk}`, branches: list?.branches.filter(isAllIn) ?? [], hasAll: true },
    { title: `Has commits that ${trunk} does not have`, branches: list?.branches.filter((one) => !isAllIn(one)) ?? [], hasAll: false },
  ];
  const kept = state.kept.filter((one) => one.repositoryId === repositoryId);
  // Why a branch did not go stays at it. When the branch is not listed any more, here.
  const unlisted = Object.entries(state.failed).filter(([, one]) => one.repositoryId === repositoryId && !list?.branches.some((branch) => branch.name === one.name));
  const why = problem ?? list?.problem;
  const retry = () => void load(chatId, repositoryId);

  return (
    <section className="cleanrepo" aria-label={name}>
      <div className="trunk">
        <Icon name="folder" />
        <b>{name}</b>
        {isLoading ? (
          <span className="dim" role="status">
            {remote || !list ? 'Asking the remote…' : 'Looking…'}
          </span>
        ) : (
          !why && (
            <button type="button" className="text" aria-label={`Look again at ${name}`} onClick={retry}>
              Look again
            </button>
          )
        )}
      </div>
      {why && (
        <div className="cleanproblem">
          <Notice problem={why} />
          {!!list?.branches.length && <p className="dim">You can still clean up on {theComputer()}.</p>}
          {!isLoading && (
            <button type="button" className="tonal" onClick={retry}>
              Try again
            </button>
          )}
        </div>
      )}
      {unlisted.map(([key, one]) => (
        <Notice key={key} problem={one.problem} />
      ))}
      {kept.length > 0 && (
        <div className="cleankept">
          <p>Puffin kept the commits of what you removed. To get a branch back:</p>
          {kept.flatMap((one) => one.commands.map((command) => <Command key={command} name={visible(one.name)} command={command} />))}
        </div>
      )}
      {list && !list.branches.length && !why && <p className="dim">No old branches to clean up.</p>}
      {list &&
        groups.map(
          ({ title, branches, hasAll }) =>
            branches.length > 0 && (
              <div key={title} className="oldgroup">
                <div className="cleanhead">
                  <h4>{title}</h4>
                  {hasAll && branches.some((branch) => PLACES.some((place) => canGo(branch, place) && !state.ticks[keyOf(repositoryId, branch.name, place)])) && (
                    <button type="button" className="text" aria-disabled={state.isRemoving || undefined} onClick={() => tickAll(chatId, list, branches)}>
                      Tick all of these
                    </button>
                  )}
                </div>
                <ul aria-label={title}>
                  {branches.map((branch) => (
                    <Row key={branch.name} tabId={tabId} chatId={chatId} list={list} branch={branch} state={state} trunk={trunk} />
                  ))}
                </ul>
              </div>
            ),
        )}
      {!!list?.more && (
        <p className="dim">
          {branchCount(list.more, 'more ')} {list.more === 1 ? 'is' : 'are'} not listed. Remove some, and the next ones show.
        </p>
      )}
    </section>
  );
}

const PULL_STATES = { open: 'open', merged: 'merged', closed: 'closed' } as const;

function Row({ tabId, chatId, list, branch, state, trunk }: { tabId: string; chatId: string; list: OldBranches; branch: OldBranch; state: Cleaning; trunk: string }) {
  const reasons = useId();
  const { name, last, pull } = branch;
  const remote = list.remote ? visible(list.remote.name) : 'the remote';
  const key = rowKey(list.repositoryId, name);
  const failed = state.failed[key];
  const own = ownWords(branch, trunk, remote);
  const places: Place[] = list.remote ? ['here', 'there'] : ['here'];
  const said = pull && `Pull request ${pull.number}, ${PULL_STATES[pull.state]}`;

  return (
    <li className="old" role="group" aria-label={visible(name)} tabIndex={-1} data-old={key}>
      <b>
        <bdi>{visible(name)}</bdi>
      </b>
      {last.at ? (
        <p>
          <bdi>{visible(last.title)}</bdi>{' '}
          <span className="dim">
            · {dayAndTime(last.at)} · by <bdi>{visible(last.by)}</bdi>
          </span>
        </p>
      ) : (
        // Its commit is only on the remote, so nothing about it is known here.
        <p className="dim">Its last commit is not on {theComputer()}, so its title, date and author are not known here.</p>
      )}
      {own && <p className="dim">{own}</p>}
      {pull &&
        (canRead() ? (
          <button type="button" className="text oldpull" onClick={() => focusInside(openPull(pull, tabId).id)}>
            <Icon name="merge" />
            {said}
          </button>
        ) : (
          <p className="dim">{said}</p>
        ))}
      <div className="wheres">
        {places.map((place) => {
          const label = place === 'here' ? `On ${theComputer()}` : `On ${remote}`;
          if (!branch[place]) {
            return (
              <span key={place} className="dim">
                Not {place === 'here' ? `on ${theComputer()}` : `on ${remote}`}
              </span>
            );
          }
          const stays = branch[place].stays;
          return (
            <label key={place} className={stays === null ? undefined : 'off'}>
              <input
                type="checkbox"
                checked={!!state.ticks[keyOf(list.repositoryId, name, place)]}
                disabled={stays !== null || state.isRemoving}
                aria-describedby={stays === null ? undefined : `${reasons}-${place}`}
                onChange={() => toggleTick(chatId, list, branch, place)}
              />
              {label}
            </label>
          );
        })}
      </div>
      {places.map(
        (place) =>
          branch[place]?.stays != null && (
            <p key={place} id={`${reasons}-${place}`} className="dim">
              Stays {place === 'here' ? (macName() ? `on ${macName()}` : 'here') : `on ${remote}`}: {visible(branch[place].stays)}
            </p>
          ),
      )}
      {failed && <Notice problem={failed.problem} />}
    </li>
  );
}

function Command({ name, command }: { name: string; command: string }) {
  const [isCopied, copy] = useCopy(command);
  return (
    <div className="row">
      <code>{visible(command)}</code>
      <button type="button" className="icon" aria-label={`Copy the command for ${name}`} data-tip={isCopied ? 'Copied' : 'Copy'} onClick={copy}>
        <Icon name={isCopied ? 'check' : 'content_copy'} />
      </button>
    </div>
  );
}

function Confirm({ chosen, state, onCancel, onRemove }: { chosen: Chosen[]; state: Cleaning; onCancel: () => void; onRemove: () => void }) {
  const row = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const says = JSON.stringify(chosen);
  // A click that was meant for what stood there before removes nothing.
  useLayoutEffect(() => void arrived(row.current!), [says]);
  const there = chosen.filter((one) => one.branches.some((branch) => branch.there));

  return (
    <section className="card cleanask" role="group" aria-labelledby={titleId} tabIndex={-1} data-confirm>
      <h4 id={titleId}>Remove these branches?</h4>
      {chosen.map(({ repositoryId, remote, branches }) => {
        const own = notInMain(branches);
        return (
          <div key={repositoryId}>
            <p>
              <b>{nameOf(repositoryId)}</b>
            </p>
            {PLACES.map(
              (place) =>
                branches.some((one) => one[place]) && (
                  <p key={place}>
                    {place === 'here' ? `On ${theComputer()}` : `On ${visible(remote)}`}: <bdi>{namesOf(branches, place)}</bdi>
                  </p>
                ),
            )}
            {own.length > 0 && (
              <p>
                The default branch does not have all commits of <bdi>{listed(own)}</bdi>. Puffin keeps them in this repository.
              </p>
            )}
          </div>
        );
      })}
      {there.length > 0 && <p>Others cannot use them on {new Set(there.map((one) => one.remote)).size === 1 ? visible(there[0]!.remote) : 'the remotes'} any more.</p>}
      {state.refused && <Notice problem={state.refused} />}
      <div ref={row} className="row" data-answers>
        <button type="button" className="filled" aria-disabled={state.isRemoving || undefined} onClick={() => !state.isRemoving && onRemove()}>
          {state.isRemoving ? 'Removing…' : removeWords(chosen)}
        </button>
        {!state.isRemoving && (
          <button type="button" className="text" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}
