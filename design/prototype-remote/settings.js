// Small helpers, the page Settings, Remote, its dialogs, and the pairing page.
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const icon = (name, cls = '', filled = false) => `<svg class="ic ${cls}" viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICONS[name][filled ? 1 : 0]}"/></svg>`;
const button = (look, text, does, arg = '', more = '') => `<button type="button" class="${look}" data-do="${does}" data-arg="${esc(arg)}" ${more}>${text}</button>`;
const iconButton = (name, label, does, arg = '', more = '') => button('icon', icon(name), does, arg, `aria-label="${esc(label)}" ${more}`);
const working = '<span class="mark on bare" aria-hidden="true"></span>';
const notice = (text) => `<div class="notice" role="alert">${icon('error')}<span>${text}</span></div>`;
const setting = (text, small, isOn, does, label = text) => `<div class="setting"><div><span>${text}</span><small class="dim">${small}</small></div><button type="button" class="switch" role="switch" aria-checked="${isOn}" aria-label="${esc(label)}" data-do="${does}"><i>${isOn ? icon('check') : ''}</i></button></div>`;

const S = { place: 'mac', cat: 'chats', tab: 'chat:frost', view: 'tab', page: 'remote', isOn: false, state: 'off', isTrouble: false, devices: [], renaming: null, code: 'ready', added: null, dialog: null, removing: null, sheet: null, pair: 'link', tabs: ['chat:frost', 'chat:export', 'changes', 'terminal', 'browser'], asksOpen: false, allowed: false, accepted: false, line: null, line2: null, keyboard: false, appClosed: false, files: false, isApp: false, noside: false, path: '~/Projects', find: '', ctrl: false, draft: {}, typing: false, trusted: false, others: ['Greenhouse Mac'] };
const mac = () => (S.place === 'mac' ? 'this Mac' : MAC);

const CAN = () => `A device that you add can do everything that you can do here: read your code, run commands and agents on ${mac()}, and change your safeguards.`;

function stateCard() {
  if (S.state === 'starting') return `<div class="remotestate" role="status"><p>${working}<span>Asking Tailscale for an address</span></p><p class="dim">The first time this can take a minute.</p></div>`;
  if (S.state === 'on') {
    return `<div class="remotestate" role="status"><p>${icon('check_circle', 'good', true)}<span>On. Your devices reach ${mac()} at</span></p><code>https://${HOST}</code><div class="row">${button('tonal', 'Copy the address', 'copy')}</div><p class="dim">Only devices in your Tailscale network can open it, and it lets in only those that you add. Tailscale puts the name of this address in a public list of certificates.</p></div>`;
  }
  const [title, fix, act] = STATES[S.state];
  // What only the Mac itself can open is no button from afar.
  return `<div class="remotestate" role="alert"><p>${icon('error', 'bad')}<span>${title}</span></p><p>${fix}</p>${S.isOn ? `<p class="dim">${S.devices.length ? 'Your devices cannot reach this Mac until then. ' : ''}Puffin goes on by itself as soon as this is solved.</p>` : ''}<div class="row">${button('tonal', act, 'solve')}${['Try again', 'Look again'].includes(act) ? '' : button('text', 'Look again', 'solve')}</div></div>`;
}

function deviceRow(one) {
  const isThis = S.place === 'remote' && one.id === 'd1';
  if (S.renaming === one.id) {
    return `<li class="device">${icon(one.kind)}<div><form data-form="rename" data-arg="${one.id}"><input class="input" data-first aria-label="Name of this device" maxlength="40" value="${esc(one.name)}"><button class="tonal">Save</button>${button('text', 'Cancel', 'rename')}</form></div></li>`;
  }
  return `<li class="device" aria-labelledby="name-${one.id}">${icon(one.kind)}<div><b id="name-${one.id}">${esc(one.name)}</b><small>${one.with} · ${isThis ? '<span class="now">This device</span>' : one.now ? '<span class="now">Connected now</span>' : one.seen}</small></div><div class="row">${button('text', 'Rename', 'rename', one.id, `aria-describedby="name-${one.id}"`)}${button('text', 'Remove', 'remove', one.id, `aria-describedby="name-${one.id}"`)}</div></li>`;
}

function remotePage() {
  const isHere = S.place === 'mac';
  const trouble = S.isTrouble ? `<p class="dim">Sketch: ${Object.keys(STATES).map((id) => button('text', id, 'trouble', id)).join('')}</p>` : '';
  return `<div class="remote" tabindex="-1">
    <h2>Remote</h2>
    <p class="dim">Use this Puffin from your phone, a tablet, a browser or another Mac. It goes through Tailscale, so nothing is open to the internet.</p>
    ${setting('Let other devices use this Puffin', CAN(), S.isOn, 'switch')}
    ${S.state === 'off' ? '' : stateCard() + trouble}
    ${S.isOn ? `<h3>Devices</h3>${S.devices.length ? `<ul class="devices" aria-label="Devices">${S.devices.map(deviceRow).join('')}</ul>` : '<p>No devices yet. Add one to use this Puffin from there.</p>'}<div class="row">${button('tonal', `${icon('add')} Add a device`, 'dialog', 'add', S.state === 'on' ? '' : 'aria-disabled="true" aria-describedby="why-not"')}${S.state === 'on' ? '' : '<span id="why-not" class="dim">You can add one as soon as this Mac has its address.</span>'}</div>` : ''}
    ${S.isOn ? `<h3>When you are away</h3><p>Puffin goes on in the background when you quit it, so that your devices can still reach ${mac()}. A Mac that sleeps cannot be reached.</p>${isHere ? setting('Open Puffin when I log in', 'After a restart nothing can reach this Mac until Puffin is open.', true, 'nothing') : ''}` : ''}
    ${isHere ? `<h3>Other Puffins</h3><p class="dim">Each opens in a window of its own. What you do there happens on that Mac.</p><ul class="devices" aria-label="Other Puffins">${S.others.map((name) => `<li class="device">${icon('laptop_mac')}<div><b>${name}</b><small>greenhouse-mac.fern-lake.ts.net</small></div><div class="row">${button('text', 'Open', 'other', name)}${button('text', 'Forget', 'forget', name)}</div></li>`).join('')}</ul><div class="row">${button('tonal', 'Connect to another Puffin', 'dialog', 'connect')}</div>` : ''}
  </div>`;
}

const qr = `<svg class="qr" viewBox="-3 -3 ${QR.size + 6} ${QR.size + 6}" role="img" aria-label="QR code with the link. The link and the code stand beside it as text." shape-rendering="crispEdges"><path d="${QR.path}"/></svg>`;
const confirmBox = (title, body, buttons, cls = '') => `<dialog class="palette confirm ${cls}" aria-labelledby="dialog-title"><h2 id="dialog-title">${title}</h2>${body}${buttons ? `<div class="row end">${buttons}</div>` : ''}</dialog>`;

const DIALOGS = {
  add() {
    if (S.added) return confirmBox(`“${S.added}” is added`, `<p id="confirm-text">It can now do everything that you can do here. Is it not yours? Remove it at once.</p>`, button('text', 'Remove it', 'remove', 'd1') + button('filled', 'Done', 'dialog', '', 'data-first'), 'pairing');
    if (S.code !== 'ready') {
      const why = S.code === 'over' ? 'This code is over. It worked for 5 minutes.' : 'Somebody typed a wrong code 5 times, so this one stopped.';
      return confirmBox('Add a device', `<div id="confirm-text"><p>${why}</p></div>`, button('text', 'Cancel', 'dialog') + button('filled', 'New code', 'code', 'ready', 'data-first'), 'pairing');
    }
    return confirmBox('Add a device', `<div id="confirm-text"><div class="pairgrid">${qr}<ol><li>Turn on Tailscale there, in the same network as ${mac()}.</li><li>Scan this with its camera. Or open <b>${HOST}</b> there and type<span class="paircode" aria-label="Code: 7 K Q 4 M, X 2 R 9 T">7KQ4M-X2R9T</span></li><li>Give the device a name there.</li></ol></div><div class="pairlink"><code>https://${HOST}/#pair=7KQ4M-X2R9T</code>${button('tonal', 'Copy the link', 'copy')}</div><p class="dim">For Puffin on another Mac: choose “Connect to another Puffin” there, and paste this link. The link and the code work once, until 14:07, and only while this is open.</p><p><b>${CAN()}</b> Keep the link and the code to yourself.</p></div>`, button('text', 'Sketch: a device comes in', 'come') + button('text', 'Sketch: it is over', 'code', 'over') + button('filled', 'Cancel', 'dialog', '', 'data-first'), 'pairing');
  },
  remove() {
    const one = S.devices.find(({ id }) => id === S.removing) ?? DEVICES[0];
    const isThis = S.place === 'remote' && one.id === 'd1';
    return confirmBox(isThis ? 'Remove the device that you use now?' : `Remove “${esc(one.name)}”?`, `<p id="confirm-text">${isThis ? `This page then stops at once. To come back you need a new code, from ${MAC} or from another device.` : 'It loses the connection at once. What it started goes on. To use it again, add it again.'}</p>`, button('text', 'Cancel', 'dialog', '', 'data-first') + button('filled', 'Remove', 'remove-now'));
  },
  'turn-off'() {
    return confirmBox('Turn off Remote from here?', `<p id="confirm-text">You lose the connection at once, and so do all other devices. You can only turn it on again on ${MAC} itself.</p>`, button('text', 'Cancel', 'dialog', '', 'data-first') + button('filled', 'Turn off', 'off-now'));
  },
  forget: () => confirmBox('Forget “Greenhouse Mac”?', '<p id="confirm-text">Its window closes, and this Mac loses what it kept of it, such as messages that you did not send. To use it again you need a new link from there.</p>', button('text', 'Cancel', 'dialog', '', 'data-first') + button('filled', 'Forget', 'forget-now')),
  connect: () => confirmBox('Connect to another Puffin', '<div id="confirm-text"><p>On the other Mac, open Settings, Remote, and choose “Add a device”. Copy the link there, and paste it here.</p><form data-form="connect" id="connect-form"><label class="labelled">Link or address<input class="input" data-first name="link" autocomplete="off" spellcheck="false" placeholder="https://name-of-the-mac.your-network.ts.net"></label><div id="connect-problem"></div></form></div>', button('text', 'Cancel', 'dialog') + '<button class="filled" form="connect-form">Connect</button>'),
};

// ---- Before anything of Puffin is there ----

function pairPage() {
  const logo = '<img src="../logo/puffin-icon.png" alt="">';
  const says = (title, text, buttons, role = 'status') => `<div class="pairpage"><section role="${role}">${logo}<h1 tabindex="-1" data-first>${title}</h1><p>${text}</p>${buttons ? `<div class="row">${buttons}</div>` : ''}</section></div>`;
  if (S.pair === 'removed') return says('This device was removed', `Somebody removed it in Puffin on ${MAC}. What this device kept of it is gone too. To use it again you need a new code.`, button('filled', 'Type a new code', 'pair', 'typed'), 'alert');
  if (S.pair === 'off') return says(`Remote is off on ${MAC}`, 'Somebody turned it off there. This page goes on by itself when it is on again. What you typed is still here.', '');
  if (S.pair === 'asleep') return says(`${MAC} does not answer`, 'It may be asleep or off. Or Tailscale is off, there or on this Mac. Puffin keeps trying.', button('tonal', 'Try now', 'pair', 'asleep') + button('text', 'Close this window', 'nothing'));
  if (S.pair === 'busy') return says(`Opening ${MAC}`, 'This takes a moment the first time.', '');
  const isLink = S.pair === 'link';
  const problem = { wrong: `This code is not right, or it does not work any more. A code works once, and for 5 minutes. Look on ${UNKNOWN}, and choose “New code” there if it is gone.`, over: `This link does not work any more. It works once, and for 5 minutes. On ${UNKNOWN}, choose “New code”. Then scan that, or type its code here.`, many: `Too many wrong codes, so ${UNKNOWN} stopped this one. Choose “New code” there, and type that.` }[S.pair];
  return `<div class="pairpage"><form data-form="pair" novalidate>${logo}<h1 tabindex="-1">Connect to ${UNKNOWN}</h1>
    ${isLink ? '' : `<label>Code<input class="input digits" ${problem ? 'data-first aria-invalid="true" aria-describedby="pair-problem"' : 'data-first'} autocapitalize="characters" autocorrect="off" spellcheck="false" autocomplete="one-time-code" maxlength="20" placeholder="XXXXX-XXXXX"></label>`}
    ${problem ? `<div id="pair-problem">${notice(problem)}</div>` : ''}
    ${isLink || problem ? '' : `<p class="dim">You find it on ${UNKNOWN}, in Settings, Remote, “Add a device”.</p>`}
    <label>Name of this device<input class="input" ${isLink ? 'data-first' : ''} maxlength="40" value="iPhone" autocomplete="off"></label>
    <p>This device can then do everything that you can do in Puffin on ${UNKNOWN}: read your code, run commands and change your safeguards. Only do this on a device of your own.</p>
    <button class="filled">Connect</button></form></div>`;
}
