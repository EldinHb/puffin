import { screen } from '../theme/screen.ts';
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, useId } from 'react';
import { holdupOf, repositoriesOf, sourcesOf, waitsForOwnTurn, waitsForUser, type Agent, type AgentModel, type ChatState, type Holdup, type ProjectRepository, type RoundItem, type WaitingMessage, WHEN_SPECIALISTS, WITH_SPECIALISTS, withSpecialistsOf, type WithSpecialists } from '../../protocol/index.ts';
import { engineState, request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { focusInside } from '../lib/focus.ts';
import { usesOf } from './subscription.ts';
import { cx, dollars, dollarsAtLeast, listed, shortName } from '../lib/text.ts';
import { useStore } from '../lib/store.ts';
import { ownProjects, placed, placeOf } from '../lib/places.ts';
import { tabById } from '../panes/workspace.ts';
import { openMenu, type MenuItem } from '../shell/state.ts';
import { askedIn, ofLastTurn } from './answers.ts';
import { BranchChip } from './BranchList.tsx';
import { askingFull, attempt, closeAskingFull, modeOf, openFolder, problems, sendDraft, sendNow, setLimit, setProblem, specialistsIn, startChat, stopTurn, takeBack, workersIn } from './actions.ts';
import { choices, choose, draftFrom, drafts, lastChoice, newChatLimit, resolve, setDraft, type Start } from './drafts.ts';
import { canRead, linkIn } from '../plugins/git/github.ts';
import { takeAlong, undoPaste } from '../plugins/git/linking.ts';
import { WhyItWaits } from '../plugins/git/PullPart.tsx';
import { PluginLines } from '../plugins/outside/slots.tsx';
import { addFiles, filesIn } from './add-files.ts';
import { DraftFiles } from './Files.tsx';
import { coming, files, namesOf } from './files.ts';
import { AddButton, DraftLinks } from './Linked.tsx';
import { links, namesOf as namesOfLinks } from './linked.ts';
import { limitChoices, limitItems, limitName, money, whyNoLimit } from './limit.ts';
import { Programs } from './Programs.tsx';
import { DEFAULT_EFFORT, effortName, splitModels } from './models.ts';
import { askItems, MODE_ICONS, modeItems, nextMode } from './modes.ts';
import { Notice } from './Notice.tsx';
import { nameOfPointed, points, setPoint } from './pointed.ts';
import { PointedNote } from './PointedNote.tsx';
import { addItem, nameOf, openRepositories, placeOfTab } from './repositories.ts';
import { sending } from './sending.ts';
import { typesNow } from './take-focus.ts';
import { AskFull } from '../components/AskFull.tsx';
import { pickTeamModes } from '../team/asking.ts';
import { TeamFull } from '../team/TeamFull.tsx';
import { widerIn } from '../team/members.ts';
import { ASKS, fullWords, isWider, nobodyHas } from '../team/plan.ts';
import { PreviewChip } from '../studio/PreviewChip.tsx';
import { BasedOn } from '../studio/BasedOn.tsx';
import { Trust } from './Trust.tsx';
import { isAtWork, isWorking, totalUse } from './turns.ts';
import { useLongText } from './useLongText.ts';
import { describeUse } from './Work.tsx';

/** The message box of a chat, with everything that belongs to it. A chat without `chat` has not started. */
export function Composer({ tabId, chat, onSend }: { tabId: string; chat: ChatState | undefined; onSend: () => void }) {
  const key = chat?.chat.id ?? tabId;
  const text = useStore(drafts, (all) => all[key] ?? '');
  const isAdding = useStore(coming, (all) => all.some((one) => one.key === key));
  const hasFiles = useStore(files, (all) => Boolean(all[key])) || isAdding;
  const hasLinks = useStore(links, (all) => Boolean(all[key]));
  const form = useRef<HTMLFormElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const isLong = useLongText(form, box, text);
  const isPointing = useStore(points, (all) => Boolean(all[key]));
  const isBusy = chat !== undefined && isAtWork(chat);
  const isPlugin = useStore(choices, (all) => Boolean(all[tabId]?.studio));
  const hasTeam = chat?.chat.team?.state === 'working';
  const isAsked = askedIn(chat) !== null;
  // With what a team asks, the chip of the model is long, so the chips get a line of their own.
  const tab = tabById(tabId);
  const namesTeam = chat !== undefined && isWider(tab && workersIn(tab)?.now);
  const hasModes = useEngine((state) => state.agents.some(({ modes }) => modes.length > 0));
  const canSend = !isBusy || text.trim() !== '' || hasFiles || hasLinks;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    closeAskingFull(key); // What counts for this message is what was chosen before.
    if (!chat) void startChat(tabId);
    else {
      void sendDraft(key);
      onSend();
    }
    // A screen keyboard goes away once the message is sent, and does not come by itself.
    const { isTouch, isKeyboard } = screen.get();
    if (isKeyboard) box.current?.blur();
    else if (!isTouch || document.activeElement === box.current) box.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') typesNow();
    if (event.key === 'Tab' && event.shiftKey) {
      const mode = modeOf(tabById(tabId)!);
      const next = mode && nextMode(mode.all, mode.nowId);
      if (!next) return;
      event.preventDefault();
      mode.pick(next);
    }
    if (event.key === 'z' && event.metaKey && !event.shiftKey && undoPaste(key)) return event.preventDefault();
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    // A screen keyboard has no Shift and Enter: there Enter is a new line, and Send sends.
    if (screen.get().isKeyboard) return;
    event.preventDefault();
    submit();
  };

  /** A link lands in the box as text, and becomes what it is of a moment later. */
  const onPaste = (event: ClipboardEvent) => {
    const pasted = filesIn(event.clipboardData);
    if (pasted.length) {
      event.preventDefault();
      return void addFiles(key, pasted);
    }
    const address = canRead() && linkIn(event.clipboardData.getData('text'));
    if (address) void takeAlong(tabId, address, box.current!.selectionStart);
  };

  // The box is emptied by sending, not by typing, so its scroll place is of an older text.
  useLayoutEffect(() => {
    if (!text && box.current) box.current.scrollTop = 0;
  }, [text]);

  return (
    <form ref={form} className={cx('composer', chat && (chat.chat.repositories.length > 1 || chat.chat.repositories.some(({ worktree, branches }) => worktree && branches?.length) || hasFiles || hasLinks || isPointing || isLong || namesTeam) && 'stacked')} onSubmit={submit}>
      <DraftLinks tabId={tabId} draftKey={key} />
      {!chat && <BasedOn tabId={tabId} />}
      <PointsAt tabId={tabId} draftKey={key} />
      <DraftFiles tabId={tabId} draftKey={key} />
      <textarea
        ref={box}
        rows={1}
        data-first
        data-mode-keys={hasModes || undefined}
        aria-label="Message"
        placeholder={!chat ? (isPlugin ? 'Say what you want to have' : 'Say what you want to make or fix') : isAsked ? 'Answer, or write something else' : isBusy ? `Add something while ${hasTeam ? 'they work' : 'it works'}` : 'Reply'}
        value={text}
        onChange={(event) => setDraft(key, event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      <div className="row">
        <div className="chips">
          <AddButton tabId={tabId} />
          {chat ? <ChatChips tabId={tabId} chat={chat} /> : <StartChips tabId={tabId} />}
        </div>
        <span className="grow" />
        {/* Stop stays at the end, so a second click on Send, which then goes, does not land on it. */}
        {canSend && (
          <button className="send" aria-label="Send" data-tip="Send">
            <Icon name="arrow_upward" />
          </button>
        )}
        {isBusy && (
          <button type="button" className={cx('send', canSend && 'quiet')} aria-label="Stop" data-tip={hasTeam ? 'Stop all agents' : 'Stop the agent'} onClick={() => void stopTurn(key)}>
            <Icon name="stop" filled />
          </button>
        )}
      </div>
    </form>
  );
}

/** What the message points at in the browser. */
export function PointsAt({ tabId, draftKey }: { tabId: string; draftKey: string }) {
  const pointed = useStore(points, (all) => all[draftKey]);
  if (!pointed) return null;
  return (
    <PointedNote pointed={pointed}>
      <button
        type="button"
        className="icon"
        aria-label={`Leave out ${nameOfPointed(pointed)}`}
        data-tip="Leave it out"
        onClick={() => {
          setPoint(draftKey, null);
          focusInside(tabId);
        }}
      >
        <Icon name="close" />
      </button>
    </PointedNote>
  );
}

/** Below the box of a new chat, above that of a running one: what went wrong, and what waits. */
export function ComposerNews({ tabId, chat }: { tabId: string; chat: ChatState | undefined }) {
  const problem = useStore(problems, (all) => all[chat?.chat.id ?? tabId]);
  const agent = useEngine((state) => state.agents.find((one) => one.id === chat?.chat.agentId));
  const start = useStart(tabId);
  const isPlugin = useStore(choices, (all) => Boolean(all[tabId]?.studio));
  const shown = problem ?? (chat ? agent?.problem : start.agent?.problem);
  const repositories = useEngine((state) => state.repositories);
  const list = chat?.chat.repositories ?? start.repositories;
  const untrusted = repositories.find(({ id, trustedAt }) => trustedAt === null && list.some(({ repositoryId }) => repositoryId === id));
  const wayOut =
    untrusted?.id === list[0]?.repositoryId
      ? { name: 'Choose another folder', run: () => void chooseFolder(tabId) }
      : {
          name: 'Leave it out',
          run: () => {
            choose(tabId, { repositories: start.repositories.filter(({ repositoryId }) => repositoryId !== untrusted!.id) });
            focusInside(tabId);
          },
        };
  const onTrusted = () => {
    setProblem(chat?.chat.id ?? tabId, undefined);
    focusInside(tabId);
  };
  const from = useStore(draftFrom, (all) => all[chat?.chat.id ?? tabId]);
  const asks = useStore(askingFull, (all) => all[chat?.chat.id ?? tabId]);
  return (
    <>
      {asks && <FullForChat tabId={tabId} chatKey={chat?.chat.id ?? tabId} chip={asks} />}
      {chat && <TeamFull chatId={chat.chat.id} at="reply" />}
      {untrusted && (
        <Trust key={untrusted.id} repository={untrusted} other={chat || isPlugin ? undefined : wayOut} onDone={onTrusted} />
      )}
      {shown && <Notice problem={shown} />}
      {chat && <PluginLines where="reply" projectId={chat.chat.projectId} chatId={chat.chat.id} />}
      {from && <p className="dim from">Some of this text is from the plugin {listed(from)}. Read it before you send it.</p>}
      {chat && chat.chat.waiting.length > 0 && <Waiting tabId={tabId} chat={chat} />}
      {chat && <Programs tabId={tabId} chat={chat} />}
      <OnItsWay chatKey={chat?.chat.id ?? tabId} waiting={chat?.chat.waiting} />
    </>
  );
}

/** The yes to Full access for the teams that start by themselves here. */
function FullForChat({ tabId, chatKey, chip }: { tabId: string; chatKey: string; chip: HTMLElement }) {
  const tab = tabById(tabId);
  const workers = tab && workersIn(tab);
  if (!workers) return null;
  const close = () => {
    closeAskingFull(chatKey);
    chip.focus();
  };
  return (
    <AskFull
      text={fullWords({ where: 'this chat' })}
      onYes={() => {
        workers.agree();
        chip.focus();
        closeAskingFull(chatKey);
      }}
      onNo={close}
    />
  );
}

const TELL_AFTER = 250;

/** What an agent did on a pull request is being sent, and the messages in this chat wait for that. */
const holdingRound = ({ items }: ChatState) => items.findLast((item): item is RoundItem => item.kind === 'round' && item.holdsChat === true && (item.state === 'working' || item.state === 'sending'));

/** Messages that the engine did not answer yet. Mostly that takes no time, and then there is nothing to see. */
function OnItsWay({ chatKey, waiting = [] }: { chatKey: string; waiting?: WaitingMessage[] | undefined }) {
  const all = useStore(sending);
  const own = all.filter(({ id, key }) => key === chatKey && !waiting.some((message) => message.id === id));
  const [isLong, setLong] = useState(false);
  const first = own[0]?.id;
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(() => setLong(true), TELL_AFTER);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [first]);
  if (!own.length || !isLong) return null;
  return (
    <ul className="waiting" aria-label="Messages on their way">
      {own.map((message) => (
        <li key={message.id}>
          <WaitingText message={message} />
          <small className="dim">{message.sources.length ? `Reading ${message.sources.length > 1 ? 'the links' : 'the link'} first` : 'Sending'}</small>
        </li>
      ))}
    </ul>
  );
}

/** One line. A message can be only files. */
function WaitingText({ message: { text, files = [] } }: { message: Pick<WaitingMessage, 'text' | 'files'> }) {
  const names = namesOf(files);
  return (
    <>
      <span data-tip={text || names}>{text || names}</span>
      {files.length > 0 && (
        <small className="dim" data-tip={names} role="img" aria-label={`With ${names}`}>
          <Icon name="attach_file" />
        </small>
      )}
    </>
  );
}

/** When a message that waits gets to the agent, in a few words. */
const WHEN: Record<Holdup['why'], string> = { step: 'Goes in after this step', answer: 'Waits for your answer above', done: 'Waits until the agent is done', puffin: 'Waits until Puffin is done here', now: 'On its way' };

/** What sending now ends early, said beside the button. */
const ENDS: Record<NonNullable<Holdup['stops']>, string> = {
  command: '“Send now” ends the command that runs. It only reads or waits.',
  helper: '“Send now” ends the helper agents at work. What they have not done yet is lost.',
};

function Waiting({ tabId, chat: state }: { tabId: string; chat: ChatState }) {
  const { chat } = state;
  const isBusy = isWorking(state);
  const isHeldUp = ofLastTurn(state).some(waitsForUser);
  const takesMessages = useEngine((state) => state.agents.find(({ id }) => id === chat.agentId)?.takesMessages ?? true);
  const holdup = useEngine((state) => holdupOf(state, chat.id));
  const isOffline = useEngine((state) => state.connection !== 'online');
  const round = holdingRound(state);
  const hint = useId();
  const when = isOffline || (!isBusy && round) ? 'Waits' : holdup ? WHEN[holdup.why] : !isBusy ? 'Not sent' : WHEN[isHeldUp ? 'answer' : takesMessages ? 'step' : 'done'];
  const stops = holdup?.canSendNow ? holdup.stops : null;
  const turn = state.turns.at(-1);
  /** Not in the turn of now, so neither the words nor “Send now” of the others are about it. */
  const isLater = (message: WaitingMessage) => !isOffline && isBusy && turn !== undefined && waitsForOwnTurn(turn, message);
  // The line goes with what is done to it, so the focus goes to the box first.
  const then = (work: () => void) => {
    focusInside(tabId);
    work();
  };
  return (
    <ul className="waiting" aria-label="Messages that wait">
      {chat.waiting.map((message) => (
        <li key={message.id}>
          <WaitingText message={message} />
          {sourcesOf(message).length > 0 && (
            <small className="dim" data-tip={`About ${namesOfLinks(sourcesOf(message))}`} role="img" aria-label={`About ${namesOfLinks(sourcesOf(message))}`}>
              <Icon name="adjust" />
            </small>
          )}
          {message.repliesTo && (
            <small className="dim" data-tip={`Replies to “${message.repliesTo.text}”`} role="img" aria-label={`Replies to “${message.repliesTo.text}”`}>
              <Icon name="help" />
            </small>
          )}
          {message.pointed && (
            <small className="dim" data-tip={`Points at ${nameOfPointed(message.pointed)}`}>
              <Icon name="ads_click" />
            </small>
          )}
          <small className="dim">{isLater(message) ? WHEN.done : when}</small>
          {holdup?.canSendNow && !isLater(message) && (
            <button
              type="button"
              className="text"
              aria-describedby={stops ? hint : undefined}
              data-tip={`${chat.waiting.filter((one) => !isLater(one)).length > 1 ? 'All that waits goes now, in this order' : 'The agent gets it now'}. The step that runs can end early`}
              onClick={() => then(() => void sendNow(chat.id, message.id))}
            >
              Send now
            </button>
          )}
          <button type="button" className="icon" aria-label="Take back" data-tip="Take back" onClick={() => then(() => void takeBack(chat.id, message.id))}>
            <Icon name="undo" />
          </button>
        </li>
      ))}
      {stops && (
        <li className="why">
          <small className="dim" id={hint}>
            {ENDS[stops]}
          </small>
        </li>
      )}
      {!isBusy && round && <WhyItWaits round={round} />}
      {!isBusy && !holdup && !round && (
        <li>
          <span />
          <button type="button" className="text" onClick={() => void attempt(chat.id, () => request('sendWaiting', { chatId: chat.id }))}>
            Send now
          </button>
        </li>
      )}
    </ul>
  );
}

// ---- What a new chat starts with ----

export function useStart(tabId: string): Start {
  const projects = useEngine((state) => state.projects);
  const agents = useEngine((state) => state.agents);
  const own = useStore(choices, (all) => all[tabId]);
  const last = useStore(lastChoice);
  useStore(newChatLimit);
  return resolve({ projects, agents }, own ?? last);
}

const chooseFolder = (tabId: string) =>
  attempt(tabId, async () => {
    const projectId = await openFolder();
    if (projectId) choose(tabId, { projectId });
  });

function StartChips({ tabId }: { tabId: string }) {
  const all = ownProjects(useEngine((state) => state.projects));
  const isPlugin = useStore(choices, (all) => Boolean(all[tabId]?.studio));
  const repositories = useEngine((state) => state.repositories);
  const projects = placed(all, repositories);
  const agents = useEngine((state) => state.agents);
  const { project, agent, model, effortId, limit, withSpecialists: chosen, repositories: own } = useStart(tabId);
  const usual = useEngine((state) => state.withSpecialists);
  useEngine((state) => state.workersMode);
  const withSpecialists = chosen ?? usual;
  const tab = tabById(tabId);
  const asks = tab ? workersIn(tab)?.now : undefined;
  const noLimit = whyNoLimit(model);

  const name = project && [project.name, placeOf(project, projects)].filter(Boolean).join(', ');
  const pickProject = (anchor: HTMLElement) => {
    if (!projects.length) return void chooseFolder(tabId);
    openMenu(anchor, 'Project', [
      ...projects.map(({ id, name, folder }, index) => {
        const inside = repositoriesOf({ repositories }, all[index]!);
        return { text: name, sub: inside.length > 1 ? listed(inside.map(({ name }) => name)) : folder, checked: id === project?.id, run: () => choose(tabId, { projectId: id }) };
      }),
      { text: 'Open another folder', icon: 'folder_open', run: () => void chooseFolder(tabId) },
      ...(own.length === 1 ? [addItem(anchor, placeOfTab(tabById(tabId)!)!)] : []),
    ]);
  };

  return (
    <>
      {!isPlugin && (
        <Chip icon="folder" className="folder" label={project ? `Project: ${name}` : undefined} onOpen={pickProject}>
          {name ?? 'Choose a folder'}
        </Chip>
      )}
      <RepositoriesChip tabId={tabId} list={own} />
      {!agents.length && <span className="dim">Looking for agents…</span>}
      {agent && (
        <Chip
          label={`Agent: ${agent.name}`}
          onOpen={(anchor) => openMenu(anchor, 'Agent', agentItems(agent.id, (agentId) => choose(tabId, { agentId, modelId: null, effortId: null, modeId: null })))}
        >
          {agent.name}
        </Chip>
      )}
      {agent && model && (
        <Chip
          label={`Model: ${model.name}`}
          onOpen={(anchor) => openMenu(anchor, 'Model', modelItems(anchor, agent, model.id, (modelId) => choose(tabId, { modelId })))}
        >
          {shortName(model.name)}
        </Chip>
      )}
      {agent && model && model.efforts.length > 0 && (
        <Chip
          label={`Effort: ${effortName(agent, model.id, effortId)}`}
          onOpen={(anchor) => openMenu(anchor, 'Effort', effortItems(agent, model.id, effortId, (id) => choose(tabId, { effortId: id })))}
        >
          {effortName(agent, model.id, effortId)}
        </Chip>
      )}
      {agent && model && (
        <Chip
          icon={asks === 'full' ? MODE_ICONS.full : 'groups'}
          className={cx('folder', asks === 'full' && 'full')}
          label={[`When your agent may bring in specialists: ${nameOfChoice(withSpecialists)}`, asks && `How much they ask: ${ASKS[asks].name}`].filter(Boolean).join('. ')}
          onOpen={(anchor) => openMenu(anchor, WHEN_SPECIALISTS, specialistItems(tabId, anchor))}
        >
          {`${CHOSEN[withSpecialists]}${isWider(asks) ? `, ${ASKS[asks].name}` : ''}`}
        </Chip>
      )}
      {agent && model && limit !== null && (
        <Chip
          label={`Spending limit: ${noLimit ? 'No limit' : limitName(limit)}`}
          tip={noLimit ?? 'Spending limit for this chat'}
          onOpen={(anchor) => openMenu(anchor, 'Limit', limitItems(limitChoices(noLimit ? null : limit, 0, noLimit), noLimit, (at) => choose(tabId, { stop: { at } })))}
        >
          {noLimit ? 'No limit' : limitName(limit)}
        </Chip>
      )}
      <ModeChip tabId={tabId} />
    </>
  );
}

/** In the chip of a new chat. */
const CHOSEN: Record<WithSpecialists, string> = { alone: 'Works alone', ask: 'Specialists', itself: 'Specialists: by itself' };
const nameOfChoice = (now: WithSpecialists) => WITH_SPECIALISTS.find(({ id }) => id === now)!.name;

function specialistItems(tabId: string, anchor: HTMLElement): MenuItem[] {
  const choice = specialistsIn(tabById(tabId)!);
  if (!choice) return [];
  const workers = workersIn(tabById(tabId)!);
  // One row below “By itself”, that opens the four, as “More models” does.
  const asks: MenuItem[] = workers ? [{ text: `How much they ask: ${ASKS[workers.now].name}`, sub: ASKS[workers.now].description, icon: MODE_ICONS[workers.now], run: () => openAsks(tabId, anchor) }] : [];
  return [{ head: WHEN_SPECIALISTS }, ...WITH_SPECIALISTS.map(({ id, name, about }): MenuItem => ({ text: name, sub: about, checked: id === choice.now, run: () => choice.pick(id) })), ...asks];
}

function openAsks(tabId: string, anchor: HTMLElement) {
  const tab = tabById(tabId);
  const workers = tab && workersIn(tab);
  if (!workers) return;
  const { agents, chats } = engineState();
  const isAtWork = tab.about !== null && chats.get(tab.about)?.chat.team?.state === 'working';
  openMenu(anchor, 'How much they ask', [...(isAtWork ? [{ head: 'For the next team. The one at work is changed on its card.' }] : []), ...askItems(workers.now, (mode) => workers.pick(mode, anchor), (mode) => nobodyHas(agents, mode))]);
}

/** Only there when a chat has more than one. */
function RepositoriesChip({ tabId, list, isQuiet = false }: { tabId: string; list: ProjectRepository[]; isQuiet?: boolean }) {
  const place = () => placeOfTab(tabById(tabId)!);
  if (list.length < 2) return null;
  const names = listed(list.map(({ repositoryId, access }) => `${nameOf(repositoryId)}${access === 'read' ? ' (only read)' : ''}`));
  return (
    <button
      type="button"
      className={cx('chip repositories', isQuiet && 'quiet')}
      aria-haspopup="menu"
      aria-label={`${list.length} repositories: ${names}`}
      data-tip={`This chat works in ${names}`}
      onClick={(event) => {
        const now = place();
        if (now) openRepositories(event.currentTarget, now);
      }}
    >
      <Icon name="folder" />
      <span>
        {list.length}
        <span className="unit"> repositories</span>
        <span className="unit-short"> repos</span>
      </span>
    </button>
  );
}

/** Just after a start some agents answer later. The engine gives them in one order, so they come at the end. */
export const agentItems = (agentId: string, pick: (agentId: string) => void) => (): MenuItem[] =>
  engineState().agents.map(({ id, name, problem, subscription }) => ({ id, text: subscription?.name && !problem ? `${name}, ${subscription.name}` : name, sub: problem?.message ?? null, uses: problem ? [] : usesOf(subscription), checked: id === agentId, run: () => pick(id) }));

/** The current models, and the chosen one. The older ones are behind one more step. */
export function modelItems(anchor: HTMLElement, agent: Agent, modelId: string, pick: (modelId: string) => void): MenuItem[] {
  const { current, older } = splitModels(agent.models);
  const item = ({ id, name }: AgentModel): MenuItem => ({ text: name, checked: id === modelId, run: () => pick(id) });
  const more: MenuItem = { text: 'More models', icon: 'more_horiz', run: () => openMenu(anchor, 'More models', older.map(item)) };
  return [...current.map(item), ...older.filter(({ id }) => id === modelId).map(item), ...(older.length ? [more] : [])];
}

export function effortItems(agent: Agent, modelId: string, effortId: string | null, pick: (effortId: string | null) => void): MenuItem[] {
  const model = agent.models.find((one) => one.id === modelId);
  if (!model?.efforts.length) return [];
  const item = (id: string | null, text: string): MenuItem => ({ text, checked: id === effortId, run: () => pick(id) });
  // Without a default of its own, the model can also be left to choose.
  return [...(model.defaultEffortId ? [] : [item(null, DEFAULT_EFFORT)]), ...model.efforts.map(({ id, name }) => item(id, name))];
}

/** Which agent, model and effort, in words. The agent is not named where it is `ofChat`. */
export function withWhat(agents: Agent[], { agentId, modelId, effortId }: { agentId: string; modelId: string; effortId: string | null }, ofChat?: string): string {
  const agent = agents.find(({ id }) => id === agentId);
  const model = agent?.models.find(({ id }) => id === modelId);
  return [agentId !== ofChat && (agent?.name ?? agentId), model && shortName(model.name), agent && effortId && effortName(agent, modelId, effortId)].filter(Boolean).join(', ');
}

// ---- A running chat: its model, and what it used, both quiet ----

function ChatChips({ tabId, chat: state }: { tabId: string; chat: ChatState }) {
  const { chat } = state;
  const agent = useEngine((state) => state.agents.find((one) => one.id === chat.agentId));
  const isOneOfMany = useEngine((state) => state.agents.length > 1);
  const model = agent?.models.find((one) => one.id === chat.modelId);
  const use = totalUse(state);
  const name = model && shortName(model.name);
  const noLimit = whyNoLimit(model);
  const limit = noLimit ? null : chat.limit;
  const spent = use && use.dollars !== null && use.dollars > 0 && (use.isPartial ? dollarsAtLeast(use.dollars) : dollars(use.dollars));
  const effort = agent && chat.effortId && effortName(agent, chat.modelId, chat.effortId);
  const usual = useEngine((state) => state.withSpecialists);
  const withSpecialists = withSpecialistsOf(chat);
  const special = withSpecialists !== usual && !chat.byItself && nameOfChoice(withSpecialists).toLowerCase();
  const tab = tabById(tabId);
  const asks = tab ? workersIn(tab)?.now : undefined;
  const team = isWider(asks) && `team: ${ASKS[asks].name}`;
  // With it, “by itself” says whose mode this is.
  const own = special || (team && nameOfChoice(withSpecialists).toLowerCase());
  const label = [model?.name, effort, own, team].filter(Boolean).join(', ');

  const update = (change: { modelId?: string; effortId?: string | null }) =>
    void attempt(chat.id, () => request('updateChat', { chatId: chat.id, ...change }));
  const pickModel = (anchor: HTMLElement) => {
    if (!agent) return;
    const place = placeOfTab(tabById(tabId)!);
    const efforts = effortItems(agent, chat.modelId, chat.effortId, (effortId) => update({ effortId }));
    // One that was here before, with the memory that it had then.
    const back = (chat.tookOver?.before ?? []).flatMap(({ agentId, name }): MenuItem[] =>
      agentId === agent.id ? [] : [{ text: `Back to ${name}`, sub: 'It remembers what it did here, and gets what was said since.', icon: 'undo', run: () => void attempt(chat.id, () => request('returnToAgent', { chatId: chat.id, agentId })) }],
    );
    openMenu(anchor, 'Model and effort', [
      { head: 'Model, from the next message on' },
      ...modelItems(anchor, agent, chat.modelId, (modelId) => update({ modelId })),
      ...(efforts.length ? [{ head: 'Effort' }, ...efforts] : []),
      ...specialistItems(tabId, anchor),
      ...(back.length ? [{ head: 'Agent' }, ...back] : []),
      ...(place?.list.length === 1 ? [{ head: 'Repository' }, addItem(anchor, place)] : []),
    ]);
  };

  return (
    <>
      <BranchChip tabId={tabId} chat={chat} />
      <PreviewChip chat={chat} />
      <ModeChip tabId={tabId} />
      {agent && model && (
        <button
          type="button"
          className={cx('chip model', asks === 'full' ? 'full' : 'quiet')}
          aria-haspopup="menu"
          aria-label={`Model: ${label}`}
          aria-description={asks && `When your agent may bring in specialists: ${nameOfChoice(withSpecialists)}. How much they ask: ${ASKS[asks].name}`}
          data-tip={isOneOfMany ? `${agent.name}: ${label}` : label}
          onClick={(event) => pickModel(event.currentTarget)}
        >
          <Icon name={asks === 'full' ? MODE_ICONS.full : 'tune'} />
          <span>
            {name}
            {effort && <span className="effort">, {effort}</span>}
            {own && <span className="effort">, {own}</span>}
            {team && <span className="effort">,</span>}
          </span>
          {/* Never cut: it says what others do without asking. */}
          {team && <span className="teamof effort">{team}</span>}
          <Icon name="keyboard_arrow_down" />
        </button>
      )}
      <RepositoriesChip tabId={tabId} list={chat.repositories} isQuiet />
      {(spent || limit !== null || noLimit) && (spent || chat.limit !== null) && (
        <button
          type="button"
          className="chip quiet use"
          aria-haspopup="menu"
          aria-label={[noLimit ? 'No spending limit' : limit === null ? 'Spending limit' : `Spending limit ${money(limit)}`, spent && `used ${spent}`].filter(Boolean).join(', ')}
          data-tip={[use && describeUse(use, use.isPartial), noLimit ?? (limit === null ? 'No spending limit.' : `Stops and asks at ${money(limit)}.`)].filter(Boolean).join(' ')}
          onClick={(event) => openMenu(event.currentTarget, 'Limit', limitItems(limitChoices(limit, use?.dollars ?? 0, noLimit), noLimit, (limit) => void setLimit(chat.id, limit)))}
        >
          <span>
            {!spent ? (limit === null ? 'No limit' : limitName(limit)) : limit === null ? spent : spent.replace('about ', '')}
            {spent && limit !== null && <span className="of"> of {money(limit)}</span>}
          </span>
        </button>
      )}
    </>
  );
}

/** Always there, because it says what the agent does without asking. */
function ModeChip({ tabId }: { tabId: string }) {
  useEngine((state) => state.agents);
  useEngine((state) => state.chats.get(tabById(tabId)?.about ?? '')?.chat);
  useEngine((state) => {
    const chat = state.chats.get(tabById(tabId)?.about ?? '');
    return chat !== undefined && isWorking(chat);
  });
  useStart(tabId);
  // Otherwise it would say “Accept edits” while others ask nothing.
  const isTeamFull = useEngine((state) => {
    const lead = state.chats.get(tabById(tabId)?.about ?? '');
    return lead ? widerIn(lead, state.agents).wider.some((one) => one.mode === 'full' && one.isWorking) : false;
  });
  const mode = modeOf(tabById(tabId)!);
  const now = mode?.all.find(({ id }) => id === mode.nowId);
  if (!mode || !now) return null;
  const sandbox = mode.hasSandbox ? 'The sandbox is on for this project.' : undefined;
  return (
    <button
      type="button"
      className={cx('chip mode', now.kind === 'full' || isTeamFull ? 'full' : 'quiet')}
      aria-haspopup="menu"
      aria-label={[`Mode: ${now.name}`, isTeamFull && 'The team works in Full access'].filter(Boolean).join('. ')}
      aria-description={sandbox}
      data-tip={[`${now.name}. ${now.description}`, sandbox, isTeamFull && 'The team works in Full access.'].filter(Boolean).join(' ')}
      onClick={(event) => {
        const anchor = event.currentTarget;
        const team: MenuItem[] = isTeamFull
          ? [
              { head: 'This is for your agent. The team works in Full access.' },
              { text: 'How much the team asks', sub: 'Choose again for everyone who changes files.', icon: MODE_ICONS.full, run: () => pickTeamModes(tabById(tabId)!.about!, anchor, 'reply') },
            ]
          : [];
        openMenu(anchor, 'Mode', [...modeItems(mode.all, mode.nowId, mode.pick), ...(sandbox ? [{ head: sandbox }] : []), ...team]);
      }}
    >
      <Icon name={MODE_ICONS[isTeamFull ? 'full' : now.kind]} />
      <span>{isTeamFull ? 'Team: Full access' : now.name}</span>
    </button>
  );
}

export function Chip({
  icon,
  label,
  describedBy,
  tip,
  className,
  onOpen,
  children,
}: {
  icon?: IconName;
  tip?: string;
  className?: string;
  label?: string | undefined;
  describedBy?: string | undefined;
  onOpen: (anchor: HTMLElement) => void;
  children: string;
}) {
  return (
    <button type="button" className={cx('chip', className)} aria-haspopup="menu" aria-label={label} aria-describedby={describedBy} data-tip={tip} onClick={(event) => onOpen(event.currentTarget)}>
      {icon && <Icon name={icon} />}
      <span>{children}</span>
      {!icon && <Icon name="keyboard_arrow_down" />}
    </button>
  );
}
