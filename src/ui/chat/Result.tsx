import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { isUnhurried, resultStatus, type ChangedFile, type ChangedRepository, type Problem, type ResultItem, type StatusIcon, type TestRun } from '../../protocol/index.ts';
import { openChanges } from '../changes/open.ts';
import { useEngine } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { Icon } from '../components/Icon.tsx';
import { WorkingMark } from '../components/Mark.tsx';
import { Words } from '../components/Words.tsx';
import { useSaidOnce } from '../lib/once.ts';
import { drawNow } from '../lib/focus.ts';
import { placeOf } from '../lib/places.ts';
import { useStore } from '../lib/store.ts';
import { canRunText, listed, plainOutput, plural } from '../lib/text.ts';
import { canRead, useIsOnGitHub } from '../plugins/git/github.ts';
import { draftPulls, useCall } from '../plugins/git/proposals.ts';
import { PluginLines } from '../plugins/outside/slots.tsx';
import { openRepositorySettings } from '../settings/open.ts';
import { openMenu } from '../shell/state.ts';
import { CommitMessage } from './CommitMessage.tsx';
import { openPreview, studioOf } from '../studio/studio.ts';
import { useMade } from '../team/follow.ts';
import { notDone, redBefore, teamNotes } from '../team/notes.ts';
import { typeBranch } from './branches.ts';
import { Entering } from './Entering.tsx';
import { messageGroups } from './messages.ts';
import { notesOn, withoutTests } from './notes.ts';
import { Notice } from './Notice.tsx';
import { nameOf } from './repositories.ts';
import { accept, bringBack, dealings, lookAgain, nameForBranch, solve, targetOf, throwAway } from './results.ts';
import { Saved } from './Saved.tsx';
import { isAtWork } from './turns.ts';

/** What the agent chose by itself while its questions are open. A yes to the work is one to that. */
export function StillOpen({ item: { chatId } }: { item: ResultItem }) {
  // As one text, so that nothing is drawn again while an agent streams.
  const open = useEngine((state) => JSON.stringify(state.chats.get(chatId)?.items.filter(isUnhurried).map(({ meanwhile }) => `“${meanwhile}”`) ?? []));
  const choices = JSON.parse(open) as string[];
  if (!choices.length) return null;
  return (
    <p className="stillopen">
      <Icon name="help" />
      <span>
        {plural(choices.length, 'question')} still open. This was made with {listed(choices)} Accept agrees with that.
      </span>
    </p>
  );
}

/** The work and the branch do not fit now. What brings them together only takes an open result; the rest of another one comes in the next result. */
const isBehind = (problem: Problem | null) => problem?.code === 'conflict' || problem?.code === 'outdated';

const filesOf = ({ repositories }: ResultItem) => repositories.flatMap(({ files }) => files);

/** What changed, and below the newest one what plugins say about it. Their lines stay outside the card, where the user decides. */
export function Result({ item }: { item: ResultItem }) {
  const projectId = useEngine((state) => {
    const chat = state.chats.get(item.chatId);
    return chat?.items.findLast(({ kind }) => kind === 'result')?.id === item.id ? chat.chat.projectId : null;
  });
  return (
    <>
      <Outcome item={item} />
      {projectId !== null && <PluginLines where="result" projectId={projectId} chatId={item.chatId} />}
    </>
  );
}

/** It is a card while there is something to decide, and one line after that. */
function Outcome({ item }: { item: ResultItem }) {
  const count = plural(filesOf(item).length, 'changed file');
  const isPlugin = useEngine((state) => studioOf(item.chatId, state) !== undefined);
  // With something to solve it is a result as any other.
  const isSmooth = useStore(dealings, (all) => !all[item.id]?.problem) && resultStatus(item).icon !== 'problem';
  if (isPlugin && (item.state === 'shown' || (item.state === 'open' && isSmooth))) return <PluginResult item={item} count={count} />;
  switch (item.state) {
    case 'shown':
      return <Shown item={item} count={count} />;
    case 'open':
    case 'partly-accepted':
      return <OpenResult item={item} />;
    case 'replaced':
      if (item.repositories.some(({ accepted }) => accepted)) return <AcceptedInPart item={item} />;
      return <Replaced item={item} count={count} />;
    case 'accepted':
      return <Accepted item={item} count={count} />;
    case 'thrown-away':
      return (
        <Entering as="div" kind="rise" className="msg" id={`${item.id}-answer`}>
          <p className="dim">
            <Icon name="delete" /> You threw {count} away.
          </p>
          <NotDone item={item} />
          {item.canBringBack && (
            <button type="button" className="tonal" onClick={() => void bringBack(item)}>
              Bring back
            </button>
          )}
          <Trouble item={item} />
        </Entering>
      );
  }
}

/** Where nothing can be accepted. In a chat that works in the folder itself the changes are there already, which is said once. */
function Shown({ item, count }: { item: ResultItem; count: string }) {
  const why = useEngine((state) => state.repositories.find(({ id }) => id === item.repositories[0]?.repositoryId)?.noWorktrees?.message);
  const isInFolder = useEngine((state) => state.chats.get(item.chatId)?.chat.byItself === undefined); // A watch has its copy, and pushes from it.
  const saysWhy = useSaidOnce(`in-folder:${item.chatId}`, item.id, isInFolder);
  return (
    <Entering as="section" kind="grow" className="card result" id={item.id} label="Changed files">
      <h3>
        <Icon name="check_circle" filled className="good" />
        {count}
      </h3>
      <Repositories result={item}>{({ files }) => <Files files={files} />}</Repositories>
      {saysWhy && (
        <p className="dim">
          <Words text={why ? `${why} The agent changes your files directly, so there is nothing to accept.` : 'This chat changes the files in your folder directly, so there is nothing to accept. In a new chat you can look first and then accept.'} />
        </p>
      )}
    </Entering>
  );
}

/** Where a plugin is made, the preview shows what changed, and the user goes on there. The files are for who wants them. */
function PluginResult({ item, count }: { item: ResultItem; count: string }) {
  const chat = useEngine((state) => state.chats.get(item.chatId)?.chat);
  const repositories = useEngine((state) => state.repositories);
  const isBusy = useIsBusy(item);
  const isLast = useIsLast(item);
  const dealing = useStore(dealings, (all) => all[item.id]);
  const isWaiting = dealing?.isBusy ?? false;
  const ofTeam = useTeamNotes(item);
  const [isOpen, setOpen] = useState(false);
  const canAccept = item.state === 'open';
  const { text, icon } = resultStatus(item);
  // An Accept that takes a moment, or the tests.
  const now = dealing?.name ?? (canAccept && icon === 'working' ? text : null);
  const notes = canAccept && chat ? notesOn(item, chat, repositories, false) : null;
  const texts = [...ofTeam, ...(notes ? [...notes.common, ...[...notes.own.values()].flat()] : [])];
  return (
    <Entering as="section" kind="grow" className="card result" id={item.id} label="Result">
      <h3>
        {isBusy && canAccept ? (
          'The agent goes on with this'
        ) : (
          <>
            <ResultIcon icon={now ? 'working' : 'result'} />
            {now ?? 'The plugin changed'}
          </>
        )}
      </h3>
      {isLast && <p>You see the changes in the preview. Review and install it there when you like it.</p>}
      <div className="tests">
        <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name="chevron_right" />
          <span>{count}</span>
        </button>
        {isOpen && <Repositories result={item}>{({ repositoryId, files }) => (canAccept ? <Files files={files} onOpen={(path) => openChanges(item, repositoryId, path)} /> : <Files files={files} />)}</Repositories>}
      </div>
      <Notes title="Good to know" texts={texts} />
      {isLast && (
        <div className="row end">
          {canAccept && (
            <button type="button" className="text" aria-disabled={isWaiting || undefined} onClick={() => void throwAway(item)}>
              Throw away
            </button>
          )}
          <button type="button" className="tonal" onClick={() => openPreview(item.chatId)}>
            <Icon name="visibility" />
            Show the preview
          </button>
          {canAccept && (
            <button
              type="button"
              className="icon"
              aria-label="More for this result"
              data-tip="More"
              aria-haspopup="menu"
              onClick={(event) => openMenu(event.currentTarget, 'Result', [{ text: 'Accept without installing', sub: 'The work is kept with the plugin. What is installed stays as it is.', icon: 'check', run: () => void accept(item) }])}
            >
              <Icon name="more_horiz" />
            </button>
          )}
        </div>
      )}
    </Entering>
  );
}

const useIsBusy = (item: ResultItem) =>
  useEngine((state) => {
    const chat = state.chats.get(item.chatId);
    return chat !== undefined && isAtWork(chat);
  });

/** What the user has to know about the last result because a team made it. */
const useTeamNotes = (item: ResultItem) =>
  useMade((state) => {
    const lead = state.chats.get(item.chatId);
    return lead?.items.findLast(({ kind }) => kind === 'result')?.id === item.id ? [notDone(item), ...teamNotes(lead), redBefore(lead, state.repositories)].filter((one) => one !== null) : [];
  });

/** Whether no newer result follows. While the agent works, one can still come. */
const useIsLast = (item: ResultItem) =>
  useEngine((state) => {
    const chat = state.chats.get(item.chatId);
    return chat !== undefined && !isAtWork(chat) && chat.items.findLast(({ kind }) => kind === 'result')?.id === item.id;
  });

/** The newer result holds everything, but not what lies in a repository that the agent may only read since. */
function Replaced({ item, count }: { item: ResultItem; count: string }) {
  const isLast = useIsLast(item);
  const left = useEngine((state) => {
    const chat = state.chats.get(item.chatId);
    const newest = chat?.items.findLast((one) => one.kind === 'result' && one.state !== 'replaced');
    if (!chat || newest?.kind !== 'result') return '';
    const isLeft = ({ repositoryId, files }: ResultItem['repositories'][number]) =>
      files.length > 0 &&
      !newest.repositories.some((one) => one.repositoryId === repositoryId) &&
      chat.chat.repositories.some((one) => one.repositoryId === repositoryId && one.access === 'read');
    return listed(item.repositories.filter(isLeft).map(({ repositoryId }) => nameOf(repositoryId)));
  });
  if (isLast) return <p className="dim">Your branch has all of this work already, so nothing is left to accept.</p>;
  if (!left) return <p className="dim">{count}, also in the newer result below.</p>;
  return (
    <p className="dim">
      {count}. What changed in {left} is not in the newer result, because the agent may only read there now.
    </p>
  );
}

function OpenResult({ item }: { item: ResultItem }) {
  const chat = useEngine((state) => state.chats.get(item.chatId)?.chat);
  const repositories = useEngine((state) => state.repositories);
  const isBusy = useIsBusy(item);
  const dealing = useStore(dealings, (all) => all[item.id]);
  const isUntested = withoutTests(item, repositories).length > 0;
  const saysNoTests = useSaidOnce(`no-tests:${chat?.projectId}`, item.id, isUntested && !isBusy);
  const ofTeam = useTeamNotes(item);
  const notes = chat && notesOn(item, chat, repositories, saysNoTests);
  const { text, icon } = resultStatus(item);
  const isPart = item.state === 'partly-accepted';
  const target = targetOf(chat, item);
  const isWaiting = dealing?.isBusy ?? false;
  const needsUpdate = isBehind(item.problem);
  const clashing = item.repositories.find(({ clashes, accepted }) => clashes?.length && !accepted);
  const copy = clashing && chat?.repositories.find(({ repositoryId }) => repositoryId === clashing.repositoryId)?.worktree?.folder;
  const groups = messageGroups(item);
  const [branch, setBranch] = useState<string | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const isOnGitHub = useIsOnGitHub(item.repositories[0]!.repositoryId) && canRead();
  const canBranch = !isPart && !needsUpdate && icon !== 'working';
  const isNaming = canBranch && branch !== null;
  const nameBranch = () => void nameForBranch(item).then(setBranch);
  const messageFor = (group: ChangedRepository[], of: string | null) => <CommitMessage chatId={item.chatId} repositories={group} of={of} isWaiting={isWaiting} />;

  return (
    <Entering as="section" kind="grow" className="card result" id={item.id} label="Result">
      <h3>
        {isBusy ? (
          'The agent goes on with this'
        ) : (
          <>
            <ResultIcon icon={dealing?.name ? 'working' : icon} />
            {dealing?.name ?? text}
          </>
        )}
      </h3>
      <Repositories result={item}>
        {(one) => (
          <>
            {isPart && <p className="dim">{one.accepted ? <IntoBranch accepted={one.accepted} /> : 'Not accepted yet.'}</p>}
            {one.accepted && <SavedMeanwhile saved={one.accepted.saved} />}
            <Files files={one.files} clashes={one.accepted ? [] : one.clashes} onOpen={(path) => openChanges(item, one.repositoryId, path)} />
            {one.tests && one.tests.state !== 'running' && <Tests tests={one.tests} />}
            {!isPart && <Notes texts={notes?.own.get(one.repositoryId) ?? []} />}
            {groups.length > 1 && !one.accepted && messageFor([one], nameOf(one.repositoryId))}
          </>
        )}
      </Repositories>
      {groups.length === 1 && messageFor(groups[0]!, null)}
      {!isPart && notes && (
        <Notes title="Good to know" texts={[...ofTeam, ...notes.common]}>
          {notes.settingsOf && (
            <button type="button" className="text" onClick={() => openRepositorySettings(notes.settingsOf!)}>
              Project settings
            </button>
          )}
        </Notes>
      )}
      <StillOpen item={item} />
      <Trouble item={item} />
      {!isBusy && !isPart && !needsUpdate && !isNaming && <p className="dim">These changes are in a copy. Your project only changes when you accept them.</p>}
      {!isBusy && isNaming && (
        <NewBranch
          name={branch}
          isInEach={item.repositories.length > 1}
          isWaiting={isWaiting}
          onName={(name) => {
            setBranch(name);
            typeBranch(item.chatId, name);
          }}
          onAccept={() => void accept(item, branch.trim().replace(/\s+/g, '-'))}
          onClose={() => {
            setBranch(null);
            drawNow();
            more.current?.focus();
          }}
        />
      )}
      {!isBusy && (isNaming ? null : (
        <div className="row end">
          {!isPart && (
            <button type="button" className="text" aria-disabled={isWaiting || undefined} onClick={() => void throwAway(item)}>
              Throw away
            </button>
          )}
          {copy && <ByHand key={item.id} item={item} copy={copy} isWaiting={isWaiting} />}
          {canBranch && isOnGitHub && (
            <button ref={more} type="button" className="tonal" aria-disabled={isWaiting || undefined} onClick={nameBranch}>
              Accept into a new branch
            </button>
          )}
          {isPart && isBehind(dealing?.problem ?? item.problem) ? null : needsUpdate ? (
            <button type="button" className="filled" aria-disabled={isWaiting || undefined} onClick={() => void solve(item)}>
              {clashing ? 'Let the agent go on' : item.problem?.code === 'outdated' ? 'Bring it up to date' : 'Let the agent solve it'}
            </button>
          ) : (
            <button type="button" className={icon === 'result' || isPart ? 'filled' : 'tonal'} aria-disabled={isWaiting || undefined} onClick={() => void accept(item)}>
              {isPart ? (item.repositories.some(({ accepted }) => accepted) ? 'Accept the rest' : 'Accept again') : target ? `Accept into ${target}` : 'Accept'}
            </button>
          )}
          {canBranch && !isOnGitHub && (
            <button
              ref={more}
              type="button"
              className="icon"
              aria-label="Another way to accept"
              data-tip="Another way to accept"
              aria-haspopup="menu"
              onClick={(event) =>
                openMenu(event.currentTarget, 'Accept', [
                  { text: target ? `Accept into ${target}` : 'Accept', sub: 'The changes come into your own branch, on this computer only.', icon: 'check', run: () => void accept(item) },
                  { text: 'Accept into a new branch', sub: BESIDE, icon: 'call_split', run: nameBranch },
                ])
              }
            >
              <Icon name="keyboard_arrow_down" />
            </button>
          )}
        </div>
      ))}
    </Entering>
  );
}

const BESIDE = 'Your own branch and files stay as they are. From there it can become a pull request.';

function NewBranch({ name, isInEach, isWaiting, onName, onAccept, onClose }: { name: string; isInEach: boolean; isWaiting: boolean; onName: (name: string) => void; onAccept: () => void; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []); // So that typing replaces it.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() && !isWaiting) onAccept();
  };
  return (
    <form className="branchform" onSubmit={submit} onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <label>
        <span>New branch</span>
        <input ref={input} className="input" autoFocus spellCheck={false} autoComplete="off" readOnly={isWaiting} value={name} onChange={(event) => onName(event.target.value)} />
      </label>
      <p className="dim">{isInEach && 'Each repository gets a branch with this name. '}{BESIDE}</p>
      <div className="row end">
        <button type="button" className="text" onClick={onClose}>
          Cancel
        </button>
        <button className="filled" aria-disabled={isWaiting || !name.trim() || undefined}>
          Accept into it
        </button>
      </div>
    </form>
  );
}

/** Solving a clash yourself: first the folder, and after that the card has to hear that it is done. */
function ByHand({ item, copy, isWaiting }: { item: ResultItem; copy: string; isWaiting: boolean }) {
  const [isOpened, setOpened] = useState(false);
  const show = () => {
    void window.puffin.showInFinder(copy);
    setOpened(true);
  };
  const isDone = () => {
    if (isWaiting) return;
    setOpened(false); // For when something is left.
    void lookAgain(item);
  };
  return (
    <button type="button" className={isOpened ? 'tonal' : 'text'} data-tip={isOpened ? undefined : `Opens ${copy}`} aria-disabled={isWaiting || undefined} onClick={isOpened ? isDone : show}>
      {isOpened ? 'I solved it' : 'Solve it yourself'}
    </button>
  );
}

/** What a title says, as a shape. While tests run it moves, as an agent does. */
function ResultIcon({ icon }: { icon: StatusIcon }) {
  if (icon === 'working') return <WorkingMark />;
  return icon === 'problem' ? <Icon name="error" className="bad" /> : <Icon name="check_circle" filled className="good" />;
}

/** What went wrong last. A refused Accept stays with the result; the rest is only of this moment. */
function Trouble({ item }: { item: ResultItem }) {
  const problem = useStore(dealings, (all) => all[item.id]?.problem) ?? item.problem;
  if (!problem) return null;
  return <Notice problem={item.state === 'partly-accepted' && isBehind(problem) ? { ...problem, fix: 'Send a message. The next result has the rest of the work.' } : problem} />;
}

/** The repositories of a result. Their names only show when the chat has more than one. */
function Repositories({ result, children }: { result: ResultItem; children: (one: ChangedRepository) => ReactNode }) {
  const count = useEngine((state) => state.chats.get(result.chatId)?.chat.repositories.length ?? 1);
  const all = useEngine((state) => state.repositories);
  return result.repositories.map((one) => {
    const repository = all.find(({ id }) => id === one.repositoryId);
    const place = repository && placeOf(repository, all);
    return (
      <div key={one.repositoryId} className="repository">
        {count > 1 && repository && (
          <h4>
            <Icon name="folder" />
            {repository.name}
            {place && <small className="dim">{place}</small>}
          </h4>
        )}
        {children(one)}
      </div>
    );
  });
}

const FILES_AT_FIRST = 8;

export function Files({ files, clashes = [], onOpen }: { files: ChangedFile[]; clashes?: string[] | undefined; onOpen?: (path: string) => void }) {
  const [isAll, setAll] = useState(files.length <= FILES_AT_FIRST + 1);
  return (
    <ul className="files">
      {(isAll ? files : files.slice(0, FILES_AT_FIRST)).map((file) => {
        const row = (
          <>
            <span className="path file" data-tip={file.path}>
              <Path path={file.path} />
            </span>
            <FileFacts file={file} isClashing={clashes.includes(file.path)} />
            <Delta added={file.added} removed={file.removed} />
          </>
        );
        return <li key={file.path}>{onOpen ? <button type="button" className="rowbtn" onClick={() => onOpen(file.path)}>{row}</button> : <span className="rowbtn">{row}</span>}</li>;
      })}
      {!isAll && (
        <li>
          <button type="button" className="rowbtn dim" onClick={() => setAll(true)}>
            {files.length - FILES_AT_FIRST} more files
          </button>
        </li>
      )}
    </ul>
  );
}

/** What changed besides lines of text. */
export function FileFacts({ file: { change, canRun, isBinary }, isClashing = false }: { file: ChangedFile; isClashing?: boolean }) {
  const facts = [isClashing && 'Still clashes', isBinary && 'Not text', canRun !== undefined && change !== 'deleted' && canRunText(canRun)].filter(Boolean);
  return facts.length > 0 && <small className="dim">{facts.join('. ')}</small>;
}

/** A long path loses letters in its folders, never in the name of the file. */
export function Path({ path }: { path: string }) {
  const at = path.lastIndexOf('/') + 1;
  return (
    <>
      <span>{path.slice(0, at)}</span>
      <span>{path.slice(at)}</span>
    </>
  );
}

const TESTS: Record<TestRun['state'], string> = {
  running: 'Running the tests',
  passed: 'Tests passed',
  failed: 'Tests failed',
  stopped: 'The tests were stopped',
};

export function Tests({ tests: { command, state, output } }: { tests: TestRun }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="tests">
      <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span className={state}>{TESTS[state]}</span>
      </button>
      {isOpen && (
        <pre tabIndex={0} role="group" aria-label="What the tests said">
          {`$ ${command}\n${plainOutput(output)}`}
        </pre>
      )}
    </div>
  );
}

/** Without a title it is about the repository it stands with. The children come after the last one. */
const Notes = ({ title, texts, children }: { title?: string; texts: string[]; children?: ReactNode }) =>
  (texts.length > 0 || Boolean(children)) && (
    <div className="gaps">
      {title && <h4>{title}</h4>}
      <ul>
        {texts.map((text) => (
          <li key={text}>
            <Words text={text} />
          </li>
        ))}
      </ul>
      {children}
    </div>
  );

const IntoBranch = ({ accepted: { branch, commit, newer, isElsewhere, isNewBranch } }: { accepted: NonNullable<ChangedRepository['accepted']> }) => (
  <>
    <b>Accepted into {isNewBranch && 'the new branch '}{branch}</b> on this computer. <code>{commit.slice(0, 7)}</code>
    {(isElsewhere || isNewBranch || newer > 0) && '.'}
    {isNewBranch && ' Your own branch and files are as they were.'}
    {isElsewhere && !isNewBranch && ` Your folder is not on ${branch}, so the files there did not change. Switch to ${branch} to see the work.`}
    {newer > 0 && ` There ${newer === 1 ? 'was 1 newer commit' : `were ${newer} newer commits`} on ${branch} that the agent and the tests did not see.`}
  </>
);

/** What the user saved at the very moment that Accept replaced the file. It can come a moment after the rest. */
const SavedMeanwhile = ({ saved }: { saved: NonNullable<ChangedRepository['accepted']>['saved'] }) => (
  <Saved files={saved} what={(path) => <>You saved {path} while Accept replaced it. Your version is not in the project any more,</>} />
);

const WhereItWent = ({ accepted }: ChangedRepository) =>
  accepted && (
    <>
      <p>
        <Icon name="check_circle" filled className="good" />
        <span>
          <IntoBranch accepted={accepted} />
        </span>
      </p>
      <SavedMeanwhile saved={accepted.saved} />
    </>
  );

/** Work went on after an Accept in part. The newer result only has what was left. */
function AcceptedInPart({ item }: { item: ResultItem }) {
  const isLast = useIsLast(item);
  return (
    <div className="msg accepted">
      <Repositories result={{ ...item, repositories: item.repositories.filter(({ accepted }) => accepted) }}>{WhereItWent}</Repositories>
      <p className="dim">{isLast ? 'The chat went on since then, and nothing is left to accept.' : 'What is left to accept is in the newer result below.'}</p>
    </div>
  );
}

/** Only from a new branch, and until there is one. */
function ToPullRequest({ item }: { item: ResultItem }) {
  const { isBusy, problem } = useCall(item.id);
  const isThere = useEngine((state) => {
    const chat = state.chats.get(item.chatId);
    return chat === undefined || isAtWork(chat) || chat.items.some((one) => one.kind === 'pull-request' && one.state !== 'dropped' && one.createdAt > item.createdAt);
  });
  if (isThere || !canRead() || !item.repositories.some(({ accepted }) => accepted?.isNewBranch)) return null;
  return (
    <>
      <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => void draftPulls(item)}>
        <Icon name="merge" />
        Make a pull request
      </button>
      {problem && <Notice problem={problem} />}
    </>
  );
}

const NotDone = ({ item }: { item: ResultItem }) => {
  const text = notDone(item);
  return text && <p className="dim">{text}</p>;
};

function Accepted({ item, count }: { item: ResultItem; count: string }) {
  return (
    <Entering as="div" kind="rise" className="msg accepted" id={`${item.id}-answer`}>
      <Repositories result={item}>{WhereItWent}</Repositories>
      <NotDone item={item} />
      <div className="row">
        <button type="button" className="text" onClick={() => openChanges(item)}>
          {count}
        </button>
        <ToPullRequest item={item} />
      </div>
    </Entering>
  );
}
