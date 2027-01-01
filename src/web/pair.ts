import { PAIR_FRAGMENT, PROOF_HEADER, REMOTE_PATHS, type Paired, type PairRequest, type Problem } from '../protocol/index.ts';
import { plainLook } from '../ui/plain/look.ts';
import { forgetPageSaves, keepDevice } from '../ui/lib/saved.ts';
import { inApp } from './in-app.ts';
import { keepProof } from './proof.ts';
import { storageAllows } from './storage.ts';

// What a device sees as long as it is not added. It is always in Puffin's own look, light or dark as the device has it.
// It is plain: nothing of the interface is loaded with it.

/** Set when this device was just added, for the interface that opens then. */
export const ADDED = 'puffin-added';

/** How long to wait for an answer, in milliseconds. */
const ANSWER = 15_000;

type Child = Node | string | false;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children.filter((child) => child !== false));
  return element;
}

function show(...content: Node[]) {
  const page = make('main', { class: 'pairpage' }, ...content);
  document.body.replaceChildren(page);
  return page;
}

const logo = () => make('img', { src: '/icon.svg', alt: '' });

/** For where a name begins a sentence. */
const first = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

export function showNoAnswer() {
  plainLook();
  const again = make('button', { type: 'button', class: 'filled' }, 'Try now');
  again.addEventListener('click', () => location.reload());
  const mac = macName();
  show(make('section', {}, logo(), make('h1', {}, `Waiting for ${mac}`), make('p', { role: 'status' }, `${first(mac)} does not answer. It may be asleep, or Tailscale is off on this device.`), again));
}

const NO_STORAGE = 'This browser does not let Puffin keep anything for this address, which it needs. Allow site data for it, or free some space, and try again.';

export function showNoStorage() {
  plainLook();
  const again = make('button', { type: 'button', class: 'filled' }, 'Try again');
  again.addEventListener('click', () => location.reload());
  show(make('section', {}, logo(), make('h1', {}, 'Puffin cannot start here'), make('p', { role: 'status' }, NO_STORAGE), again));
}

/** After a device was removed: nothing of Puffin is left on it. `computer` is null when the page was closed at that moment. */
export function showRemoved(computer: string | null) {
  plainLook();
  const again = make('button', { type: 'button', class: 'filled' }, 'Type a new code');
  again.addEventListener('click', showPairing);
  const title = make('h1', { tabindex: '-1' }, 'This device was removed');
  show(make('section', {}, logo(), title, make('p', {}, `Somebody removed it in Puffin on ${computer || macName()}. What this device kept of it is gone too. To use it again you need a new code.`), again));
  title.focus();
}

/** What the device is, as a name to begin with. The user can change it. */
function deviceName(): string {
  const { userAgent, maxTouchPoints, platform } = navigator;
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent) || (/Mac/.test(platform) && maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? 'Android phone' : 'Android tablet';
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /Firefox\//.test(userAgent) ? 'Firefox' : /Chrome\//.test(userAgent) ? 'Chrome' : /Safari\//.test(userAgent) ? 'Safari' : 'Browser';
  const system = /Windows/.test(userAgent) ? 'Windows' : /Mac/.test(userAgent) ? 'Mac' : /Linux/.test(userAgent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

/** The first part of the address, which is all that a device knows of the Mac before it is added. */
const macName = () => (/^[\d.]+$|:/.test(location.hostname) ? location.hostname : location.hostname.split('.')[0]!);

/** The code of a pairing link, which is taken out of the address at once. */
function codeOfLink(): string | null {
  const { hash } = location;
  if (!hash.startsWith(`#${PAIR_FRAGMENT}`)) return null;
  history.replaceState(null, '', location.pathname);
  try {
    return decodeURIComponent(hash.slice(PAIR_FRAGMENT.length + 1)) || null;
  } catch {
    return null; // Cut off or changed on the way, so the code is typed.
  }
}

/** What to say when pairing is refused, and whether that is about the code or about the name. */
function said(problem: Problem, mac: string, fromLink: boolean): { about: 'code' | 'name' | null; text: string } {
  if (problem.code === 'wrong-code') {
    return {
      about: 'code',
      text: fromLink
        ? `This link does not work any more. It works once, and for 5 minutes. On ${mac}, choose “New code”. Then scan that, or type its code here.`
        : `This code is not right, or it does not work any more. A code works once, and for 5 minutes. Look on ${mac}, and choose “New code” there if it is gone.`,
    };
  }
  if (problem.code === 'remote-off') return { about: null, text: `Remote was turned off on ${mac}.` };
  return { about: problem.code === 'invalid' && /name/i.test(problem.message) ? 'name' : null, text: [problem.message, problem.fix].filter(Boolean).join(' ') };
}

export function showPairing() {
  plainLook();
  const mac = macName();
  let linked = codeOfLink();
  addEventListener('hashchange', () => location.reload()); // A new link in the same tab.

  const code = make('input', { class: 'input digits', name: 'code', autocapitalize: 'characters', autocorrect: 'off', autocomplete: 'one-time-code', spellcheck: 'false', placeholder: 'XXXXX-XXXXX', maxlength: '100' });
  const name = make('input', { class: 'input', name: 'name', autocomplete: 'off', maxlength: '40' });
  name.value = inApp?.name.slice(0, 40) ?? deviceName();
  const codeSaid = make('p', { class: 'problem', id: 'code-problem', role: 'alert' });
  const nameSaid = make('p', { class: 'problem', id: 'name-problem', role: 'alert' });
  const otherSaid = make('p', { class: 'problem', role: 'alert' });
  const codeHint = make('small', { id: 'code-hint' }, `You find it on ${mac}, in Settings, Remote, “Add a device”.`);
  const codeField = make('div', { class: 'field' }, make('label', {}, 'Code', code), codeHint, codeSaid);
  if ((navigator as { standalone?: boolean }).standalone) codeHint.append(make('br'), 'Added from Safari before? The Home Screen counts as a new device.');
  code.setAttribute('aria-describedby', 'code-hint');
  codeField.hidden = linked !== null;
  const connect = make('button', { type: 'submit', class: 'filled' }, 'Connect');
  const title = make('h1', { tabindex: '-1' }, `Connect to ${mac}`);
  const form = make(
    'form',
    { novalidate: '' },
    logo(),
    title,
    codeField,
    make('div', { class: 'field' }, make('label', {}, 'Name of this device', name), nameSaid),
    make('p', {}, `This device can then do everything that you can do in Puffin on ${mac}: read your code, run commands and change your safeguards. Only do this on a device of your own.`),
    otherSaid,
    connect,
  );

  const mark = (input: HTMLInputElement, at: HTMLElement, text: string) => {
    at.textContent = text;
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    const hint = input === code ? ['code-hint'] : [];
    const ids = [...hint, ...(text ? [at.id] : [])].join(' ');
    if (ids) input.setAttribute('aria-describedby', ids);
    else input.removeAttribute('aria-describedby');
  };
  const busy = (is: boolean) => {
    code.readOnly = name.readOnly = is;
    connect.setAttribute('aria-disabled', String(is));
    connect.replaceChildren(...(is ? [make('span', { class: 'working', 'aria-hidden': 'true' }), 'Connecting'] : ['Connect']));
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void send();
  });

  async function send() {
    if (connect.getAttribute('aria-disabled') === 'true') return;
    mark(code, codeSaid, '');
    mark(name, nameSaid, '');
    otherSaid.textContent = '';
    const given = linked ?? code.value;
    if (!given.trim()) {
      mark(code, codeSaid, 'Type the code first.');
      return code.focus();
    }
    if (!name.value.trim()) {
      mark(name, nameSaid, 'A device needs a name.');
      return name.focus();
    }
    // Before anything: the code works once, and a device that cannot keep what it gets is of no use.
    if (!storageAllows('writing')) return void (otherSaid.textContent = NO_STORAGE);
    busy(true);
    let reply: { ok: true; value: Paired } | { ok: false; problem: Problem };
    try {
      const body: PairRequest = { code: given, name: name.value, kind: inApp ? 'app' : 'browser' };
      const response = await fetch(REMOTE_PATHS.pair, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ANSWER) });
      reply = (await response.json()) as typeof reply;
    } catch {
      busy(false);
      otherSaid.textContent = `${first(mac)} does not answer. It may be asleep, or Tailscale is off on this device. Try it again.`;
      return;
    }
    if (reply.ok) {
      try {
        keepProof(reply.value.proof!);
        keepDevice(reply.value.deviceId);
        sessionStorage.setItem(ADDED, '1');
      } catch {
        // It takes itself away again, so that the computer does not list a device that cannot be used.
        const gone = await fetch(REMOTE_PATHS.me, { method: 'DELETE', headers: { [PROOF_HEADER]: reply.value.proof! }, signal: AbortSignal.timeout(ANSWER) }).then((response) => response.ok, () => false);
        forgetPageSaves(); // Or the next load takes what did fit for a device that was removed.
        busy(false);
        linked = null;
        codeField.hidden = false;
        code.value = '';
        const left = gone ? '' : ` Remove “${reply.value.name}” in Settings, Remote on ${mac}.`;
        otherSaid.textContent = `${NO_STORAGE} You need a new code.${left}`;
        return;
      }
      show(make('section', { role: 'status' }, logo(), make('h1', {}, `Opening ${mac}`), make('p', {}, 'This takes a moment the first time.')));
      return location.replace('/');
    }
    busy(false);
    const { about, text } = said(reply.problem, mac, linked !== null);
    if (about === 'name') {
      mark(name, nameSaid, text);
      return name.focus();
    }
    if (about === 'code') {
      linked = null; // The link is used up, so the code is typed now.
      codeField.hidden = false;
      mark(code, codeSaid, text);
      code.focus();
      return code.select();
    }
    otherSaid.textContent = text;
  }

  show(form);
  // Where typing begins; with a finger, not in a field, or the keyboard covers the text.
  if (matchMedia('(pointer: coarse)').matches) title.focus();
  else (linked ? name : code).focus();
}
