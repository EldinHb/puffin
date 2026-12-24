import { useEffect, useState } from 'react';
import { chatStatus, needsYou, PRODUCT, toProblem, type Item, type Problem } from '../protocol/index.ts';
import { loadChat, request, useEngine } from './client.ts';

// A bare page that proves the route from window to agent and back. The real design replaces it.

export function App() {
  const state = useEngine((state) => state);
  const [chatId, setChatId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);

  const current = chatId ? state.chats.get(chatId) : undefined;
  const project = state.projects[0];
  const agent = state.agents[0];
  const turn = current?.turns.at(-1);

  useEffect(() => {
    if (chatId) loadChat(chatId).catch((error: unknown) => setProblem(toProblem(error)));
  }, [chatId]);

  const run = (work: () => Promise<unknown>) => {
    setProblem(null);
    work().catch((error: unknown) => setProblem(toProblem(error)));
  };

  const openFolder = async () => {
    const folder = await window.puffin.chooseFolder();
    if (folder) await request('addProject', { folder });
  };

  const send = async () => {
    if (chatId) {
      await request('sendMessage', { chatId, text: draft });
    } else if (project && agent?.defaultModelId) {
      const choice = { agentId: agent.id, modelId: agent.defaultModelId, effortId: null };
      const started = await request('startChat', { projectId: project.id, ...choice, text: draft });
      setChatId(started.chatId);
    }
    setDraft('');
  };

  const shown = problem ?? state.problem;

  return (
    <main style={{ font: '15px/1.5 system-ui', maxWidth: 720, margin: '24px auto' }}>
      <h1>{PRODUCT}</h1>
      <p>
        <span data-testid="connection">{state.connection}</span>, needs you: {needsYou(state).length}
      </p>
      {shown && (
        <p role="alert">
          {shown.message} {shown.fix}
        </p>
      )}

      {project && project.trustedAt === null && (
        <p>
          Trust {project.name}? It brings {project.brings.map((one) => one.name).join(', ') || 'nothing special'}.{' '}
          <button onClick={() => run(() => request('trustProject', { projectId: project.id, brings: project.brings }))}>Trust</button>
        </p>
      )}

      <nav aria-label="Chats">
        <button onClick={() => run(openFolder)}>Open folder</button> {project?.name}{' '}
        <button onClick={() => setChatId(null)}>New chat</button>
        <ul>
          {[...state.chats.values()].map((chat) => (
            <li key={chat.chat.id}>
              <button onClick={() => setChatId(chat.chat.id)}>{chat.chat.title}</button> {chatStatus(chat).text}
            </li>
          ))}
        </ul>
      </nav>

      {current && (
        <section aria-label="Chat">
          {current.items.map((item) => (
            <ItemView key={item.id} item={item} run={run} />
          ))}
          <p data-testid="status">{chatStatus(current).text}</p>
          {turn?.problem && (
            <p>
              {turn.problem.message} {turn.problem.fix}
            </p>
          )}
          {turn?.state === 'working' && (
            <button onClick={() => run(() => request('stopTurn', { chatId: current.chat.id }))}>Stop</button>
          )}
          {(turn?.state === 'stopped' || turn?.state === 'failed') && (
            <button onClick={() => run(() => request('continueChat', { chatId: current.chat.id }))}>Continue</button>
          )}
        </section>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          run(send);
        }}
      >
        <input aria-label="Message" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button disabled={!project || !agent}>Send</button>
      </form>
    </main>
  );
}

function ItemView({ item, run }: { item: Item; run: (work: () => Promise<unknown>) => void }) {
  switch (item.kind) {
    case 'text':
      return <pre style={{ whiteSpace: 'pre-wrap', fontWeight: item.from === 'user' ? 600 : 400 }}>{item.text}</pre>;
    case 'step':
      return (
        <p>
          {item.title}: <code>{item.detail}</code> ({item.state}) {item.output}
        </p>
      );
    case 'approval': {
      const answer = (allowed: boolean) => run(() => request('answerApproval', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, allowed }));
      return (
        <fieldset>
          <legend>{item.title}</legend>
          <code>{item.detail}</code> {item.reason}{' '}
          {item.state === 'open' ? (
            <>
              <button onClick={() => answer(true)}>Allow</button> <button onClick={() => answer(false)}>Don’t allow</button>
            </>
          ) : (
            (item.allowed === null ? 'Expired' : item.allowed ? 'Allowed' : 'Not allowed')
          )}
        </fieldset>
      );
    }
    case 'question': {
      const answer = (choice: string) =>
        run(() => request('answerQuestion', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, choices: [choice], text: null }));
      return (
        <fieldset>
          <legend>{item.question}</legend>
          {item.state === 'open'
            ? item.options.map(({ label }) => (
                <button key={label} onClick={() => answer(label)}>
                  {label}
                </button>
              ))
            : (item.answer?.choices.join(', ') ?? 'Expired')}
        </fieldset>
      );
    }
    case 'result':
      return (
        <ul>
          {item.files.map((file) => (
            <li key={file.path}>
              {file.path} +{file.added} −{file.removed}
            </li>
          ))}
        </ul>
      );
  }
}
