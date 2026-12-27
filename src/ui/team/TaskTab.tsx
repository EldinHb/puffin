import { useEffect, useRef } from 'react';
import { toProblem, type Item, type StepItem, type Task, type TestRun } from '../../protocol/index.ts';
import { DiffFile } from '../changes/DiffFile.tsx';
import { fileKey } from '../changes/open.ts';
import { goToAsk, openChat } from '../chat/actions.ts';
import { Allowed } from '../chat/Ask.tsx';
import { FileButtons } from '../chat/Files.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { Notice } from '../chat/Notice.tsx';
import { FileFacts, Tests } from '../chat/Result.tsx';
import { otherModels, saidIn, turnsOf } from '../chat/turns.ts';
import { Work } from '../chat/Work.tsx';
import { loadChat, request, useEngine } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import { useProblem } from '../lib/problems.ts';
import { withNames } from '../lib/text.ts';
import type { Tab } from '../panes/workspace.ts';
import { Messages, StopOne, useMembers, useMessages } from './AgentsTab.tsx';
import { useMade } from './follow.ts';
import { rowOf } from './members.ts';
import { taskOf } from './open.ts';

/** One task of a team: what has to be done, what came of it, and every step. */
export function TaskTab({ tab: { about } }: { tab: Tab }) {
  const task = useEngine((state) => taskOf(about, state)?.task);
  const row = useMade((state) => {
    const found = taskOf(about, state);
    return found && rowOf(found.lead, found.task);
  });
  const scroller = useRef<HTMLDivElement>(null);
  const members = useMembers(task?.chatId ?? '');
  const { messages, problem } = useMessages(task?.chatId ?? '');
  const isTeamAtWork = useEngine((state) => state.chats.get(task?.chatId ?? '')?.chat.team?.state === 'working');
  const title = useEngine((state) => state.chats.get(task?.chatId ?? '')?.chat.title);
  if (!task || !row) return null; // The tab is about to close.
  const { status, worker, look, asks } = row;
  const own = messages?.filter(({ taskId }) => taskId === task.id) ?? [];
  const member = members.find(({ chat }) => chat.id === task.workerId);
  const isAtIt = member?.chat.lead?.taskId === task.id;
  return (
    <div className="scroll" ref={scroller} tabIndex={0} data-first role="region" aria-label="Task">
      <div className="col taskpage">
        <h2>{task.title}</h2>
        <div className="row">
          <AgentMark {...look} isWorking={status.state === 'working'} />
          <p>
            <b>{worker}</b> · {status.text}
          </p>
          <span className="grow" />
          <button type="button" className={asks ? 'filled' : 'text'} data-tip={title} onClick={() => (asks ? goToAsk(task.chatId, asks) : openChat(task.chatId))}>
            {!asks ? 'Go to the chat' : status.column === 'finish' ? 'Go to the result' : 'Go to the question'}
          </button>
          {member && isAtIt && isTeamAtWork && <StopOne chatId={task.chatId} workerId={task.workerId} name={worker} isWorking={member.isWorking} isStopped={member.isStopped} />}
        </div>
        <section>
          <h3>What has to be done</h3>
          <Markdown text={withNames(task.text)} isStreaming={false} />
          <FileButtons files={task.files} />
        </section>
        {task.question && (
          <section>
            <h3>{worker} asks the lead</h3>
            <Markdown text={withNames(task.question)} isStreaming={false} />
          </section>
        )}
        {task.findings.length > 0 && <Findings task={task} />}
        {task.summary && (
          <section>
            <h3>What {worker} says about it</h3>
            <Markdown text={withNames(task.summary)} isStreaming={false} />
          </section>
        )}
        <Check task={task} />
        <Changes task={task} scroller={scroller} />
        {problem && <Notice problem={problem} />}
        {own.length > 0 && (
          <section className="talk">
            <h3>Messages about it</h3>
            <Messages messages={own} members={members} />
          </section>
        )}
        {task.startedAt !== null && <Steps task={task} worker={worker} />}
      </div>
    </div>
  );
}

const Findings = ({ task: { findings } }: { task: Task }) => (
  <section>
    <h3>What the reviewer found</h3>
    <ul className="found">
      {findings.map(({ text, isSolved }, index) => (
        <li key={index}>
          <Icon name={isSolved ? 'check' : 'error'} className={isSolved ? 'good' : 'bad'} />
          <div>
            <Markdown text={withNames(text)} isStreaming={false} />
            <small className="dim">{isSolved ? 'Solved' : 'Still open'}</small>
          </div>
        </li>
      ))}
    </ul>
  </section>
);

/** What Puffin saw when the task was handed in. */
function Check({ task: { check, waitsFor } }: { task: Task }) {
  if (!check || (!check.clashes.length && !check.tests.length)) return null;
  return (
    <section>
      <h3>The last check</h3>
      {check.clashes.length > 0 && (
        <p>
          It clashed with what others did, in{' '}
          {check.clashes.map((path, index) => (
            <span key={path}>
              {index > 0 && ', '}
              <code>{path}</code>
            </span>
          ))}
          .
        </p>
      )}
      {check.tests.map(({ repositoryId, ...tests }) => (tests.state === 'running' ? <p key={repositoryId} className="dim">{waitsFor ? 'The tests wait for their turn' : 'Running the tests'}</p> : <Tests key={repositoryId} tests={tests satisfies TestRun} />))}
    </section>
  );
}

function Changes({ task: { id: taskId, changes, handedInAt, takenInAt }, scroller }: { task: Task; scroller: React.RefObject<HTMLDivElement | null> }) {
  const repositories = useEngine((state) => state.repositories);
  const files = changes.flatMap(({ files }) => files);
  if (!files.length) return null;
  return (
    <section className="changed">
      <h3>What it changed</h3>
      {changes.map(({ repositoryId, files }) => (
        <div key={repositoryId}>
          {changes.length > 1 && <h4>{repositories.find(({ id }) => id === repositoryId)?.name}</h4>}
          {files.map((file) => (
            <DiffFile
              key={file.path}
              id={fileKey(repositoryId, file.path)}
              path={file.path}
              facts={
                <>
                  {file.change !== 'changed' && <small className="dim">{file.change === 'added' ? 'New' : 'Deleted'}</small>}
                  <FileFacts file={file} />
                  <Delta added={file.added} removed={file.removed} />
                </>
              }
              size={file.added + file.removed}
              version={`${handedInAt} ${takenInAt} ${file.added} ${file.removed}`}
              load={() => request('loadTaskDiff', { taskId, repositoryId, path: file.path })}
              canRun={file.canRun}
              scroller={scroller}
            />
          ))}
        </div>
      ))}
    </section>
  );
}

/** The turns of the worker from the start of this task to the start of its next one. */
function Steps({ task, worker }: { task: Task; worker: string }) {
  const chat = useEngine((state) => taskOf(`${task.chatId}/${task.id}`, state)?.worker);
  const until = useEngine((state) => Math.min(...(state.chats.get(task.chatId)?.team?.tasks ?? []).flatMap((one) => (one.workerId === task.workerId && one.startedAt !== null && one.startedAt > task.startedAt! ? [one.startedAt] : []))));
  const mustLoad = useEngine((state) => state.connection === 'online') && chat?.loaded === false;
  const [problem, setProblem] = useProblem();
  useEffect(() => {
    if (!mustLoad) return;
    loadChat(task.workerId).then(
      () => setProblem(null),
      (error: unknown) => setProblem(toProblem(error)),
    );
  }, [task.workerId, mustLoad, setProblem]);
  const views = chat?.loaded ? turnsOf(chat).filter(({ turn: { startedAt } }) => startedAt >= task.startedAt! && startedAt < until) : [];
  return (
    <section>
      <h3>What {worker} did</h3>
      {problem && <Notice problem={problem} />}
      {views.map(({ turn, items }) => (
        <div key={turn.id} className="turn">
          {saidIn(items).map((said) => {
            if (Array.isArray(said)) return <Allowed key={said[0]!.id} items={said} />;
            if (said.kind !== 'text' || said.from === 'user') return null; // The text of the task, or a question that stands in the chat.
            return (
              <div key={said.id} className="msg">
                <Markdown text={withNames(said.text)} isStreaming={turn.state === 'working' && said === items.at(-1)} />
              </div>
            );
          })}
          <div className="msg">
            <Work turn={turn} steps={items.filter((item): item is StepItem => item.kind === 'step')} others={otherModels(turn, items)} isWaiting={isAsking(items)} />
          </div>
          {turn.problem && <Notice problem={turn.problem} />}
        </div>
      ))}
    </section>
  );
}

/** It waits for the user, in the chat. */
const isAsking = (items: Item[]) => items.some((item) => item.kind === 'approval' && item.state === 'open');
