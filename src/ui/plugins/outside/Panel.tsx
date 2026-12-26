import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { toProblem, type Plugin, type Problem } from '../../../protocol/index.ts';
import { Icon } from '../../components/Icon.tsx';
import { iconOf, turn } from '../../manage/manage.ts';
import { Stage } from '../stage.ts';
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

/** A screen of a plugin from outside. It is a view of the app, which lies over this, below a bar that is always Puffin's. */
export function Panel({ plugin, file, origin: { projectId, chatId }, text = null, isInView, opens = null, isBeside, children }: PanelProps) {
  const { id: pluginId, manifest: { name } } = plugin;
  const { hash } = plugin.outside!;
  const element = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const stage = useRef<Stage | null>(null);
  const inView = useRef(isInView);
  const place = useRef(opens);
  const [panelId, setPanelId] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [round, setRound] = useState(0);
  // Each takes room, so one that nobody looked at does not begin. After that it stays as it is.
  const [wasInView, setWasInView] = useState(isInView);
  if (isInView && !wasInView) setWasInView(true);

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
      },
      (error: unknown) => !isOver && setProblem(toProblem(error)),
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
    own.set({ isInView: inView.current, isThere: true, isBusy: false });
    return () => {
      own.end();
      stage.current = null;
    };
  }, [panelId]);
  useLayoutEffect(() => {
    inView.current = isInView;
    stage.current?.set({ isInView, isThere: true, isBusy: false });
  }, [isInView]);

  const reload = () => {
    setProblem(null);
    setRound((now) => now + 1);
    element.current!.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.target !== event.currentTarget || !panelId) return;
    event.preventDefault();
    tellPanel('focus', { panelId });
  };

  return (
    <div className="webview">
      <div className="panelbar">
        <Icon name={iconOf(plugin.manifest)} />
        <b dir="auto">{name}</b>
        <small>Plugin</small>
        {children}
      </div>
      <div ref={element} className="webbody" role="group" aria-label={panelId ? `${name}. Enter goes into it.` : name} aria-busy={wasInView && !panelId && !problem} tabIndex={problem ? -1 : 0} data-first={(!problem && !isBeside) || undefined} onKeyDown={onKeyDown}>
        <img ref={picture} className="still" alt="" hidden={!panelId} />
        {problem && (
          <div className="empty" role="alert">
            <h2>{problem.message}</h2>
            {problem.fix && <p>{problem.fix}</p>}
            <div className="row">
              <button type="button" className="tonal" onClick={reload}>
                Reload
              </button>
              <button type="button" className="text" onClick={() => void turn(plugin, false)}>
                Turn off
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
