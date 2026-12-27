import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { sendPointed, startPointed } from '../../chat/actions.ts';
import { nameOfPointed } from '../../chat/pointed.ts';
import { PointedFacts } from '../../chat/PointedNote.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { enter } from '../../lib/motion.ts';
import { isInView, openTab } from '../../panes/workspace.ts';
import { showSnack } from '../../shell/state.ts';
import { zoom } from '../../shell/zoom.ts';
import type { Page } from '../../../protocol/index.ts';
import { letGo, withSource, type Chosen } from './point.ts';

const PROPOSALS = ['Make it bigger', 'Rounder corners', 'Make it blue'];
const GAP = 12;
const RIM = 10;

/** The page as it was when the user chose something in it, with that outlined, and the question what should change. */
export function PointCard({ page, chosen }: { page: Page; chosen: Chosen }) {
  const { still, box, pointed } = chosen;
  const frame = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLFormElement>(null);
  const [text, setText] = useState('');
  const [isOpen, setOpen] = useState(false);
  const title = useEngine(({ chats }) => chats.get(page.chatId ?? '')?.chat.title);
  // The box is in the pixels of the view, and the window has larger ones when the user zoomed in.
  const [factor] = useState(() => 1 / zoom.get());
  const [x, y, width, height] = [box.x, box.y, box.width, box.height].map((value) => value * factor) as [number, number, number, number];

  // Below what was chosen, or above it, and always within the page.
  useLayoutEffect(() => {
    const place = () => {
      const own = card.current!;
      const { clientWidth, clientHeight } = frame.current!;
      const below = y + height + GAP;
      const top = below + own.offsetHeight <= clientHeight - RIM ? below : y - GAP - own.offsetHeight;
      own.style.left = `${Math.max(RIM, Math.min(x, clientWidth - own.offsetWidth - RIM))}px`;
      own.style.top = `${Math.max(RIM, Math.min(top, clientHeight - own.offsetHeight - RIM))}px`;
    };
    place();
    const sizes = new ResizeObserver(place);
    for (const one of [frame.current!, card.current!]) sizes.observe(one);
    return () => sizes.disconnect();
  }, [x, y, height]);
  useLayoutEffect(() => {
    enter(card.current!, 'grow');
    card.current!.querySelector('input')!.focus({ preventScroll: true });
  }, []);

  const send = async (words: string) => {
    if (!words.trim()) return;
    letGo(page.id);
    const { chatId } = page;
    const found = await withSource(page, chosen);
    if (!chatId || title === undefined) return startPointed(page.projectId, words, found);
    const isSent = await sendPointed(chatId, words, found);
    if (!isSent) openTab('chat', chatId, { isBeside: true });
    else if (!isInView('chat', chatId)) showSnack(`Sent to “${title}”.`);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(text);
  };

  return (
    <div ref={frame} className="frozen">
      {still && <img src={still} alt="" />}
      <i className="outline" style={{ left: x, top: y, width, height }} />
      <form ref={card} className="pin" aria-label={`What should change about ${nameOfPointed(pointed)}?`} onSubmit={submit}>
        <div className="pin-head">
          <button type="button" className="fold" aria-expanded={isOpen} data-tip="What the agent gets with your words" onClick={() => setOpen(!isOpen)}>
            <Icon name="chevron_right" />
            <b>{nameOfPointed(pointed)}</b>
          </button>
          <code>{pointed.component ?? pointed.tag}</code>
          <button type="button" className="icon" aria-label="Close" data-tip="Go on without it" onClick={() => letGo(page.id)}>
            <Icon name="close" />
          </button>
        </div>
        {isOpen && <PointedFacts pointed={pointed} />}
        <div className="pin-ask">
          <input className="input" aria-label="What should change?" placeholder="What should change?" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />
          <button className="send" aria-label="Send" data-tip="Send" disabled={!text.trim()}>
            <Icon name="arrow_upward" />
          </button>
        </div>
        <div className="row">
          {PROPOSALS.map((words) => (
            <button key={words} type="button" className="chip" onClick={() => void send(words)}>
              {words}
            </button>
          ))}
        </div>
        <p className="dim">Goes to {title === undefined ? 'a new chat' : `“${title}”`}</p>
      </form>
    </div>
  );
}
