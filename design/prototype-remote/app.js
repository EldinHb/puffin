const of = new URLSearchParams(location.search);
const root = document.documentElement;
root.dataset.mode = of.get('mode') ?? 'light';
const at = (id) => document.getElementById(id);

/** Which of the three layouts. In the app, also in the window of another Puffin, it is always the wide one. */
function measure() {
  const isCoarse = of.has('touch') || matchMedia('(pointer: coarse)').matches;
  const isShort = isCoarse && Math.min(innerWidth, innerHeight) <= 480; // The app asks `screen`, because a keyboard makes the window lower.
  const isApp = S.place === 'mac' || S.isApp;
  const screen = isApp ? 'wide' : innerWidth <= 640 || isShort ? 'phone' : innerWidth < 1024 ? 'tablet' : 'wide';
  root.dataset.screen = screen;
  root.toggleAttribute('data-touch', !isApp && (isCoarse || screen === 'phone'));
  root.toggleAttribute('data-turned', screen === 'phone' && innerWidth > 640);
  root.toggleAttribute('data-remote', S.place === 'remote');
  root.toggleAttribute('data-keyboard', S.keyboard && screen === 'phone');
  return screen;
}

const which = () => `<p class="whichmac">${icon('laptop_mac')}<span>${MAC}</span></p>`;
const LINES2 = {
  lost: () => `<p class="connection" role="status">${icon('cloud_off')}<span>${MAC} does not answer. Puffin keeps trying.</span>${button('text', 'Try now', 'try')}</p>`,
  newer: () => `<p class="connection" role="status">${icon('refresh')}<span>${MAC} has a newer Puffin. What you typed stays.</span>${button('text', 'Load again', 'try')}</p>`,
};
const badges = { inbox: '2' };
const shownCats = () => CATEGORIES;

function draw() {
  const screen = measure();
  const isPhone = screen === 'phone';
  closeSheet();
  at('float').innerHTML = '';
  document.body.classList.toggle('noside', S.noside && !isPhone);
  document.body.dataset.view = S.view;
  if (S.place === 'pair') {
    for (const id of ['top', 'rail', 'side', 'work', 'nav']) at(id).innerHTML = '';
    at('nav').hidden = at('rail').hidden = true;
    at('top').innerHTML = S.isApp ? '<span class="lights" style="z-index:1"><i></i><i></i><i></i></span>' : '';
    at('work').innerHTML = pairPage();
    return focusFirst();
  }
  at('nav').hidden = at('rail').hidden = false;
  const line = S.line2 ? LINES2[S.line2]() : '';
  at('top').innerHTML = isPhone
    ? (S.view === 'tab'
      ? `<div class="phonebar">${iconButton('arrow_back', `Back to ${CATEGORIES.find(([id]) => id === S.cat)[1]}`, 'back')}<div><h1 tabindex="-1">${esc(titleOf(S.tab))}</h1><small>${subOf(S.tab)}</small></div>${iconButton('more_horiz', 'More for this tab', 'tab-menu', '', 'aria-haspopup="menu"')}</div>`
      : `<div class="listbar">${which()}</div>`) + line
    : `${S.place === 'mac' || S.isApp ? '<span class="lights"><i></i><i></i><i></i></span>' : ''}${line}${S.place === 'remote' ? which() : ''}`;
  at('rail').innerHTML = CATEGORIES.map(([id, name, of]) => `${id === 'settings' ? '<span class="grow"></span>' : ''}<button type="button" class="${S.cat === id ? (S.noside ? 'was' : 'open') : ''}" aria-expanded="${S.cat === id && !S.noside}" aria-label="${name}${badges[id] ? `, ${badges[id]} waiting for you` : ''}" data-do="cat" data-arg="${id}">${icon(of, '', S.cat === id)}${badges[id] ? `<span class="badge" aria-hidden="true">${badges[id]}</span>` : ''}</button>`).join('');
  at('side').innerHTML = listOf(S.cat);
  at('side').setAttribute('aria-label', CATEGORIES.find(([id]) => id === S.cat)[1]);
  at('side').inert = isPhone ? S.view === 'tab' : S.noside;
  at('work').inert = isPhone && S.view === 'list';
  if (S.view === 'tab' && !S.tabs.includes(S.tab)) S.tabs.push(S.tab);
  const near = S.tabs.slice(-Math.max(1, Math.floor((innerWidth - 340) / 210)));
  const strip = (near.includes(S.tab) ? near : [S.tab]).map((tab) => `<div class="tab" role="tab" tabindex="${tab === S.tab ? 0 : -1}" aria-selected="${tab === S.tab}" data-do="open" data-arg="${tab}">${icon(iconOf(tab))}<span class="name"><span>${esc(titleOf(tab))}</span></span><span class="x" aria-hidden="true">${icon('close')}</span></div>`).join('');
  at('work').innerHTML = `<div class="pane focus" style="inset:0"><header class="strip"><div class="tabs" role="tablist" aria-label="Tabs">${strip}</div>${iconButton('add', 'Open in this pane', 'nothing')}</header></div><section class="content" data-focus style="${isPhone ? 'inset:0' : 'inset:42px 0 0'}" role="tabpanel" aria-label="${esc(titleOf(S.tab))}"><div class="view">${viewOf(S.tab)}</div></section>`;
  // Five, always the same. What is chosen is said by a shape and by aria-current too.
  const nav = [['inbox', 'Inbox', 'inbox'], ['chats', 'Chats', 'forum'], ['find', 'Find', 'search'], ['tabs', 'Tabs', 'tab'], ['more', 'More', 'more_horiz']];
  const isIn = (id) => S.view === 'list' && (id === S.cat || (id === 'more' && !['inbox', 'chats'].includes(S.cat)));
  at('nav').innerHTML = nav.map(([id, name, of]) => `<button type="button" data-do="nav" data-arg="${id}" ${isIn(id) ? 'aria-current="page"' : ''} ${['find', 'tabs', 'more'].includes(id) ? 'aria-haspopup="dialog"' : ''} aria-label="${{ inbox: 'Inbox, 2 waiting for you', tabs: `Tabs, ${S.tabs.length} open` }[id] ?? name}"><span>${icon(of, '', isIn(id))}${id === 'inbox' ? '<span class="badge">2</span>' : id === 'tabs' ? `<span class="badge of-plugin">${S.tabs.length}</span>` : ''}</span><span>${name}</span></button>`).join('');
  if (S.keyboard && isPhone) at('float').insertAdjacentHTML('beforeend', '<div class="fakekeys" aria-hidden="true">The keyboard of the phone</div>');
  if (S.dialog) {
    at('float').insertAdjacentHTML('beforeend', DIALOGS[S.dialog]());
    const dialog = at('float').querySelector('dialog');
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); DO.dialog(); draw(); });
    dialog.showModal();
  }
  focusFirst();
  if (S.sheet && isPhone) SHEETS[S.sheet]();
}
function focusFirst() {
  const inTouch = root.hasAttribute('data-touch');
  const first = document.querySelector('dialog[open] [data-first]') ?? document.querySelector('[data-first]');
  // A text box would open the keyboard by itself, so on a touch screen the title gets the focus.
  (first && (!inTouch || !first.matches('input, textarea')) ? first : document.querySelector('dialog h2, .phonebar h1, .pairpage h1'))?.focus({ preventScroll: true });
}

// ---- Menus, which are sheets on a phone ----
let anchor = null;
function closeSheet() { document.querySelectorAll('.menu, .scrim').forEach((one) => one.remove()); }
function menu(from, label, items) {
  closeSheet();
  anchor = from;
  const isPhone = root.dataset.screen === 'phone';
  document.body.insertAdjacentHTML('beforeend', `${isPhone ? '<div class="scrim"></div>' : ''}<div class="menu" role="menu" aria-label="${esc(label)}">${isPhone ? `<h2>${esc(label)}</h2>` : ''}${items.map((one, i) => (one.head ? `<p class="menu-head">${one.head}</p>` : `<button type="button" role="menuitem" data-item="${i}" ${one.checked ? 'aria-checked="true"' : ''}>${one.icon ? icon(one.icon) : ''}<span>${one.text}${one.sub ? `<small class="dim">${one.sub}</small>` : ''}</span>${one.checked ? icon('check') : ''}${one.badge ? `<span class="badge of-plugin">${one.badge}</span>` : ''}</button>${one.close ? `<button type="button" role="menuitem" class="shut" data-close="${i}" aria-label="Close ${one.text}">${icon('close')}</button>` : ''}`)).join('')}${isPhone ? '<button type="button" class="cancel" data-item="-1">Cancel</button>' : ''}</div>`);
  const box = document.querySelector('.menu');
  if (!isPhone && from) { const r = from.getBoundingClientRect(); box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`; box.style.top = `${r.bottom + box.offsetHeight > innerHeight - 8 ? r.top - box.offsetHeight - 6 : r.bottom + 6}px`; }
  const shut = () => { S.sheet = null; closeSheet(); anchor?.isConnected && anchor.focus(); };
  box.addEventListener('click', (event) => {
    const closes = event.target.closest('[data-close]');
    if (closes) { event.stopPropagation(); items[closes.dataset.close].close(); draw(); return; }
    const one = event.target.closest('[data-item]');
    if (!one) return;
    event.stopPropagation();
    shut();
    const item = items[one.dataset.item];
    if (item?.run) { item.run(); draw(); }
  });
  box.addEventListener('keydown', (event) => {
    const all = [...box.querySelectorAll('button')];
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (by) { event.preventDefault(); all.at((all.indexOf(document.activeElement) + by) % all.length).focus(); }
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); shut(); }
  });
  document.querySelector('.scrim')?.addEventListener('click', shut);
  (box.querySelector('[aria-checked=true]') ?? box.querySelector('button')).focus();
}
const SHEETS = {
  more: () => menu(document.querySelector('[data-arg=more]'), `${MAC}`, [...CATEGORIES.slice(2).map(([id, text, of]) => ({ text, icon: of, badge: id === 'git' ? '3' : '', run: () => { S.cat = id; S.view = 'list'; } })), { head: 'Open' }, { text: 'Terminal', icon: 'terminal', run: () => DO.open('terminal') }, { text: 'Browser', icon: 'web', sub: `A page on ${MAC}`, run: () => DO.open('browser') }]),
  tabs: () => menu(document.querySelector('[data-arg=tabs]'), 'Open tabs', S.tabs.map((tab) => ({ text: esc(titleOf(tab)), icon: iconOf(tab), checked: tab === S.tab, run: () => DO.open(tab), close: () => { S.tabs = S.tabs.filter((one) => one !== tab); if (tab === S.tab) DO['close-tab'](); if (!S.tabs.length) S.sheet = null; } }))),
};

let snackTimer;
function snack(text, undo) {
  const box = document.querySelector('.snack');
  box.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  box.classList.add('on');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => box.classList.remove('on'), 7000);
}

const DO = {
  nothing() {},
  open(tab) { S.tab = tab; S.view = 'tab'; S.dialog = null; S.line = null; if (root.dataset.screen === 'tablet') S.noside = true; },
  back() { S.view = 'list'; S.keyboard = false; },
  page(id) { S.page = id; DO.open('settings'); },
  cat(id) { if (S.cat === id) S.noside = !S.noside; else { S.cat = id; S.noside = false; } },
  nav(id) { if (id === 'find') S.dialog = 'find'; else if (SHEETS[id]) S.sheet = id; else { S.cat = id; S.view = 'list'; } },
  dialog(id) { S.dialog = id || null; S.added = null; S.code = 'ready'; S.sheet = null; },
  switch() { if (S.isOn && S.place === 'remote') { S.dialog = 'turn-off'; return; } S.isOn = !S.isOn; S.state = S.isOn ? 'starting' : 'off'; if (S.isOn) setTimeout(() => { if (S.state === 'starting') { S.state = 'on'; draw(); } }, 1400); },
  trusted() { S.trusted = !S.trusted; },
  'off-now'() { S.place = 'pair'; S.pair = 'off'; S.dialog = null; },
  solve() { S.state = S.isOn ? 'on' : 'off'; S.isTrouble = false; }, trouble(id) { S.state = id; S.isOn = id !== 'not-undone'; },
  copy() { snack('Copied'); },
  code(id) { S.code = id; },
  come() { S.added = 'iPhone'; S.devices = [...new Set([DEVICES[0], ...S.devices])]; },
  rename(id) { S.renaming = id || null; },
  remove(id) { S.removing = id; S.added = null; S.dialog = 'remove'; },
  'remove-now'() { const one = S.devices.find(({ id }) => id === S.removing); S.dialog = null; if (S.place === 'remote' && S.removing === 'd1') { S.place = 'pair'; S.pair = 'removed'; return; } S.devices = S.devices.filter(({ id }) => id !== S.removing); snack(`“${one.name}” is removed`); },
  other() { Object.assign(S, { place: 'remote', isApp: true, tab: 'chat:export', cat: 'chats' }); },
  forget() { S.dialog = 'forget'; }, 'forget-now'() { S.others = []; S.dialog = null; snack('“Greenhouse Mac” is forgotten'); },
  pair(id) { S.pair = id; },
  asks() { S.asksOpen = !S.asksOpen; },
  answer(what) { S.allowed = true; S.asksOpen = false; snack(what === 'yes' ? 'Allowed once' : 'Not allowed'); },
  accept(what) { if (what === 'away') return snack('Thrown away', true); S.accepted = true; },
  line(i) { S.line = i === '' || S.line === Number(i) ? null : Number(i); },
  'line-by'(by) { S.line = Math.max(0, Math.min(LINES.length - 1, S.line + Number(by))); },
  key(key) { if (key === 'Ctrl') S.ctrl = !S.ctrl; else S.ctrl = false; },
  'touch-page'() { S.typing = true; }, typed() { S.typing = false; },
  'close-tab'() { S.tabs = S.tabs.filter((one) => one !== S.tab); S.tab = S.tabs[0] ?? 'inbox'; S.view = root.dataset.screen === 'phone' ? 'list' : 'tab'; },
  try() { S.line2 = null; at('live').textContent = 'Connected again'; },
  up() { S.path = S.path.split('/').slice(0, -1).join('/') || '~'; S.find = ''; },
  into(name) { const to = `${S.path}/${name}`; if (to in FOLDERS) S.path = to; else { FOLDERS[to] = []; S.path = to; } S.find = ''; },
  'folder-open'() { snack(`${S.path.split('/').at(-1)} is open`); S.dialog = null; },
};
// These open a menu, so nothing is drawn again.
const MENUS = {
  ways: (from) => menu(from, 'More answers', [{ text: 'Always allow', sub: 'npm install in garden-planner, without asking', run: () => DO.answer('yes') }, { text: 'Allow, and switch this chat to Auto', sub: 'It then judges by itself what is safe', run: () => DO.answer('yes') }]),
  mode: (from) => menu(from, 'Mode', [['Ask', 'Asks before edits and commands'], ['Accept edits', 'Changes project files without asking'], ['Plan', 'Reads and makes a plan, changes nothing'], ['Auto', 'Judges by itself what is safe'], ['Full access', 'Asks nothing']].map(([text, sub], i) => ({ text, sub, checked: i === 1, run() {} }))),
  attach: (from) => menu(from, 'Add to your message', [{ text: 'Files from this device…', sub: 'Photos, videos or other files', icon: 'attach_file', run: () => { S.files = true; } }, { text: 'Issue or pull request…', sub: 'Your agent reads it with your message', icon: 'adjust', run() {} }]),
  'chat-menu': (from) => menu(from, CHATS.find(({ id }) => id === from.dataset.arg).title, [{ text: 'Rename', icon: 'edit', run() {} }, { text: 'Branches', icon: 'account_tree', run() {} }, { text: 'Remove', icon: 'delete', run: () => snack('Removed', true) }]),
  'tab-menu': (from) => menu(from, titleOf(S.tab), [...(S.tab === 'terminal' ? [{ text: 'Larger text', icon: 'add', run() {} }, { text: 'Smaller text', icon: 'search', run() {} }, { text: 'Show the text to copy', icon: 'content_copy', run() {} }] : [{ text: 'Rename', icon: 'edit', run() {} }, { text: 'Show the changes', icon: 'difference', run: () => DO.open('changes') }]), { text: 'Close this tab', icon: 'close', run: () => DO['close-tab']() }]),
  'page-menu': (from) => menu(from, 'My garden', [{ text: 'Forward', icon: 'arrow_forward', run() {} }, { text: 'Load again', icon: 'refresh', run() {} }, { text: 'Point at something to change it', icon: 'ads_click', run() {} }, { text: 'Show the page as text', sub: 'For a screen reader, and to copy', icon: 'description', run() {} }]),
};

document.addEventListener('click', (event) => {
  const one = event.target.closest('[data-do]');
  if (!one || one.getAttribute('aria-disabled') === 'true') return;
  const { do: does, arg } = one.dataset;
  if (MENUS[does]) return MENUS[does](one);
  DO[does](arg);
  draw();
  const again = [...document.querySelectorAll(`[data-do="${does}"]`)].find((other) => other.dataset.arg === arg);
  if (['key', 'asks', 'line-by', 'rename', 'trouble', 'switch', 'trusted'].includes(does)) again?.focus();
});
document.addEventListener('submit', (event) => {
  event.preventDefault();
  const { form, arg } = event.target.dataset;
  if (form === 'pair') { S.pair = 'busy'; draw(); setTimeout(() => { Object.assign(S, { place: 'remote', view: 'list', cat: 'inbox', isOn: true, state: 'on', devices: [...DEVICES] }); draw(); }, 900); }
  if (form === 'rename') { const text = event.target.querySelector('input').value.trim(); if (!text) return; S.devices = S.devices.map((one) => (one.id === arg ? { ...one, name: text } : one)); S.renaming = null; draw(); }
  if (form === 'connect') {
    const link = event.target.link.value.trim();
    if (!/^(https:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net/i.test(link)) { at('connect-problem').innerHTML = notice('This is not an address of a Puffin. It ends in .ts.net.'); event.target.link.setAttribute('aria-invalid', 'true'); return; }
    Object.assign(S, { place: 'pair', pair: 'link', isApp: true, dialog: null }); draw();
  }
  if (form === 'send') { S.keyboard = false; draw(); }
});
document.addEventListener('input', (event) => {
  if (!event.target.matches('[data-find]')) return;
  S.find = event.target.value;
  draw();
  const box = document.querySelector('[data-find]');
  box.focus();
  box.setSelectionRange(S.find.length, S.find.length);
});
let lastScreen = null;
addEventListener('resize', () => { const now = measure(); if (now !== lastScreen) draw(); lastScreen = now; });

SCREENS[Number(of.get('screen') ?? 16)][3](S);
lastScreen = measure();
if (lastScreen === 'tablet') S.noside = true;
draw();
