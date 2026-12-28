import { useEffect } from 'react';
import { chatOf, toProblem, type Item, type StepItem, type Turn } from '../../protocol/index.ts';
import { Allowed } from '../chat/Ask.tsx';
import { Markdown } from '../chat/markdown/Markdown.tsx';
import { Notice } from '../chat/Notice.tsx';
import { otherModels, saidIn, turnsOf } from '../chat/turns.ts';
import { Work } from '../chat/Work.tsx';
import { loadChat, useEngine } from '../client.ts';
import { useProblem } from '../lib/problems.ts';
import { withNames } from '../lib/text.ts';

/** What another agent did, to read along: its turns that are about this. */
export function WorkOf({ workerId, name, isAbout }: { workerId: string; name: string; isAbout: (turn: Turn) => boolean }) {
  const chat = useEngine((state) => chatOf(state, workerId));
  const mustLoad = useEngine((state) => state.connection === 'online') && chat?.loaded === false;
  const [problem, setProblem] = useProblem();
  useEffect(() => {
    if (!mustLoad) return;
    loadChat(workerId).then(
      () => setProblem(null),
      (error: unknown) => setProblem(toProblem(error)),
    );
  }, [workerId, mustLoad, setProblem]);
  const views = chat?.loaded ? turnsOf(chat).filter(({ turn }) => isAbout(turn)) : [];
  return (
    <section>
      <h3>What {name} did</h3>
      {problem && <Notice problem={problem} />}
      {views.map(({ turn, items }) => (
        <div key={turn.id} className="turn">
          {saidIn(items).map((said) => {
            if (Array.isArray(said)) return <Allowed key={said[0]!.id} items={said} />;
            if (said.kind !== 'text' || said.from === 'user') return null; // What it had to do, or a question that stands in the chat.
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
