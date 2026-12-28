import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { BranchesOf, Chat, ResultItem } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { arrived } from '../lib/arrivals.ts';
import { drawNow } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { listed } from '../lib/text.ts';
import { openMenu } from '../shell/state.ts';
import { typeBranch, typedBranches, useBranches } from './branches.ts';
import { accept, moveTo, naming, throwAway } from './results.ts';
import { waysFor, type Ways } from './ways.ts';

const IN_COPY = 'These changes are in a copy. Your project only changes when you accept them.';
const BESIDE = 'Your own branch and files stay as they are. From there it can become a pull request.';
const LOOK_FIRST = 'Nothing is accepted yet: you see the result there first.';

/** A name that is free now. Undefined until the engine said it, and empty when it cannot. */
function useSuggestion({ id, chatId, turnId, branch, repositories }: ResultItem, places: BranchesOf[] | null | undefined): string | undefined {
  const [name, setName] = useState<string>();
  const messages = repositories.map(({ message }) => message).join('\n');
  useEffect(() => {
    let isOver = false;
    const tell = (one: string) => !isOver && setName(one);
    request('suggestBranch', { chatId, turnId, itemId: id }).then(({ name }) => tell(name), () => tell(''));
    return () => {
      isOver = true;
    };
  }, [id, chatId, turnId, branch, messages, places]);
  return name;
}

/** Why this asks something, and the ways to accept, with the one first that fits where the work stands. */
export function AcceptWays({ item, chat, isReady, isWaiting }: { item: ResultItem; chat: Chat | undefined; /** Nothing goes on, and nothing is wrong. */ isReady: boolean; isWaiting: boolean }) {
  const places = useBranches(item.chatId, true);
  const suggested = useSuggestion(item, places);
  const typed = useStore(typedBranches, (all) => all[item.chatId]);
  const [text, setText] = useState<string | null>(null);
  /** The user chose a new branch where another way is the first one. */
  const [isAsked, setAsked] = useState(false);
  /** The branches without which the work cannot be where the user wanted it. */
  const [needs, setNeeds] = useState<string[]>([]);
  const more = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const isKnown = places !== undefined && suggested !== undefined;
  const ways = waysFor(item, chat, places ?? []);
  const { first, target, buildsOn, main, others, about } = ways;
  const isNaming = isAsked || first === 'new';
  const name = text ?? typed ?? suggested ?? '';

  // What one click does, but for what the user typed. When that changes under the pointer, a click that was meant for before does nothing.
  const does = isKnown ? JSON.stringify([isNaming, first, target, isNaming && text === null && name]) : null;
  const did = useRef<string>(null);
  useLayoutEffect(() => {
    if (does === null || did.current === does) return;
    if (did.current !== null) {
      row.current!.dataset.answers = '';
      arrived(row.current!);
    }
    did.current = does;
  }, [does]);

  if (!isKnown) return <div className="row end waits" />;

  const into = target ? `Accept into ${target}` : 'Accept';
  const move = async (branch: string | null) => {
    const missing = await moveTo(item, branch);
    if (missing) setNeeds(missing);
  };
  const askName = () => {
    setNeeds([]);
    setAsked(true);
  };
  const askWhich = (anchor: HTMLElement) =>
    openMenu(anchor, 'Another new branch', [
      { text: `Separate, from ${main ?? 'the default branch'}`, sub: `Without the commits of ${listed(buildsOn)}. ${LOOK_FIRST}`, icon: 'call_split', run: () => void move(null) },
      { text: `Builds on ${listed(buildsOn)}`, sub: 'The new branch has those commits too.', icon: 'account_tree', run: askName },
    ]);
  const askOther = (anchor: HTMLElement) =>
    openMenu(
      anchor,
      'Accept',
      buildsOn.length
        ? [
            ...others.map((one) => ({ text: `Put it on ${one}`, sub: LOOK_FIRST, icon: 'account_tree' as const, run: () => void move(one) })),
            { text: 'Another new branch', sub: `Separate, or one that builds on ${listed(buildsOn)}.`, icon: 'call_split', run: () => askWhich(anchor) },
          ]
        : [
            { text: into, sub: 'The changes come into your own branch, on this computer only.', icon: 'check', run: () => void accept(item) },
            { text: 'Accept into a new branch', sub: BESIDE, icon: 'call_split', run: askName },
          ],
    );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isNaming && name.trim() && !isWaiting) void accept(item, name.trim().replace(/\s+/g, '-'), buildsOn);
  };
  const close = () => {
    setAsked(false);
    drawNow();
    more.current?.focus();
  };
  const isOff = isWaiting || undefined;
  return (
    <form className="branchform" onSubmit={submit} onKeyDown={(event) => isAsked && event.key === 'Escape' && close()}>
      <p className="dim">{[IN_COPY, about].filter(Boolean).join(' ')}</p>
      {needs.length > 0 && !isNaming && (
        <p role="status">
          This work needs the commits of {listed(needs)}, so it cannot be separate. Nothing changed. It can go into a new branch that builds on {listed(needs)}.
        </p>
      )}
      {isNaming && (
        <>
          <Name key={String(isAsked)} name={name} isAsked={isAsked} isWaiting={isWaiting} onName={(next) => (setText(next), typeBranch(item.chatId, next))} />
          <p className="dim">
            {item.repositories.length > 1 && 'Each repository gets a branch with this name. '}
            {buildsOn.length > 0 && `It has the commits of ${listed(buildsOn)} too. `}
            {BESIDE}
          </p>
        </>
      )}
      <div ref={row} className="row end">
        <button type="button" className="text" aria-disabled={isOff} onClick={isAsked ? close : () => void throwAway(item)}>
          {isAsked ? 'Cancel' : 'Throw away'}
        </button>
        {first === 'new' && !isAsked && target && (
          <button type="button" className="tonal" aria-disabled={isOff} onClick={() => void accept(item)}>
            {into}
          </button>
        )}
        <Main {...{ ways, into, isNaming, isReady, isOff }} hasName={name.trim() !== ''} needs={needs} onInto={() => void accept(item)} onMain={() => void move(null)} onChoose={askWhich} onBuild={askName} />
        {first === 'into' && !isNaming && (
          <button ref={more} type="button" className="icon" aria-label="Another way to accept" data-tip="Another way to accept" aria-haspopup="menu" aria-disabled={isOff} onClick={(event) => !isWaiting && askOther(event.currentTarget)}>
            <Icon name="keyboard_arrow_down" />
          </button>
        )}
      </div>
    </form>
  );
}

function Main({ ways: { first, main }, into, isNaming, isReady, isOff, hasName, needs, onInto, onMain, onChoose, onBuild }: {
  ways: Ways;
  into: string;
  isNaming: boolean;
  isReady: boolean;
  isOff: true | undefined;
  hasName: boolean;
  needs: string[];
  onInto: () => void;
  onMain: () => void;
  onChoose: (anchor: HTMLElement) => void;
  onBuild: () => void;
}) {
  const className = isReady ? 'filled' : 'tonal';
  if (isNaming) {
    return (
      <button className={className} aria-disabled={isOff ?? (!hasName || undefined)}>
        Accept into a new branch
      </button>
    );
  }
  if (needs.length) {
    return (
      <button type="button" className={className} aria-disabled={isOff} onClick={onBuild}>
        Build on {listed(needs)}
      </button>
    );
  }
  if (first === 'choose') {
    return (
      <button type="button" className={className} aria-haspopup="menu" aria-disabled={isOff} onClick={(event) => !isOff && onChoose(event.currentTarget)}>
        Choose a new branch
      </button>
    );
  }
  return (
    <button type="button" className={className} aria-disabled={isOff} onClick={first === 'main' ? onMain : onInto}>
      {first === 'main' ? `Go on from ${main ?? 'the default branch'}` : into}
    </button>
  );
}

function Name({ name, isAsked, isWaiting, onName }: { name: string; isAsked: boolean; isWaiting: boolean; onName: (name: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isAsked) input.current?.select(); // So that typing replaces it.
  }, [isAsked]);
  return (
    <label>
      <span>New branch</span>
      <input ref={input} className="input" autoFocus={isAsked} spellCheck={false} autoComplete="off" readOnly={isWaiting} value={name} onFocus={(event) => event.target.select()} onChange={(event) => onName(event.target.value)} />
    </label>
  );
}
