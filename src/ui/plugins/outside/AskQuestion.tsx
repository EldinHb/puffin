import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { PRODUCT, toProblem, type PluginAsk } from '../../../protocol/index.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Exact, ReadAll } from '../../chat/Exact.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { request } from '../../client.ts';
import { FixedIcon } from '../../components/Icon.tsx';
import { arrived } from '../../lib/arrivals.ts';
import { useProblem } from '../../lib/problems.ts';

// The question of a panel to an agent. A panel can draw anything, so this is never in it: Puffin draws it in its place,
// with the fixed look of approvals, while the panel itself is put away.

export function AskQuestion({ ask, isInView, panel }: { ask: PluginAsk; isInView: boolean; /** The place of the panel, which has the focus again after the answer. */ panel: RefObject<HTMLElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useProblem();
  const [isBusy, setBusy] = useState(false);

  // To No, and never away from who is doing something elsewhere.
  useEffect(() => {
    if (!isInView) return;
    arrived(box.current!.firstElementChild!); // A click that was meant for something else does nothing.
    const at = document.activeElement;
    if (at === document.body || panel.current!.closest('.webview')!.contains(at)) no.current!.focus({ preventScroll: true });
  }, [isInView, panel]);
  // Before the buttons go away with the focus.
  useLayoutEffect(() => {
    const own = box.current!;
    const back = panel.current!;
    return () => {
      if (own.contains(document.activeElement)) back.focus({ preventScroll: true });
    };
  }, [panel]);

  const answer = async (allowed: boolean) => {
    if (isBusy) return;
    setBusy(true);
    setProblem(null);
    try {
      await request('answerPluginAsk', { askId: ask.id, allowed });
    } catch (error) {
      const found = toProblem(error);
      if (found.code !== 'already-answered') setProblem(found); // Then it is about to go away.
      setBusy(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    void answer(false);
  };

  return (
    <div ref={box} className="panelquestion" tabIndex={-1} onKeyDown={onKeyDown}>
      <Entering as="section" kind="grow" className="approval" id={ask.id} label="Approval">
        <p className="by">
          <FixedIcon name="shield" /> {PRODUCT} asks for your approval
        </p>
        <h3>
          Let the plugin “<Exact text={ask.pluginName} />” ask {ask.agentName}?
        </h3>
        <p>
          It asks the model {ask.modelName}. That uses your subscription, and the text goes to the maker of your agent.
        </p>
        <p>The agent only sends text back to the plugin. It can do nothing else.</p>
        <p className="why">The plugin wrote this text, not you. All of it goes along:</p>
        {/* Exact and whole, as an approval: a long one says that there is more, and nothing in it turns another part around. */}
        <ReadAll label="The text that goes along">
          <pre>
            <Exact text={ask.text} />
          </pre>
        </ReadAll>
        {problem && <Notice problem={problem} />}
        <div className="answers">
          <button ref={no} type="button" data-first aria-disabled={isBusy || undefined} onClick={() => void answer(false)}>
            No
          </button>
          <button type="button" className="yes" aria-disabled={isBusy || undefined} onClick={() => void answer(true)}>
            Allow once
          </button>
        </div>
      </Entering>
    </div>
  );
}
