import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { visible, type Problem } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';
import { Path } from '../../chat/Result.tsx';
import { engineState } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusTab } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { findTab } from '../../panes/workspace.ts';
import { closeTab } from '../../tabs/kinds.tsx';
import { isTooLarge, tooLarge } from '../kept.ts';
import { PlaceMark } from '../PlaceHead.tsx';
import { FILE, goal, nameOf, openFile, readFile } from './files.ts';
import { OpenFile } from './open-file.ts';
import { openFiles } from './opened.ts';
import { showPlace, showWords } from '../../shell/place.ts';

/** The files in tabs, for the commands. */

const TOO_MUCH: Problem = { code: 'invalid', message: 'This is too much to keep over a restart.', fix: 'Save it before you quit.' };

export function FileTab({ about, kept, keep }: TabProps) {
  const { place, path } = readFile(about)!;
  const isCopy = place.kind === 'copy';
  const parent = useRef<HTMLDivElement>(null);
  const [file] = useState(() => new OpenFile(about, kept));
  const { seen, canWrite, hasTried, isUnsaved, isSaving, hasClash, isComparing, problem, refusal } = useStore(file.state);
  const [tries, setTries] = useState(0);
  const isLarge = useStore(tooLarge, (all) => isTooLarge(all, FILE, about));
  const wanted = useStore(goal, (one) => (one?.about === about ? one : null));

  useEffect(() => file.drawIn(parent.current!), [file]);
  useEffect(() => file.follow(about, keep), [file, about, keep, tries]);
  useEffect(() => {
    openFiles.set(about, file);
    return () => void openFiles.delete(about);
  }, [file, about]);
  useEffect(() => {
    if (!wanted || seen !== 'text') return;
    goal.set(null);
    file.goTo(wanted);
  }, [file, wanted, seen]);

  const showOwn = () => openFile({ kind: 'own', repositoryId: place.repositoryId }, path);
  const isGone = seen === 'gone';
  const hasEditor = isUnsaved || (seen === 'text' && !refusal);

  return (
    <div className="fileview">
      <header className="filebar">
        <PlaceMark place={place} />
        <span className="path file" data-tip={visible(path)} data-tip-if-cut>
          <Path path={path} />
        </span>
        {isUnsaved && canWrite && !hasClash && !isGone && (
          <button type="button" className="tonal" aria-disabled={isSaving || undefined} onClick={() => file.save()}>
            Save
          </button>
        )}
        {isCopy && hasEditor && (
          <>
            <button type="button" className="icon" aria-label="Say something about this line" data-tip="Say something about this line" onClick={() => file.talkAbout()}>
              <Icon name="forum" />
            </button>
            <button type="button" className="icon" aria-label="Open this file in your folder" data-tip="Only the agent changes this copy. Open the file in your folder" onClick={showOwn}>
              <Icon name="folder_open" />
            </button>
          </>
        )}
      </header>
      {problem && <Notice problem={problem} />}
      {isLarge && isUnsaved && <Notice problem={TOO_MUCH} />}
      {refusal && isUnsaved && <Notice problem={refusal} />}
      {seen === 'text' && !canWrite && !refusal && (hasTried || isUnsaved) && (
        <div className="fileask" role="alert">
          <p>{isCopy ? 'Only the agent changes this copy.' : isUnsaved ? `This file became read-only, so what you typed cannot be saved. It stays here. ${inFinder()}, Get Info says who may write to it.` : `This file is read-only. ${inFinder()}, Get Info says who may write to it.`}</p>
          <button type="button" className="tonal" onClick={() => (isCopy ? showOwn() : showInFinder(about))}>
            {isCopy ? 'Open it in your folder' : showWords()}
          </button>
        </div>
      )}
      {hasClash && !isGone && (
        <div className="fileask" role="alert">
          <p>This file changed on the disk while you were working on it.</p>
          <div className="row">
            <button type="button" className="text" aria-pressed={isComparing} onClick={() => file.compare(!isComparing)}>
              Show what differs
            </button>
            <button type="button" className="tonal" onClick={() => file.takeDisk()}>
              Take the one on the disk
            </button>
            <button type="button" className="tonal" onClick={() => file.saveMine()}>
              Save mine
            </button>
          </div>
        </div>
      )}
      {isGone && isUnsaved && (
        <div className="fileask" role="alert">
          <p>This file is not there any more. What you changed still is.</p>
          <button type="button" className="tonal" onClick={() => file.save()}>
            Save it again
          </button>
        </div>
      )}
      <div ref={parent} className="editor" hidden={!hasEditor} />
      {!hasEditor &&
        (refusal ? (
          <Instead title={refusal.message} text={refusal.fix}>
            <button type="button" className="tonal" onClick={() => setTries(tries + 1)}>
              Try again
            </button>
            {isCopy && (
              <button type="button" className="tonal" onClick={showOwn}>
                Open it in your folder
              </button>
            )}
          </Instead>
        ) : isGone ? (
          <Instead title={`${visible(nameOf(path))} is not there any more`} text="When it comes back, it shows here.">
            <button type="button" className="tonal" onClick={() => closeThis(about)}>
              Close this tab
            </button>
          </Instead>
        ) : (
          seen !== 'nothing' && (
            <Instead title={seen === 'binary' ? 'This is not text' : 'This file is too large to show here'}>
              {!isCopy && (
                <button type="button" className="tonal" onClick={() => showInFinder(about)}>
                  {showWords()}
                </button>
              )}
            </Instead>
          )
        ))}
    </div>
  );
}

/** What stands there when there is nothing to edit. */
function Instead({ title, text, children }: { title: string; text?: string | null | undefined; children: ReactNode }) {
  return (
    <div className="empty" role="status">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      <div className="row">{children}</div>
    </div>
  );
}

function showInFinder(about: string) {
  const { place, path } = readFile(about)!;
  const folder = engineState().repositories.find(({ id }) => id === place.repositoryId)?.folder;
  if (folder) showPlace(`${folder}/${path}`);
}

/** In the own window the Finder needs no name. */
const inFinder = () => (window.puffin.here.mac ? `In the Finder on ${window.puffin.here.mac}` : 'In the Finder');

function closeThis(about: string) {
  const tab = findTab(FILE, about);
  if (tab) closeTab(tab);
  focusTab();
}
