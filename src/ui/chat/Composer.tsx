import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { repositoriesOf, sourcesOf, waitsForUser, type Agent, type AgentModel, type ChatState, type ProjectRepository, type RoundItem, type WaitingMessage, WHEN_SPECIALISTS, WITH_SPECIALISTS, withSpecialistsOf, type WithSpecialists } from '../../protocol/index.ts';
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
import { attempt, modeOf, openFolder, problems, sendDraft, setLimit, setProblem, specialistsIn, startChat, stopTurn, takeBack } from './actions.ts';
import { choices, choose, draftFrom, drafts, lastChoice, newChatLimit, resolve, setDraft, type Start } from './drafts.ts';
import { canRead, linkIn } from '../plugins/git/github.ts';
import { takeAlong, undoPaste } from '../plugins/git/linking.ts';
import { PullLine, WhyItWaits } from '../plugins/git/PullPart.tsx';
import { PluginLines } from '../plugins/outside/slots.tsx';
import { addFiles, filesIn } from './add-files.ts';
import { DraftFiles } from './Files.tsx';
import { coming, files, namesOf } from './files.ts';
import { AddButton, DraftLinks } from './Linked.tsx';
import { links, namesOf as namesOfLinks } from './linked.ts';
import { limitChoices, limitItems, limitName, money, whyNoLimit } from './limit.ts';
import { Programs } from './Programs.tsx';
import { splitModels } from './models.ts';
import { MODE_ICONS, modeItems, nextMode } from './modes.ts';
import { Notice } from './Notice.tsx';
import { nameOfPointed, points, setPoint } from './pointed.ts';
import { PointedNote } from './PointedNote.tsx';
import { addItem, nameOf, openRepositories, placeOfTab } from './repositories.ts';
import { sending } from './sending.ts';
import { typesNow } from './take-focus.ts';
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
  const hasModes = useEngine((state) => state.agents.some(({ modes }) => modes.length > 0));

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!chat) void startChat(tabId);
    else {
      void sendDraft(key);
      onSend();
    }
    box.current?.focus();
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
    <form ref={form} className={cx('composer', chat && (chat.chat.repositories.length > 1 || chat.chat.repositories.some(({ worktree, branches }) => worktree && branches?.length) || hasFiles || hasLinks || isPointing || isLong) && 'stacked')} onSubmit={submit}>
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
        {isBusy && (
          <button type="button" className="send" aria-label="Stop" data-tip={hasTeam ? 'Stop all agents' : 'Stop the agent'} onClick={() => void stopTurn(key)}>
            <Icon name="stop" filled />
          </button>
        )}
        {(!isBusy || text.trim() || hasFiles || hasLinks) && (
          <button className="send" aria-label="Send" data-tip="Send">
            <Icon name="arrow_upward" />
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
  return (
    <>
      {untrusted && (
        <Trust key={untrusted.id} repository={untrusted} other={chat || isPlugin ? undefined : wayOut} onDone={onTrusted} />
      )}
      {shown && <Notice problem={shown} />}
      {chat && <PluginLines where="reply" projectId={chat.chat.projectId} chatId={chat.chat.id} />}
      {from && <p className="dim from">Some of this text is from the plugin {listed(from)}. Read it before you send it.</p>}
      {chat && chat.chat.waiting.length > 0 && <Waiting chat={chat} />}
      {chat && <Programs tabId={tabId} chat={chat} />}
      {chat && <PullLine chat={chat} />}
      <OnItsWay chatKey={chat?.chat.id ?? tabId} waiting={chat?.chat.waiting} />
    </>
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

function Waiting({ chat: state }: { chat: ChatState }) {
  const { chat } = state;
  const isBusy = isWorking(state);
  const isHeldUp = ofLastTurn(state).some(waitsForUser);
  const takesMessages = useEngine((state) => state.agents.find(({ id }) => id === chat.agentId)?.takesMessages ?? true);
  const round = holdingRound(state);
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
          <small className="dim">{!isBusy ? (round ? 'Waits' : 'Not sent') : isHeldUp ? 'Waits for your answer above' : takesMessages ? 'Waits for the agent' : 'Waits until the agent is done'}</small>
          <button type="button" className="icon" aria-label="Take back" data-tip="Take back" onClick={() => void takeBack(chat.id, message.id)}>
            <Icon name="undo" />
          </button>
        </li>
      ))}
      {!isBusy && round && <WhyItWaits round={round} />}
      {!isBusy && !round && (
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
  const withSpecialists = chosen ?? usual;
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
          icon="groups"
          className="folder"
          label={`When your agent may bring in specialists: ${nameOfChoice(withSpecialists)}`}
          onOpen={(anchor) => openMenu(anchor, WHEN_SPECIALISTS, specialistItems(tabId))}
        >
          {CHOSEN[withSpecialists]}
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

function specialistItems(tabId: string): MenuItem[] {
  const choice = specialistsIn(tabById(tabId)!);
  if (!choice) return [];
  return [{ head: WHEN_SPECIALISTS }, ...WITH_SPECIALISTS.map(({ id, name, about }): MenuItem => ({ text: name, sub: about, checked: id === choice.now, run: () => choice.pick(id) }))];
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

const DEFAULT_EFFORT = 'Default effort';
export const effortName = (agent: Agent, modelId: string, effortId: string | null) =>
  agent.models.find((model) => model.id === modelId)?.efforts.find((effort) => effort.id === effortId)?.name ?? DEFAULT_EFFORT;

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
  const label = [model?.name, effort, special].filter(Boolean).join(', ');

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
      ...specialistItems(tabId),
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
          className="chip quiet model"
          aria-haspopup="menu"
          aria-label={`Model: ${label}`}
          data-tip={isOneOfMany ? `${agent.name}: ${label}` : label}
          onClick={(event) => pickModel(event.currentTarget)}
        >
          <Icon name="tune" />
          <span>
            {name}
            {effort && <span className="effort">, {effort}</span>}
            {special && <span className="effort">, {special}</span>}
          </span>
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
  const mode = modeOf(tabById(tabId)!);
  const now = mode?.all.find(({ id }) => id === mode.nowId);
  if (!mode || !now) return null;
  const sandbox = mode.hasSandbox ? 'The sandbox is on for this project.' : undefined;
  return (
    <button
      type="button"
      className={cx('chip mode', now.kind === 'full' ? 'full' : 'quiet')}
      aria-haspopup="menu"
      aria-label={`Mode: ${now.name}`}
      aria-description={sandbox}
      data-tip={[`${now.name}. ${now.description}`, sandbox].filter(Boolean).join(' ')}
      onClick={(event) => openMenu(event.currentTarget, 'Mode', [...modeItems(mode.all, mode.nowId, mode.pick), ...(sandbox ? [{ head: sandbox }] : [])])}
    >
      <Icon name={MODE_ICONS[now.kind]} />
      <span>{now.name}</span>
    </button>
  );
}

export function Chip({
  icon,
  label,
  tip,
  className,
  onOpen,
  children,
}: {
  icon?: IconName;
  tip?: string;
  className?: string;
  label?: string | undefined;
  onOpen: (anchor: HTMLElement) => void;
  children: string;
}) {
  return (
    <button type="button" className={cx('chip', className)} aria-haspopup="menu" aria-label={label} data-tip={tip} onClick={(event) => onOpen(event.currentTarget)}>
      {icon && <Icon name={icon} />}
      <span>{children}</span>
      {!icon && <Icon name="keyboard_arrow_down" />}
    </button>
  );
}
