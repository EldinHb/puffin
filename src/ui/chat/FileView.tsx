import { useEffect, useRef, useState } from 'react';
import type { Attachment } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { theMac } from '../lib/here.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { download, FILE_ICONS, sizeOf, viewing } from './files.ts';

/** A file of a message, looked at from another device. Only a picture and a video are drawn here; all else can be downloaded. */
export function FileView({ file }: { file: Attachment }) {
  const close = useRef<HTMLButtonElement>(null);
  const [isGone, setGone] = useState(false);
  /** Such as a picture of a phone that this browser cannot draw. */
  const [cannotDraw, setCannotDraw] = useState(false);
  const { id, name, kind, width, height } = file;
  useEffect(() => {
    let isOld = false;
    request('loadFile', { fileId: id }).then(({ path }) => !isOld && setGone(path === null), () => {});
    return () => {
      isOld = true;
    };
  }, [id]);
  const address = window.puffin.afar!.fileAddress(id);
  const facts = [kind === 'image' ? 'Picture' : kind === 'video' ? 'Video' : 'File', sizeOf(file), width && height ? `${width} × ${height}` : ''].filter(Boolean).join(', ');
  return (
    <Confirm
      title={name}
      safe={close}
      onClose={() => viewing.set(null)}
      buttons={
        <>
          {!isGone && (
            <button type="button" className="tonal" onClick={() => download(file)}>
              <Icon name="download" /> Download
            </button>
          )}
          <button ref={close} type="button" className="filled" onClick={() => viewing.set(null)}>
            Close
          </button>
        </>
      }
    >
      <div className="fileview">
        {isGone ? (
          <p>This file is not on {theMac()} any more.</p>
        ) : kind === 'image' && !cannotDraw ? (
          <img src={address} alt={name} onError={() => setCannotDraw(true)} />
        ) : kind === 'video' ? (
          <video src={address} controls playsInline preload="metadata" />
        ) : (
          <Icon name={FILE_ICONS[kind]} />
        )}
      </div>
      {!isGone && <p className="dim">{facts}</p>}
    </Confirm>
  );
}
