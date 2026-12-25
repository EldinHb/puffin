import { contextBridge, ipcRenderer } from 'electron';
import type { PanelAnswer, Problem } from '../../protocol/index.ts';

// The only code of Puffin beside a panel, in a world of its own that the panel cannot reach. It passes questions
// on, and who asks is known by the view itself. A panel that does not let this answer is stuck.

const MOST_CALLS = 50;

/** Here too, so that a flood stays in the process of the plugin. */
let calls = 0;
const ask = async (channel: string, ...question: unknown[]): Promise<PanelAnswer> => {
  if (calls >= MOST_CALLS) return { ok: false, problem: { code: 'busy', message: 'This plugin asks too much at once.', fix: 'Its author has to repair this.' } };
  calls++;
  try {
    return (await ipcRenderer.invoke(channel, ...question)) as PanelAnswer;
  } finally {
    calls--;
  }
};

let count = 0;
const followed = new Map<number, { onValue: (value: unknown) => void; onEnd: (problem: Problem) => void }>();

// A page may write to the clipboard after any click, and could swap a command that the user copied. So nothing here can:
// this hears of it before the page does, in every frame, and what would take this listener away is gone. What the user
// copies, the app reads from here and writes itself. Proven in tests/app/panel-copy.spec.ts.
for (const type of ['copy', 'cut'] as const) {
  addEventListener(type, (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
contextBridge.executeInMainWorld({
  func: () => {
    for (const name of ['open', 'write', 'writeln']) Reflect.deleteProperty(Document.prototype, name);
  },
});

/** What the user has chosen, also in a field. */
function chosen(): string {
  const field = document.activeElement;
  if ((field instanceof HTMLInputElement && field.type !== 'password') || field instanceof HTMLTextAreaElement) {
    const { selectionStart: from, selectionEnd: to } = field;
    if (from !== null && to !== null && from !== to) return field.value.slice(from, to);
  }
  return getSelection()?.toString() ?? '';
}
ipcRenderer.on('chosen', () => ipcRenderer.send('chosen', chosen()));

if (process.isMainFrame) contextBridge.exposeInMainWorld('puffin', {
  /** Never throws: `{ ok: true, value }` or `{ ok: false, problem }`. */
  call: (pluginId: string, name: string, params: unknown = {}) => ask('call', String(pluginId), String(name), params),
  /** Returns what ends it. `onEnd` hears why it ended by itself, or could not begin. */
  watch: (pluginId: string, topic: string, params: unknown, onValue: (value: unknown) => void, onEnd: (problem: Problem) => void = () => {}) => {
    const number = ++count;
    followed.set(number, { onValue, onEnd });
    void ask('watch', number, String(pluginId), String(topic), params).then((reply) => {
      if (!reply.ok && followed.delete(number)) onEnd(reply.problem);
    });
    return () => {
      if (followed.delete(number)) ipcRenderer.send('unwatch', number);
    };
  },
});

ipcRenderer.on('there', (_, asked: number) => ipcRenderer.send('here', asked));
ipcRenderer.on('value', (_, number: number, value: unknown) => followed.get(number)?.onValue(value));
ipcRenderer.on('over', (_, number: number, problem: Problem) => {
  const one = followed.get(number);
  followed.delete(number);
  one?.onEnd(problem);
});
