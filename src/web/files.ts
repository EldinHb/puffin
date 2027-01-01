import { FILE_NAME_HEADER, PROOF_HEADER, REMOTE_PATHS, type Reply } from '../protocol/index.ts';
import { proof } from './proof.ts';

// Files between this device and the computer of the engine.

export const fileAddress = (fileId: string) => `${REMOTE_PATHS.files}/${encodeURIComponent(fileId)}`;

const lost = (message: string): Reply<'addFile'> => ({ ok: false, problem: { code: 'offline', message, fix: 'Puffin tries again when the connection is back.' } });

let count = 0;
/** Whether a file is on its way, which loading the page again would lose. */
export const uploading = () => count > 0;

/** With `XMLHttpRequest`, because `fetch` does not say how far it is. */
export function upload(file: File, onProgress: (sent: number) => void, stop: AbortSignal): Promise<Reply<'addFile'>> {
  return new Promise((resolve) => {
    if (stop.aborted) return resolve(lost('This was stopped.'));
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    count++;
    const done = (reply: Reply<'addFile'>) => {
      count--;
      stop.removeEventListener('abort', abort);
      resolve(reply);
    };
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      try {
        done(JSON.parse(request.responseText) as Reply<'addFile'>);
      } catch {
        done(lost('The answer could not be read.'));
      }
    };
    request.onerror = request.onabort = request.ontimeout = () => done(lost(`“${file.name}” did not arrive.`));
    request.open('POST', REMOTE_PATHS.files);
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.setRequestHeader(PROOF_HEADER, proof());
    request.setRequestHeader(FILE_NAME_HEADER, encodeURIComponent(file.name));
    stop.addEventListener('abort', abort);
    request.send(file);
  });
}

/** The system's own chooser of this device. Empty when the user cancels. */
export function chooseFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    const done = () => {
      input.remove();
      resolve([...(input.files ?? [])]);
    };
    input.addEventListener('change', done);
    input.addEventListener('cancel', done);
    document.body.append(input); // Some browsers on phones ignore one that is not in the page.
    input.click();
  });
}
