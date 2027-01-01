import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { visible, type BranchesOf, type Chat, type ResultItem } from '../../protocol/index.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { arrived } from '../lib/arrivals.ts';
import { drawNow } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { listed } from '../lib/text.ts';
import { openMenu } from '../shell/state.ts';
import { BranchName } from './BranchName.tsx';
import { namingIn, typeBranch, typedBranches, useBranches } from './branches.ts';
import { accept, moveTo, throwAway } from './results.ts';
import { waysFor, type Ways } from './ways.ts';
import { theComputer } from '../lib/here.ts';

const IN_COPY = 'These changes are in a copy. Your project only changes when you accept them.';
const BESIDE = 'Your own branch and files stay as they are. From there it can become a pull request.';
const LOOK_FIRST = 'Nothing is accepted yet: you see the result there first.';

/** A name that is free now. Undefined until the engine said it, and empty when it cannot. While Accept is on its way with a name, that one stays. */
function useSuggestion({ id, chatId, turnId, branch, repositories }: ResultItem, places: BranchesOf[] | null | undefined, isWaiting: boolean): string | undefined {
  const [name, setName] = useState<string>();
  // Another chat can take the name.
  const made = useEngine(({ chats }) =>
    [...chats.values()].flatMap(({ chat }) => chat.repositories.flatMap((one) => (repositories.some(({ repositoryId }) => repositoryId === one.repositoryId) ? (one.branches ?? []).map((branch) => branch.name) : []))).join('\n'),
  );
  const messages = repositories.map(({ message }) => message).join('\n');
  useEffect(() => {
    if (isWaiting) return;
    let isOver = false;
    const tell = (one: string) => !isOver && setName(one);
    const ask = () => void request('suggestBranch', { chatId, turnId, itemId: id }).then(({ name }) => tell(name), () => tell(''));
    ask();
    window.addEventListener('focus', ask); // And so can the user, in another program.
    return () => {
      isOver = true;
      window.removeEventListener('focus', ask);
    };
  }, [id, chatId, turnId, branch, messages, places, made, isWaiting]);
  return name;
}

/** Why this asks something, and the ways to accept, with the one first that fits where the work stands. */
export function AcceptWays({ item, chat, isReady, isWaiting }: { item: ResultItem; chat: Chat | undefined; /** Nothing goes on, and nothing is wrong. */ isReady: boolean; isWaiting: boolean }) {
  const places = useBranches(item.chatId, true, true);
  const suggested = useSuggestion(item, places, isWaiting);
  const typed = useStore(typedBranches, (all) => all[item.chatId]);
  const [text, setText] = useState<string | null>(null);
  /** The user chose a new branch where another way is the first one. */
  const isAsked = useStore(namingIn, (chatId) => chatId === item.chatId);
  const setAsked = (is: boolean) => namingIn.set(is ? item.chatId : null);
  useEffect(() => () => namingIn.set((now) => (now === item.chatId ? null : now)), [item.chatId]);
  /** The branches without which the work cannot be where the user wanted it. */
  const [needs, setNeeds] = useState<string[]>([]);
  const more = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const isKnown = places !== undefined && suggested !== undefined;
  const ways = waysFor(item, chat, places ?? []);
  const { first, target, buildsOn, main, others, about } = ways;
  const below = listed(buildsOn.map(visible));
  const isNaming = isAsked || first === 'new';
  const name = text ?? typed ?? suggested ?? '';

  // What one click does. When that changes under the pointer, a click that was meant for before does nothing. What the user typed is no surprise.
  const does = isKnown ? JSON.stringify([isNaming, first, target, needs]) : null;
  const filledIn = isKnown && isNaming && text === null ? name : null;
  const did = useRef<{ does: string; filledIn: string | null }>(null);
  useLayoutEffect(() => {
    if (does === null) return;
    const before = did.current;
    did.current = { does, filledIn };
    if (!before || (before.does === does && (before.filledIn === null || filledIn === null || before.filledIn === filledIn))) return;
    row.current!.dataset.answers = '';
    arrived(row.current!);
  }, [does, filledIn]);

  if (!isKnown) return <div className="row end waits" />;

  const into = target ? `Accept into ${visible(target)}` : 'Accept';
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
      { text: `Separate, from ${visible(main ?? 'the default branch')}`, sub: `Without the commits of ${below}. ${LOOK_FIRST}`, icon: 'call_split', run: () => void move(null) },
      { text: `Builds on ${below}`, sub: 'The new branch has those commits too.', icon: 'account_tree', run: askName },
    ]);
  const askOther = (anchor: HTMLElement) =>
    openMenu(
      anchor,
      'Accept',
      buildsOn.length
        ? [
            ...others.map((one) => ({ text: `Put it on ${visible(one)}`, sub: LOOK_FIRST, icon: 'account_tree' as const, run: () => void move(one) })),
            { text: 'Another new branch', sub: `Separate, or one that builds on ${below}.`, icon: 'call_split', run: () => askWhich(anchor) },
          ]
        : [
            { text: into, sub: `The changes come into your own branch, on ${theComputer()} only.`, icon: 'check', run: () => void accept(item) },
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
          This work needs the commits of {listed(needs.map(visible))}, so it cannot be separate. Nothing changed. It can go into a new branch that builds on {listed(needs.map(visible))}.
        </p>
      )}
      {isNaming && (
        <>
          <Name key={String(isAsked)} name={name} isAsked={isAsked} isWaiting={isWaiting} onName={(next) => (setText(next), typeBranch(item.chatId, next))} />
          <p className="dim">
            {item.repositories.length > 1 && 'Each repository gets a branch with this name. '}
            {buildsOn.length > 0 && `It has the commits of ${below} too. `}
            {BESIDE}
          </p>
        </>
      )}
      <div ref={row} className="row end">
        <button type="button" className="text" aria-disabled={isOff} onClick={isAsked ? close : () => void throwAway(item)}>
          {isAsked ? 'Cancel' : 'Throw away'}
        </button>
        {first === 'new' && !isAsked && target && (
          <button type="button" className="tonal" aria-disabled={isOff} aria-label={into} onClick={() => void accept(item)}>
            <Into target={target} />
          </button>
        )}
        <span className="mainway">
          <Main {...{ ways, isNaming, isReady, isOff }} hasName={name.trim() !== ''} needs={needs} onInto={() => void accept(item)} onMain={() => void move(null)} onChoose={askWhich} onBuild={askName} />
          {first === 'into' && !isNaming && (
            <button ref={more} type="button" className="icon" data-steps aria-label="Another way to accept" data-tip="Another way to accept" aria-haspopup="menu" aria-disabled={isOff} onClick={(event) => !isWaiting && askOther(event.currentTarget)}>
              <Icon name="keyboard_arrow_down" />
            </button>
          )}
        </span>
      </div>
    </form>
  );
}

function Main({ ways: { first, main, target }, isNaming, isReady, isOff, hasName, needs, onInto, onMain, onChoose, onBuild }: {
  ways: Ways;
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
  // Each is an element of its own. A button that a click turns into the one that sends the form would send it with that same click.
  if (isNaming) {
    return (
      <button key="name" className={className} aria-disabled={isOff ?? (!hasName || undefined)}>
        Accept into a new branch
      </button>
    );
  }
  if (needs.length) {
    return (
      <button key="build" type="button" className={className} aria-disabled={isOff} onClick={onBuild}>
        Build on {listed(needs.map(visible))}
      </button>
    );
  }
  if (first === 'choose') {
    return (
      <button key="choose" type="button" className={className} aria-haspopup="menu" aria-disabled={isOff} onClick={(event) => !isOff && onChoose(event.currentTarget)}>
        Choose a new branch
      </button>
    );
  }
  return (
    <button key={first} type="button" className={className} aria-disabled={isOff} aria-label={first === 'into' && target ? `Accept into ${visible(target)}` : undefined} onClick={first === 'main' ? onMain : onInto}>
      {first === 'main' ? `Go on from ${visible(main ?? 'the default branch')}` : <Into target={target} />}
    </button>
  );
}

/** The name gives way before the words do. */
const Into = ({ target }: { target: string | null }) =>
  target ? (
    <>
      Accept into <BranchName name={target} />
    </>
  ) : (
    'Accept'
  );

function Name({ name, isAsked, isWaiting, onName }: { name: string; isAsked: boolean; isWaiting: boolean; onName: (name: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isAsked) input.current?.select(); // So that typing replaces it.
  }, [isAsked]);
  const typed = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Another suggestion came while the user is in here. As when they came in, typing replaces it.
    if (typed.current !== name && document.activeElement === input.current) input.current!.select();
  }, [name]);
  return (
    <label>
      <span>New branch</span>
      <input ref={input} className="input" autoFocus={isAsked} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" readOnly={isWaiting} value={name} onFocus={(event) => event.target.select()} onChange={(event) => onName((typed.current = event.target.value))} />
    </label>
  );
}
