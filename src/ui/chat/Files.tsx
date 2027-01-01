import { useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import type { Attachment } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';
import { fileSize } from '../../protocol/index.ts';
import { openMenu } from '../shell/state.ts';
import { addFiles, given, leaveOut, stopAdding, tryAgain, uploads } from './add-files.ts';
import { clock, coming, FILE_ICONS, files, leaving, previewFile, showFileInFinder, sizeOf, useLook } from './files.ts';

/** What makes an element open a file: the system shows it, never the window itself. Command and a click show where it is. */
function fileProps(file: Attachment) {
  const menu = (anchor: HTMLElement) =>
    openMenu(anchor, file.name, [
      { text: 'Look at it', icon: 'visibility', run: () => void previewFile(file) },
      window.puffin.here.finder ? { text: 'Show in Finder', icon: 'folder_open', run: () => void showFileInFinder(file) } : { text: 'Download', icon: 'download', run: () => void showFileInFinder(file) },
    ]);
  return {
    'aria-label': `Look at ${file.name}, ${sizeOf(file)}`,
    onClick: (event: MouseEvent) => void (event.metaKey ? showFileInFinder(file) : previewFile(file)),
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      event.stopPropagation();
      menu(event.currentTarget);
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (!event.shiftKey || event.key !== 'F10') return;
      event.preventDefault();
      menu(event.currentTarget);
    },
  };
}

/** With its picture when it has one, and else what kind of file it is. */
function FileButton({ file, note }: { file: Attachment; note?: string | undefined }) {
  const look = useLook(file);
  return (
    <button type="button" className="file" data-tip={file.name} {...fileProps(file)}>
      <span className="thumb">{look?.picture ? <img src={look.picture} alt="" draggable={false} /> : <Icon name={FILE_ICONS[file.kind]} />}</span>
      <span className="words">
        <span className="filename">{file.name}</span>
        <small>{look?.isGone ? 'Not there any more' : (note ?? sizeOf(file))}</small>
      </span>
    </button>
  );
}

/** Above the text of a message that is not sent. */
export function DraftFiles({ tabId, draftKey }: { tabId: string; draftKey: string }) {
  const own = useStore(files, (all) => all[draftKey]);
  const all = useStore(coming);
  const isLeaving = useStore(leaving, (all) => all.includes(draftKey));
  const adding = all.filter(({ key, fileId }) => key === draftKey && !fileId);
  const sent = useStore(uploads);
  if (!own && !adding.length) return null;
  const remove = (leave: () => void, at: number) => {
    leave();
    drawNow();
    const left = panelElement(tabId)?.querySelectorAll<HTMLElement>('.composer .givenfiles .icon');
    if (left?.length) left[Math.min(at, left.length - 1)]!.focus();
    else focusInside(tabId);
  };
  return (
    <ul className="givenfiles" aria-label="Files with this message">
      {own?.map((file, index) => (
        <li key={file.id}>
          <FileButton file={file} note={all.some(({ fileId }) => fileId === file.id) ? 'Looking at the video' : undefined} />
          <button type="button" className="icon" aria-label={`Leave out ${file.name}`} data-tip="Leave it out" onClick={() => remove(() => leaveOut(draftKey, file), index)}>
            <Icon name="close" />
          </button>
        </li>
      ))}
      {adding.map((one, index) => (
        <li key={one.id} className="coming">
          <span className="file">
            <span className="thumb">
              <Icon name="attach_file" />
            </span>
            <span className="words">
              <span className="filename">{one.name}</span>
              <small>{howFar(sent.get(one.id))}</small>
            </span>
          </span>
          {sent.get(one.id)?.state === 'failed' && (
            <button type="button" className="text" aria-label={`Try to add ${one.name} again`} onClick={() => tryAgain(one)}>
              Try again
            </button>
          )}
          <button type="button" className="icon" aria-label={`Leave out ${one.name}`} data-tip="Leave it out" onClick={() => remove(() => stopAdding(one), (own?.length ?? 0) + index)}>
            <Icon name="close" />
          </button>
        </li>
      ))}
      {isLeaving && (
        <li key="leaving" className="leaving" role="status">
          <small>The message goes as soon as everything is added.</small>
        </li>
      )}
    </ul>
  );
}

function howFar(upload: { state: 'sending' | 'waiting' | 'failed'; sent: number; bytes: number } | undefined) {
  if (!upload) return 'Adding';
  if (upload.state === 'failed') return 'Did not arrive';
  if (upload.state === 'waiting') return 'Waits for the connection';
  return upload.bytes ? `${Math.min(99, Math.floor((upload.sent / upload.bytes) * 100))}% of ${fileSize(upload.bytes)}` : 'Adding';
}

const WIDEST = 280;
const HIGHEST = 220;

/** What an image takes in the chat, known before it is here, so that nothing moves when it comes. */
function roomFor({ kind, width, height }: Attachment, isAlone: boolean) {
  if (!isAlone) return { width: 136, aspectRatio: '1' };
  if (kind === 'video' || !width || !height) return { width: WIDEST, aspectRatio: '16 / 9' };
  const scale = Math.min(1, WIDEST / width, HIGHEST / height);
  const [wide, high] = [Math.max(64, Math.round(width * scale)), Math.max(48, Math.round(height * scale))];
  return { width: wide, aspectRatio: `${wide} / ${high}` };
}

/** Of a message that was sent. Below them what the agent gets, when that is less than all. */
export function SentFiles({ files: all }: { files: Attachment[] }) {
  const shots = all.filter(({ kind }) => kind !== 'file');
  const others = all.filter(({ kind }) => kind === 'file');
  return (
    <div className="sentfiles">
      {shots.length > 0 && (
        <div className="shots">
          {shots.map((file) => (
            <Shot key={file.id} file={file} isAlone={shots.length === 1} />
          ))}
        </div>
      )}
      <Notes files={shots} />
      <FileButtons files={others} />
      <Notes files={others} />
    </div>
  );
}

const Notes = ({ files: all }: { files: Attachment[] }) => [...new Set(all.flatMap(({ about }) => about ?? []))].map((note) => <small key={note}>{note}</small>);

export function FileButtons({ files: all }: { files: Attachment[] | undefined }) {
  if (!all?.length) return null;
  return (
    <div className="givenfiles">
      {all.map((file) => (
        <FileButton key={file.id} file={file} />
      ))}
    </div>
  );
}

function Shot({ file, isAlone }: { file: Attachment; isAlone: boolean }) {
  const look = useLook(file);
  return (
    <button type="button" className="shot" data-tip={file.name} style={roomFor(file, isAlone)} {...fileProps(file)}>
      {look?.picture ? (
        <img src={look.picture} alt="" draggable={false} />
      ) : (
        look && (
          <span className="nothing">
            <Icon name={FILE_ICONS[file.kind]} />
            <small>{look.isGone ? 'Not there any more' : file.name}</small>
          </span>
        )
      )}
      {file.kind === 'video' && (
        <span className="play">
          <Icon name="play_arrow" filled />
          {file.seconds !== undefined && clock(file.seconds)}
        </span>
      )}
    </button>
  );
}

/** Files from outside can be dropped anywhere on a chat. */
export function useFileDrop(tabId: string, draftKey: string, isPossible: boolean) {
  const [isOver, setOver] = useState(false);
  const takes = (event: DragEvent) => isPossible && event.dataTransfer.types.includes('Files');
  return {
    isOver,
    target: {
      onDragOver(event: DragEvent) {
        if (!takes(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave(event: DragEvent) {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop(event: DragEvent) {
        setOver(false);
        if (!takes(event)) return;
        event.preventDefault();
        void addFiles(draftKey, given(event.dataTransfer.files));
        focusInside(tabId);
      },
    },
  };
}

export const DropPlace = () => (
  <div className="dropplace" aria-hidden="true">
    <Icon name="attach_file" />
    Add to the message
  </div>
);
