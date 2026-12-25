import { visible, withoutKeys } from '../../protocol/index.ts';
import type { Ask } from './point.ts';

// Runs a script of an agent in the page itself, as its console does. `world` names one document for ever, so when
// the page goes elsewhere meanwhile there is nowhere left for the script to run.

const LONGEST_ANSWER = 20_000;
/** For what it gave, which the page can make endless too. In milliseconds. */
const SHOWS = 2000;

export interface Ran {
  text: string;
  /** It did not end in time. What it began can still go on. */
  isLate: boolean;
}

interface Result {
  result: { type: string; subtype?: string; value?: unknown; unserializableValue?: string; description?: string; objectId?: string };
  exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } };
}

class Late extends Error {}

export async function runIn(ask: Ask, world: string, code: string, time: number, signal: AbortSignal): Promise<Ran> {
  const ends = Date.now() + time;
  try {
    let ran = (await until(ask('Runtime.evaluate', {
      expression: code, uniqueContextId: world, replMode: true, awaitPromise: true, userGesture: false, timeout: time, silent: true, objectGroup: 'puffin-script',
    }), time + 500, signal)) as Result;
    // A last line such as `fetch(…).then(…)`, without `await` before it.
    if (!ran.exceptionDetails && ran.result.subtype === 'promise') ran = (await until(ask('Runtime.awaitPromise', { promiseObjectId: ran.result.objectId }), Math.max(0, ends - Date.now()), signal)) as Result;
    const { result, exceptionDetails: fault } = ran;
    if (fault) {
      // Stopped by Chromium at the same time as we would.
      if (!fault.exception && /terminated/i.test(fault.text)) throw new Late();
      return { text: cut(fault.exception?.description ?? `Thrown: ${fault.exception ? JSON.stringify(fault.exception.value) : fault.text}`), isLate: false };
    }
    if (!result.objectId) return { text: cut(typeof result.value === 'string' ? JSON.stringify(result.value) : (result.unserializableValue ?? (result.value === undefined ? (result.description ?? result.type) : JSON.stringify(result.value)))), isLate: false };
    const shown = (await until(ask('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: SHOW, returnByValue: true, silent: true }), SHOWS, signal)) as Result;
    return { text: cut(typeof shown.result.value === 'string' ? shown.result.value : (result.description ?? result.type)), isLate: false };
  } catch (error) {
    // Chromium only says “Internal error” when the time that we gave it is over.
    if (!(error instanceof Late) && !signal.aborted && !/execution was terminated/i.test((error as Error).message) && Date.now() < ends) throw error;
    // What runs now ends here. What waits for something cannot be ended without the page.
    await until(ask('Runtime.terminateExecution'), 1000, new AbortController().signal).catch(() => {});
    signal.throwIfAborted();
    return { text: '', isLate: true };
  } finally {
    void ask('Runtime.releaseObjectGroup', { objectGroup: 'puffin-script' }).catch(() => {});
  }
}

const cut = (text: string) => {
  const all = visible(withoutKeys(text.slice(0, 200_000)));
  return all.length > LONGEST_ANSWER ? `${all.slice(0, LONGEST_ANSWER)}\n(cut off)` : all;
};

function until<T>(work: Promise<T>, time: number, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error('The turn was stopped.'));
    const timer = setTimeout(() => reject(new Late()), time);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    });
  });
}

/** In the page, because that is where the value is. It can lie, but then it only says other words. */
const SHOW = `function () {
  const seen = new Set();
  let room = 20000;
  const show = (one, depth) => {
    if (room <= 0) return '…';
    const text = say(one, depth);
    room -= Math.min(text.length, 200);
    return text;
  };
  const say = (one, depth) => {
    if (typeof one === 'string') return JSON.stringify(one.length > 5000 ? one.slice(0, 5000) + '…' : one);
    if (typeof one === 'bigint') return one + 'n';
    if (typeof one === 'function') return 'function ' + (one.name || '(no name)');
    if (one === null || typeof one !== 'object') return String(one);
    if (one instanceof Error) return String(one.stack || one);
    if (one.nodeType === 1) return one.outerHTML.slice(0, 1000);
    if (typeof one.nodeType === 'number') return one.nodeName + ' ' + String(one.nodeValue || '').slice(0, 200);
    if (one instanceof Date || one instanceof RegExp) return String(one);
    if (seen.has(one)) return '(shown before)';
    seen.add(one);
    if (depth > 5) return '…';
    const list = (all, size) => [...Array.prototype.slice.call(all, 0, 200).map((each) => show(each, depth + 1)), ...(size > 200 ? ['… (' + size + ' in all)'] : [])].join(', ');
    if (Array.isArray(one) || ArrayBuffer.isView(one) || one instanceof NodeList || one instanceof HTMLCollection) return '[' + list(one, one.length) + ']';
    if (one instanceof Set) return 'Set [' + list([...one], one.size) + ']';
    if (one instanceof Map) return 'Map {' + [...one].slice(0, 200).map(([key, value]) => show(key, depth + 1) + ' => ' + show(value, depth + 1)).join(', ') + '}';
    const names = Object.keys(one);
    const type = one.constructor && one.constructor !== Object ? one.constructor.name + ' ' : '';
    return type + '{' + names.slice(0, 200).map((name) => {
      let value;
      try { value = show(one[name], depth + 1); } catch (error) { value = '(' + error + ')'; }
      return JSON.stringify(name) + ': ' + value;
    }).join(', ') + (names.length > 200 ? ', …' : '') + '}';
  };
  return show(this, 0);
}`;
