import { typedSince } from '../../lib/text.ts';
import { placeIn, textInputs } from './far-input.ts';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { toProblem, type Attachment, type Choices, type Method, type Page, type PageInput, type PageLine, type PagePicture, type Params, type Result } from '../../../protocol/index.ts';
import { request, useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { macName } from '../../lib/here.ts';
import { IS_MAC } from '../../commands/prefix.ts';
import { showOver } from '../../lib/focus.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { openMenu, showSnack, type MenuItem } from '../../shell/state.ts';
import { screen } from '../../theme/screen.ts';
import { asks, downloads, fields } from './pages.ts';
import { nameOfPage } from './words.ts';

// A page of the browser of the other computer: pictures of it come, and what the user does goes back.

/** The pages that are shown as text, and that text. */
const asText = createStore<ReadonlyMap<string, PageLine[]>>(new Map());

export async function showAsText(pageId: string) {
  const read = await ask('readPage', { pageId });
  if (read) asText.set((now) => new Map(now).set(pageId, read.lines));
}
const showPicture = (pageId: string) => asText.set((now) => new Map([...now].filter(([id]) => id !== pageId)));

/** As on the Mac, this long before a second tap is a new one. */
const DOUBLE = 400;
const LONG = 500;
/** A finger that moved less than this did not scroll. */
const STILL = 8;

/** What cannot be done right now says so once; a page that just changed its size says nothing. */
async function ask<M extends Method>(method: M, params: Params<M>): Promise<Result<M> | null> {
  try {
    return await request(method, params);
  } catch (error) {
    const { code, message, fix } = toProblem(error);
    if (code !== 'outdated' && code !== 'app-closed') showSnack([message, fix].filter(Boolean).join(' '));
    return null;
  }
}

export function Closed() {
  const mac = macName()!;
  const [isAsked, setAsked] = useState(false);
  return (
    <div className="empty" role="status">
      <h2>Puffin is closed on {mac}</h2>
      <p>The Puffin app there draws the pages. Open it on {mac}, and this goes on by itself. Until then your agents cannot use the browser either.</p>
      <button
        type="button"
        className="tonal"
        disabled={isAsked}
        onClick={() => {
          setAsked(true);
          void ask('openApp', {}).then((done) => done || setAsked(false));
        }}
      >
        {isAsked ? 'Opening…' : 'Open Puffin there'}
      </button>
    </div>
  );
}

interface Zoom {
  by: number;
  x: number;
  y: number;
}
const UNZOOMED: Zoom = { by: 1, x: 0, y: 0 };

/** The live picture of a page, and all that goes with using it from here. */
export function FarPage({ page, isInView }: { page: Page; isInView: boolean }) {
  const { afar } = window.puffin;
  const pageId = page.id;
  const box = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const shape = useRef({ width: 0, height: 0 });
  const [picture, setPicture] = useState<Pick<PagePicture, 'sizedBy'> | null>(null);
  const [isSlow, setSlow] = useState(false);
  const [zoom, setZoom] = useState(UNZOOMED);
  const [isInside, setInside] = useState(false);
  const [choices, setChoices] = useState<Choices | null>(null);
  /** A tap can move the caret, so what typing counts from starts again, and it opens typing that was done with. */
  const [typing, setTyping] = useState({ taps: 0, isDone: false });
  const lines = useStore(asText, (all) => all.get(pageId));
  const field = useStore(fields, (all) => all.get(pageId) ?? null);
  const isTouch = useStore(screen, (now) => now.isTouch);
  const sizer = useEngine(({ remote }) => remote?.devices.find(({ id }) => id === picture?.sizedBy)?.name);
  const mac = macName()!;

  /** False when it did not get there. */
  const send = async (input: PageInput): Promise<boolean> => {
    if (input.type === 'click' || (input.type === 'mouse' && input.does === 'down')) setTyping(({ taps }) => ({ taps: taps + 1, isDone: false }));
    const done = await ask('inputPage', { pageId, input });
    if (done?.choices) setChoices(done.choices);
    return done !== null;
  };

  // Only what is in view is followed.
  useEffect(() => {
    if (!isInView) return;
    const element = box.current!;
    const size = () => ({ width: Math.min(4000, Math.max(100, Math.round(element.clientWidth))), height: Math.min(4000, Math.max(100, Math.round(element.clientHeight))), scale: Math.min(2, devicePixelRatio) });
    const followed = afar!.followPage(
      pageId,
      size(),
      async (next) => {
        const ready = new Image();
        ready.src = next.picture;
        try {
          await ready.decode();
        } catch (error) {
          // The one before is of another moment, or of another size: nobody may click in it.
          shape.current = { width: 0, height: 0 };
          setPicture(null);
          throw error;
        }
        shape.current = { width: next.width, height: next.height };
        image.current!.src = next.picture;
        setSlow(false);
        setPicture({ sizedBy: next.sizedBy });
      },
      (problem) => showSnack([problem.message, problem.fix].filter(Boolean).join(' ')),
    );
    const sizes = new ResizeObserver(() => element.clientWidth && followed.resize(size()));
    sizes.observe(element);
    return () => {
      sizes.disconnect();
      followed.end();
    };
  }, [pageId, isInView, afar]);

  // A page that is loading and sends no picture: the connection is slow.
  useEffect(() => {
    if (!page.isLoading) return;
    const timer = setTimeout(() => setSlow(true), 5000);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [page.isLoading, picture]);

  /** From a place on this screen to one in the page, which the picture shows as large as it fits. */
  const inPage = (event: { clientX: number; clientY: number }) => placeIn(image.current!.getBoundingClientRect(), shape.current, event);
  usePointers(box, { inPage, send, zoom: setZoom, isReady: () => shape.current.width > 0 });

  const held = (event: KeyboardEvent) => ({ shift: event.shiftKey, option: event.altKey, control: IS_MAC && event.ctrlKey, command: IS_MAC ? event.metaKey : event.ctrlKey });
  const copy = async (isCut: boolean) => {
    const done = await ask('copyInPage', { pageId, isCut });
    if (done?.text) await navigator.clipboard.writeText(done.text).catch(() => showSnack('This browser does not let Puffin copy.'));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isInside) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      composer.current?.focus();
      return setInside(true);
    }
    // What is being composed goes into our own field, which says what came of it.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === 'Dead') return;
    const command = IS_MAC ? event.metaKey : event.ctrlKey;
    const letter = event.key.toLowerCase();
    if (command && letter === 'v') return; // It comes as "paste".
    event.preventDefault();
    if (command && (letter === 'c' || letter === 'x')) return void copy(letter === 'x');
    void send({ type: 'key', key: event.key, code: event.code, ...held(event) });
  };


  return (
    <>
      <FarBars pageId={pageId} />
      {/* The page is followed also while it is read as text, or nothing in it could be pressed. */}
      <div className="webstack">
        <div
          ref={box}
          className={lines ? 'webbody webpicture covered-by-text' : 'webbody webpicture'}
          role="group"
          aria-label={`Live picture of the page “${nameOfPage(page)}” on ${mac}. More for this page has it as text.`}
          aria-busy={page.isLoading}
          tabIndex={0}
          data-first
          data-own-keys={isInside ? 'all' : undefined}
          onKeyDown={onKeyDown}
          onBlur={(event) => event.currentTarget.contains(event.relatedTarget) || setInside(false)}
          // A keyboard composes only in a field, so that one has the focus while the page does.
          onMouseDown={(event) => {
            if (!composer.current) return;
            event.preventDefault();
            composer.current.focus({ preventScroll: true });
          }}
          onPointerDown={() => setInside(true)}
          onPaste={(event) => {
            event.preventDefault();
            for (const input of textInputs(event.clipboardData.getData('text'))) void send(input);
          }}
          onCopy={() => void copy(false)}
          onContextMenu={(event) => event.preventDefault()}
        >
          <img ref={image} className="still" alt="" draggable={false} hidden={!picture} style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.by})` }} />
          {!picture && <Working />}
          {!isTouch && <Composer field={composer} send={send} />}
        </div>
        {lines && <AsText lines={lines} onPress={(number) => void send({ type: 'press', number }).then(() => showAsText(pageId))} onPicture={() => showPicture(pageId)} />}
      </div>
      {isSlow && (
        <p className="termline" role="status">
          The picture is behind. The connection is slow.
        </p>
      )}
      {sizer && picture?.sizedBy !== afar!.deviceId && <p className="termline">Shown at the size of {sizer}.</p>}
      {field && isTouch && !typing.isDone && <TypeInPage key={`${field.id} ${field.keyboard} ${typing.taps}`} field={field} send={send} onDone={() => setTyping((now) => ({ ...now, isDone: true }))} />}
      {choices && <Chooser choices={choices} anchor={box} onChosen={(chosen) => (setChoices(null), void send({ type: 'choose', choicesId: choices.id, chosen }))} />}
    </>
  );
}

/** Where a keyboard composes, such as Japanese or an accent. It is not seen: the page shows what is typed. */
function Composer({ field, send }: { field: React.RefObject<HTMLTextAreaElement | null>; send: (input: PageInput) => unknown }) {
  const isComposing = useRef(false);
  /** Text that came without keys, such as an emoji from a list of the system. */
  const pass = (element: HTMLTextAreaElement) => {
    for (const input of textInputs(element.value)) send(input);
    element.value = '';
  };
  return (
    <textarea
      ref={field}
      className="webcomposer"
      aria-label="Typing in the page"
      tabIndex={-1}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      onCompositionStart={() => (isComposing.current = true)}
      onCompositionUpdate={({ data }) => void send({ type: 'compose', text: data.slice(0, 1000), caret: Math.min(data.length, 1000) })}
      onCompositionEnd={({ data, currentTarget }) => {
        isComposing.current = false;
        currentTarget.value = '';
        send(data ? { type: 'text', text: data.slice(0, 1000), replaces: 0 } : { type: 'compose', text: '', caret: 0 });
      }}
      onInput={({ currentTarget }) => isComposing.current || pass(currentTarget)}
    />
  );
}

/** Only after a moment, so that a quick answer does not flash. */
function Working() {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p className="dim pad" role="status">
      {isLate ? 'Getting the picture…' : ''}
    </p>
  );
}

interface Pointers {
  inPage: (event: { clientX: number; clientY: number }) => { x: number; y: number; scale: number };
  send: (input: PageInput) => unknown;
  zoom: (change: (now: Zoom) => Zoom) => void;
  isReady: () => boolean;
}

const NO_KEYS = { shift: false, control: false, option: false, command: false };

/** A finger taps, scrolls, holds or pinches; a mouse does what it does on the Mac. */
function usePointers(element: React.RefObject<HTMLDivElement | null>, actions: Pointers) {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  useEffect(() => {
    const box = element.current;
    if (!box) return;
    const fingers = new Map<number, { x: number; y: number }>();
    let start = { x: 0, y: 0 };
    let moved = false;
    let long: ReturnType<typeof setTimeout> | undefined;
    let last = { at: 0, x: 0, y: 0, count: 0 };
    let zoomed = 1;
    // Moves and scrolls go once for each frame of this screen.
    let scroll = { x: 0, y: 0, right: 0, down: 0 };
    let move: PageInput | null = null;
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (scroll.right || scroll.down) latest.current.send({ type: 'scroll', ...scroll, ...NO_KEYS });
      scroll = { x: 0, y: 0, right: 0, down: 0 };
      if (move) latest.current.send(move);
      move = null;
    };
    const soon = () => (frame ||= requestAnimationFrame(flush));
    const scrollBy = (at: { x: number; y: number }, right: number, down: number) => {
      scroll = { x: at.x, y: at.y, right: scroll.right + right, down: scroll.down + down };
      soon();
    };
    const counted = (event: PointerEvent) => {
      const again = event.timeStamp - last.at < DOUBLE && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 20;
      last = { at: event.timeStamp, x: event.clientX, y: event.clientY, count: again ? Math.min(3, last.count + 1) : 1 };
      return last.count;
    };
    const mouse = (event: PointerEvent, does: 'down' | 'move' | 'up', held: boolean, count = 1): PageInput => {
      const { x, y } = latest.current.inPage(event);
      const button = !held ? null : event.button === 2 || event.buttons === 2 ? 'right' : event.button === 1 || event.buttons === 4 ? 'middle' : 'left';
      return { type: 'mouse', does, x, y, button, count, shift: event.shiftKey, control: IS_MAC && event.ctrlKey, option: event.altKey, command: IS_MAC ? event.metaKey : event.ctrlKey };
    };

    const down = (event: PointerEvent) => {
      if (!latest.current.isReady()) return;
      box.setPointerCapture(event.pointerId);
      if (event.pointerType === 'mouse') return void latest.current.send(mouse(event, 'down', true, counted(event)));
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      clearTimeout(long);
      if (fingers.size > 1) return void (moved = true);
      start = { x: event.clientX, y: event.clientY };
      moved = false;
      long = setTimeout(() => {
        moved = true;
        if (!latest.current.isReady()) return;
        const { x, y } = latest.current.inPage(event);
        latest.current.send({ type: 'click', x, y, button: 'right', count: 1, ...NO_KEYS });
      }, LONG);
    };
    const over = (event: PointerEvent) => {
      if (!latest.current.isReady()) return;
      if (event.pointerType === 'mouse') {
        move = mouse(event, 'move', event.buttons !== 0);
        return void soon();
      }
      const before = fingers.get(event.pointerId);
      if (!before) return;
      const now = { x: event.clientX, y: event.clientY };
      if (fingers.size > 1) {
        const other = [...fingers].find(([id]) => id !== event.pointerId)![1];
        const by = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
        zoomed = Math.min(5, Math.max(1, zoomed * by));
        latest.current.zoom((zoom) => (zoomed === 1 ? UNZOOMED : { by: zoomed, x: zoom.x + (now.x - before.x) / 2, y: zoom.y + (now.y - before.y) / 2 }));
      } else if (moved || Math.hypot(now.x - start.x, now.y - start.y) > STILL) {
        clearTimeout(long);
        moved = true;
        // Larger than the screen, one finger moves the picture; else it scrolls the page.
        if (zoomed > 1) latest.current.zoom((zoom) => ({ ...zoom, x: zoom.x + now.x - before.x, y: zoom.y + now.y - before.y }));
        else {
          const at = latest.current.inPage(event);
          scrollBy(at, (before.x - now.x) / at.scale, (before.y - now.y) / at.scale);
        }
      }
      fingers.set(event.pointerId, now);
    };
    const up = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return void (event.type === 'pointerup' && latest.current.isReady() && latest.current.send(mouse(event, 'up', true, last.count)));
      clearTimeout(long);
      const isTap = event.type === 'pointerup' && fingers.size === 1 && !moved;
      fingers.delete(event.pointerId);
      if (!isTap || !latest.current.isReady()) return;
      const { x, y } = latest.current.inPage(event);
      latest.current.send({ type: 'click', x, y, button: 'left', count: counted(event), ...NO_KEYS });
    };
    const wheel = (event: WheelEvent) => {
      if (!latest.current.isReady()) return;
      event.preventDefault();
      const at = latest.current.inPage(event);
      const unit = event.deltaMode === 1 ? 20 : 1;
      scrollBy(at, (event.deltaX * unit) / at.scale, (event.deltaY * unit) / at.scale);
    };
    box.addEventListener('pointerdown', down);
    box.addEventListener('pointermove', over);
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener('wheel', wheel, { passive: false });
    return () => {
      clearTimeout(long);
      cancelAnimationFrame(frame);
      box.removeEventListener('pointerdown', down);
      box.removeEventListener('pointermove', over);
      box.removeEventListener('pointerup', up);
      box.removeEventListener('pointercancel', up);
      box.removeEventListener('wheel', wheel);
    };
  }, [element]);
}

/** The field of this device that types in the one of the page that has the focus. Each letter goes at once. */
function TypeInPage({ field, send, onDone }: { field: { keyboard: string }; send: (input: PageInput) => Promise<boolean>; onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef('');
  const isComposing = useRef(false);
  const isPassword = field.keyboard === 'password';
  /** What changed since what was sent: a phone also takes letters back, to correct a word. */
  const pass = () => {
    const now = input.current!.value;
    const typed = typedSince(sent.current, now);
    sent.current = now;
    void Promise.all(textInputs(typed.text, typed.replaces).map(send)).then((all) => {
      // Nobody knows now what the page has of it, so what is typed next may take nothing back.
      if (all.includes(false) && input.current) input.current.value = sent.current = '';
    });
  };
  const key = (name: string) => void send({ type: 'key', key: name, code: name, ...NO_KEYS });
  const enter = (event?: FormEvent) => {
    event?.preventDefault();
    key('Enter');
    input.current!.value = sent.current = '';
  };
  return (
    <form className="webtype" onSubmit={enter}>
      <input
        ref={input}
        className="input"
        aria-label="Type in the page"
        placeholder="Type in the page"
        type={isPassword ? 'password' : 'text'}
        inputMode={isPassword || field.keyboard === 'text' ? undefined : (field.keyboard as 'search')}
        autoComplete="off"
        autoCapitalize={field.keyboard === 'text' ? undefined : 'none'}
        enterKeyHint="enter"
        onCompositionStart={() => (isComposing.current = true)}
        onCompositionUpdate={({ data }) => void send({ type: 'compose', text: data.slice(0, 1000), caret: Math.min(data.length, 1000) })}
        onCompositionEnd={() => {
          isComposing.current = false;
          pass();
        }}
        onInput={() => !isComposing.current && pass()}
        onKeyDown={(event) => {
          if (event.key === 'Backspace' && !event.currentTarget.value) key('Backspace');
        }}
      />
      <button type="submit" className="tonal">
        Enter
      </button>
      <button type="button" className="text" onClick={onDone}>
        Done typing
      </button>
    </form>
  );
}

/** A list, colour or date, which on the Mac the system would show. */
function Chooser({ choices, anchor, onChosen }: { choices: Choices; anchor: React.RefObject<HTMLDivElement | null>; onChosen: (chosen: number | string | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const hide = useRef<() => void>(undefined);
  const chose = useRef(onChosen);
  const isList = choices.kind === 'list';
  useLayoutEffect(() => {
    chose.current = onChosen;
  });
  useLayoutEffect(() => {
    if (!isList) {
      hide.current = showOver(dialog.current!);
      return;
    }
    let group: string | null = null;
    const items = choices.options.flatMap((option, index): MenuItem[] => {
      const head: MenuItem[] = option.group !== group && option.group !== null ? [{ head: option.group }] : [];
      group = option.group;
      return [...head, { text: option.label, checked: index === choices.chosen, cannot: option.isOff ? 'The page has this off.' : null, run: () => chose.current(index) }];
    });
    openMenu(anchor.current!, choices.name || 'Choose', items);
  }, [choices, isList, anchor]);
  if (isList) return null;
  const close = (value: string | null) => {
    hide.current?.();
    onChosen(value);
  };
  return (
    <dialog ref={dialog} className="palette confirm" aria-labelledby="choose-title" onCancel={() => close(null)}>
      <h2 id="choose-title">{choices.name || 'Choose'}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          close((event.currentTarget.elements.namedItem('value') as HTMLInputElement).value);
        }}
      >
        <input className="input" name="value" aria-label={choices.name || 'Value'} type={choices.kind} defaultValue={choices.value} min={choices.min || undefined} max={choices.max || undefined} />
        <div className="row end">
          <button type="button" className="text" onClick={() => close(null)}>
            Cancel
          </button>
          <button type="submit" className="filled">
            OK
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A file that the page asks for, and one that it gave. */
function FarBars({ pageId }: { pageId: string }) {
  const { afar } = window.puffin;
  const mac = macName()!;
  const wanted = useStore(asks, (all) => all.get(pageId));
  const got = useStore(downloads, (all) => all.get(pageId));
  const picker = useRef<HTMLInputElement>(null);
  const [isSending, setSending] = useState(false);

  const give = async (files: File[]) => {
    const { askId } = wanted!;
    setSending(true);
    const fileIds: string[] = [];
    for (const file of files) {
      const reply = await afar!.upload(file, () => {}, new AbortController().signal);
      if (reply.ok) fileIds.push(reply.value.file.id);
      else showSnack(reply.problem.message);
    }
    await ask('givePageFiles', { pageId, askId, fileIds });
    asks.set((now) => new Map([...now].filter(([id]) => id !== pageId)));
    setSending(false);
  };
  const gone = (file: Attachment) => downloads.set((now) => new Map(now).set(pageId, now.get(pageId)!.filter((one) => one !== file)));

  return (
    <>
      {wanted && (
        <div className="webnote" role="alert">
          <p>{isSending ? 'Sending the file…' : 'This page asks for a file.'}</p>
          <div className="row">
            <button type="button" className="text" disabled={isSending} onClick={() => void give([])}>
              Cancel
            </button>
            <button type="button" className="tonal" disabled={isSending} onClick={() => picker.current!.click()}>
              Choose a file from this device
            </button>
          </div>
          <input ref={picker} type="file" hidden multiple={wanted.isMany} onChange={(event) => void give([...event.target.files!])} />
        </div>
      )}
      {got?.map((file) => (
        <div key={file.id} className="webnote" role="status">
          <p>
            {file.name} is on {mac}.
          </p>
          <div className="row">
            <button type="button" className="text" onClick={() => gone(file)}>
              No
            </button>
            <a className="tonal" href={afar!.fileAddress(file.id)} download={file.name} onClick={() => gone(file)}>
              Download it here too
            </a>
          </div>
        </div>
      ))}
    </>
  );
}

const PRESSED = ['link', 'button', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'slider', 'spinbutton'];

/** The page as headings, links, fields and buttons, for a screen reader. */
function AsText({ lines, onPress, onPicture }: { lines: PageLine[]; onPress: (number: number) => unknown; onPicture: () => void }) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  return (
    <div className="webtext">
      <button ref={back} type="button" className="tonal" onClick={onPicture}>
        Show the picture
      </button>
      {lines.map((line) => {
        const said = [line.name, line.value && `: ${line.value}`, line.states.length > 0 && ` (${line.states.join(', ')})`].filter(Boolean).join('');
        if (line.role === 'heading') {
          const Heading = `h${Math.min(6, Math.max(2, Number(line.states.find((one) => one.startsWith('level'))?.replace(/\D/g, '') || 2)))}` as 'h2';
          return <Heading key={line.number}>{line.name}</Heading>;
        }
        if (PRESSED.includes(line.role))
          return (
            <button key={line.number} type="button" className="rowbtn" onClick={() => void onPress(line.number)}>
              <Icon name={line.role === 'link' ? 'arrow_forward' : 'ads_click'} />
              <span>
                {line.role}: {said}
              </span>
            </button>
          );
        return said && <p key={line.number}>{said}</p>;
      })}
      {!lines.length && <p className="dim">This page has no text.</p>}
    </div>
  );
}
