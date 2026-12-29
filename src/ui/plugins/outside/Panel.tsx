import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { toProblem, type Plugin, type PluginAsk, type Problem } from '../../../protocol/index.ts';
import { request, useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { cx } from '../../lib/text.ts';
import { iconOf, turn } from '../../manage/manage.ts';
import { Stage } from '../stage.ts';
import { AskQuestion } from './AskQuestion.tsx';
import { askPanel, shown, tellPanel, type PanelPlace } from './panels.ts';

/** Where the user has it open. All that it can ask is about this. */
export interface Origin {
  projectId: string | null;
  chatId: string | null;
}

interface PanelProps {
  plugin: Plugin;
  /** One of its .html files. */
  file: string;
  origin: Origin;
  /** Of the code block whose button opened it. */
  text?: string | null;
  isInView: boolean;
  /** Where it is, for its notifications. */
  opens?: PanelPlace | null;
  /** What the user came for is beside it, such as the message box of a new chat. */
  isBeside?: boolean;
  /** In the bar with its name, such as the way back to the screen that it stands in for. */
  children?: ReactNode;
}

/** A screen of a plugin from outside, below a bar that is always Puffin's. */
export function Panel({ plugin, children, ...rest }: PanelProps) {
  const { name } = plugin.manifest;
  const [panelId, setPanelId] = useState<string | null>(null);
  const ask = useAskOf(panelId);
  const stop = (ask: PluginAsk, button: HTMLElement) => {
    button.closest('.webview')!.querySelector<HTMLElement>('.webbody')!.focus(); // The button goes away with what it stops.
    // One that just ended is not there to stop.
    request('stopPluginAsk', { askId: ask.id }).catch(() => {});
  };
  return (
    <div className="webview">
      <div className="panelbar">
        <Icon name={iconOf(plugin.manifest)} />
        <b dir="auto">{name}</b>
        <small>Plugin</small>
        {ask?.state === 'works' && (
          <>
            <span className="asking" role="status">
              {ask.agentName} is answering…
            </span>
            <button type="button" className="text" onClick={({ currentTarget }) => stop(ask, currentTarget)}>
              Stop
            </button>
          </>
        )}
        {children}
      </div>
      <PanelView pluginId={plugin.id} hash={plugin.outside!.hash} name={name} onPanel={setPanelId} {...rest}>
        <button type="button" className="text" onClick={() => void turn(plugin, false)}>
          Turn off
        </button>
      </PanelView>
    </div>
  );
}

const useAskOf = (panelId: string | null) => useEngine(({ pluginAsks }) => pluginAsks.find((one) => one.panelId === panelId));

interface PanelViewProps extends Omit<PanelProps, 'plugin'> {
  pluginId: string;
  hash: string;
  name: string;
  /** Dark in a light window, or the other way round. */
  isOther?: boolean;
  /** It opens, but nobody sees it yet. */
  isWaiting?: boolean;
  /** It is there, or it never will be. */
  onThere?: () => void;
  /** Which one the app opened, or null when it is gone. */
  onPanel?: (panelId: string | null) => void;
  /** Beside "Reload", when it ended. */
  children?: ReactNode;
}

/** The screen itself. It is a view of the app, which lies over this. */
export function PanelView({ pluginId, hash, name, file, origin: { projectId, chatId }, text = null, isInView, opens = null, isBeside, isOther = false, isWaiting = false, onThere, onPanel, children }: PanelViewProps) {
  const element = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const stage = useRef<Stage | null>(null);
  const isSeen = isInView && !isWaiting;
  const inView = useRef(isSeen);
  const there = useRef(onThere);
  const wasOther = useRef(false);
  const place = useRef(opens);
  const [panelId, setPanelId] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [round, setRound] = useState(0);
  // Each takes room, so one that nobody looked at does not begin. After that it stays as it is.
  const [wasInView, setWasInView] = useState(isInView);
  if (isInView && !wasInView) setWasInView(true);
  const ask = useAskOf(panelId);
  const isAsking = ask?.state === 'asks';
  const asking = useRef(isAsking);
  useEffect(() => onPanel?.(panelId), [onPanel, panelId]);

  useEffect(() => {
    if (!wasInView) return;
    let isOver = false;
    let own: string | null = null;
    const end = () => {
      if (own) shown.delete(own);
      setPanelId(null);
    };
    askPanel('open', { pluginId, hash, file, projectId, chatId, text }).then(
      ({ panelId: id }) => {
        if (isOver) return tellPanel('close', { panelId: id });
        own = id;
        shown.set(id, {
          element: element.current!,
          opens: place.current,
          ended(event) {
            end();
            setProblem(event.problem);
          },
        });
        setPanelId(id);
        there.current?.();
      },
      (error: unknown) => {
        if (isOver) return;
        setProblem(toProblem(error));
        there.current?.();
      },
    );
    return () => {
      isOver = true;
      if (own && shown.has(own)) tellPanel('close', { panelId: own });
      end();
    };
  }, [wasInView, pluginId, hash, file, projectId, chatId, text, round]);

  useLayoutEffect(() => {
    if (!panelId) return;
    const own = (stage.current = new Stage({ place: (at) => tellPanel('place', { panelId, at }), still: async () => (await askPanel('still', { panelId })).picture }, element.current!, picture.current!));
    own.set({ isInView: inView.current, isThere: true, isBusy: false, isUnder: asking.current });
    return () => {
      own.end();
      stage.current = null;
    };
  }, [panelId]);
  useLayoutEffect(() => {
    inView.current = isSeen;
    asking.current = isAsking;
    stage.current?.set({ isInView: isSeen, isThere: true, isBusy: false, isUnder: isAsking });
  }, [isSeen, isAsking]);
  // For what stands behind the question, also when nobody saw it go.
  useEffect(() => {
    if (isAsking) stage.current?.changed();
  }, [isAsking]);
  useEffect(() => {
    there.current = onThere;
  }, [onThere]);
  useEffect(() => {
    if (!panelId) wasOther.current = false;
    else if (isOther !== wasOther.current) {
      wasOther.current = isOther;
      tellPanel('dress', { panelId, isOther });
      stage.current?.changed();
    }
  }, [panelId, isOther]);

  const reload = () => {
    setProblem(null);
    setRound((now) => now + 1);
    element.current!.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.target !== event.currentTarget || !panelId || isAsking) return;
    event.preventDefault();
    tellPanel('focus', { panelId });
  };

  return (
    <div ref={element} className={cx('webbody', isAsking && 'asked')} role="group" aria-label={panelId && !isAsking ? `${name}. Enter goes into it.` : name} aria-busy={wasInView && !panelId && !problem} tabIndex={problem || isAsking ? -1 : 0} data-first={(!problem && !isBeside && !isAsking) || undefined} onKeyDown={onKeyDown}>
      <img ref={picture} className="still" alt="" hidden={!panelId} />
      {isAsking && <AskQuestion key={ask.id} ask={ask} isInView={isSeen} panel={element} />}
      {problem && (
        <div className="empty" role="alert">
          <h2>{problem.message}</h2>
          {problem.fix && <p>{problem.fix}</p>}
          <div className="row">
            <button type="button" className="tonal" onClick={reload}>
              Reload
            </button>
            {children}
          </div>
        </div>
      )}
    </div>
  );
}
