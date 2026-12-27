// Draws the window again after each change, and keeps the focus. A sketch: the app does this with React.
const TABS = { inbox: ['inbox', 'Inbox'], pulls: ['merge', 'Pull requests'], pr: ['merge', ''], settings: ['settings', 'Pull requests'], rules: ['rule', 'What Puffin may approve'], chat: ['forum', 'Compare dates across zones'], projects: ['settings', 'Projects'], notices: ['settings', 'Notifications'], plugin: ['extension', 'Weather board'] };
const VIEWS = { inbox: inboxView, pulls: pullsView, pr: prView, settings: settingsView, rules: rulesView, chat: () => (S.tab.of === 'disagree' ? watchedChat() : S.tab.of ? longChat() : chatView()), projects: projectsView, notices: noticesView, plugin: pluginView };
const nameOfTab = ({ kind, n, of }) => (kind === 'pr' ? `Pull request ${n}` : of ? ITEMS[of].chat : TABS[kind][1]);

const pane = (tab, view, place, isFocus) => `<section class="pane ${isFocus ? 'focus' : ''}" style="${place}"><div class="strip"><div class="tabs" role="tablist"><div class="tab" role="tab" aria-selected="true" tabindex="0">${icon(TABS[tab.kind][0], { filled: true })}<span class="name"><span>${esc(nameOfTab(tab))}</span></span><span class="x">${icon('close')}</span></div></div><button type="button" class="icon" aria-label="Open">${icon('add')}</button></div></section>
  <div class="content" ${isFocus ? 'data-focus' : ''} style="${place};top:42px"><div class="view">${view}</div></div>`;

function draw() {
  const key = document.activeElement?.dataset?.key;
  const scrolls = [...document.querySelectorAll('.scroll')].map((one) => one.scrollTop);
  const was = draw.what;
  draw.what = JSON.stringify([S.tab, S.sel, S.period, S.bundleAt, S.cat]);
  document.documentElement.dataset.mode = S.mode;
  document.body.classList.toggle('noside', S.noside);
  document.getElementById('top').innerHTML = '<span class="lights"><i></i><i></i><i></i></span>';
  document.getElementById('rail').innerHTML = railView();
  document.getElementById('side').innerHTML = sideView();
  const view = VIEWS[S.tab.kind]();
  const right = 'left:calc(100% - 392px);right:0;top:0;bottom:0';
  document.getElementById('work').innerHTML = S.beside ? pane(S.tab, view, 'left:0;right:50.4%;top:0;bottom:0', true) + pane({ kind: 'chat', of: 'question' }, waitingChat(), 'left:50.4%;right:0;top:0;bottom:0', false) : S.split ? pane({ kind: 'chat' }, chatView(), 'left:0;right:400px;top:0;bottom:0', false) + pane(S.tab, view, right, true) : pane(S.tab, view, 'inset:0', true);
  if (was === draw.what) document.querySelectorAll('.scroll').forEach((one, i) => (one.scrollTop = scrolls[i] ?? 0));
  placeAsks(was !== draw.what);
  if (key === 'card') toCard();
  else if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
  if (S.consent) document.querySelector('.fullask')?.scrollIntoView({ block: 'nearest' });
  document.querySelector('#float dialog')?.remove();
  if (S.dialog) { document.getElementById('float').insertAdjacentHTML('beforeend', dialogView()); const own = document.querySelector('#float dialog'); own.showModal(); own.addEventListener('cancel', () => { S.dialog = null; }); }
}

/** The focus goes to the card. From the list it goes on to the main button, but only when that just opens something: a second Enter never decides. */
function toCard(fromList) {
  const main = document.querySelector('#work .col .filled');
  if (fromList && /^(Look at|Open|Start with) /.test(main?.textContent ?? '')) return main.focus();
  const card = document.querySelector('#work .col :is(.card, .approval)') ?? document.querySelector('#work .col');
  if (!card) return;
  card.tabIndex = -1;
  card.dataset.key = 'card';
  card.focus();
}

const go = (kind) => { S.tab = { kind }; S.cat = { pulls: 'git', settings: 'settings', rules: 'settings', projects: 'settings', notices: 'settings', chat: 'chats', plugin: 'plugins', inbox: 'inbox' }[kind]; S.consent = null; };
const openPr = (n) => { S.tab = { kind: 'pr', n: Number(n) }; S.cat = 'git'; };
/** What needs a yes first asks for it below the choice. Less is at once. */
const set = (id, value) => { if (value === 'self') S.consent = id; else { S[id] = value; S.consent = null; if (id === 'own') S.watchHere = value; } };
function later(anchor) {
  const id = S.sel;
  const put = (until) => { S.later.push({ id, until }); const list = S.later; leave(id, `Back ${until}`); S.later = list; };
  menu(anchor, [{ head: ['question', 'approval'].includes(ITEMS[id].kind) && !ITEMS[id].meanwhile ? 'The agent waits until you answer' : 'Bring it back' }, { text: 'With the next summary', sub: '14:00', icon: 'schedule', run: () => put('at 14:00') }, { text: 'Tomorrow', sub: 'Monday, 09:00', icon: 'schedule', run: () => put('tomorrow') }, { text: 'Next week', sub: 'Monday 4 January, 09:00', icon: 'schedule', run: () => put('4 January') }]);
}

const DO = {
  none: () => snack('Not in this prototype'),
  undo: () => { undoing?.(); undoing = null; document.querySelector('.snack').classList.remove('on'); },
  cat: (id) => { if (S.cat === id && id !== 'inbox') S.noside = !S.noside; else S.noside = false; S.cat = id; if (id === 'inbox') choose(S.sel && S.waiting.includes(S.sel) ? S.sel : S.waiting[0] ?? null); if (id === 'git') go('pulls'); if (id === 'settings') go('settings'); if (id === 'chats') go('chat'); if (id === 'plugins') go('plugin'); },
  choose: (id) => choose(id),
  period: (id) => { S.period = id; S.sel = null; S.tab = { kind: 'inbox' }; S.cat = 'inbox'; },
  step: (by) => { const all = [...S.waiting, ...S.asks]; const at = all.indexOf(S.sel) + Number(by); if (all[at]) choose(all[at]); },
  ...ASKS_DO,
  later: (_, anchor) => later(anchor),
  'later-fold': () => { S.laterOpen = !S.laterOpen; },
  'back-now': () => { const { id } = S.later.find((one) => one.id === S.sel); S.later = S.later.filter((one) => one.id !== id); S.waiting.unshift(id); choose(id); },
  'open-place': () => { const { kind, pr } = ITEMS[S.sel] ?? { pr: 41 }; if (pr) return openPr(pr); if (kind === 'bundle') return go('pulls'); if (kind === 'approval') return go('chat'); snack('Opens the chat, at the question'); },
  'open-changes': () => snack('Opens the chat, with its changes beside it'),
  answer: (name) => ITEMS[S.sel].meanwhile ? DO.settle(`You answered “${name}”. The agent gets it now`) : leave(S.sel, `You chose “${name}”. The agent goes on`, false),
  allow: () => leave('approval', 'Allowed. The agent goes on', false),
  refuse: () => leave('approval', 'Not allowed. The agent goes on without it', false),
  auto: () => { S.isAuto = true; S.waiting = S.waiting.filter((id) => id !== 'approval'); snack('This chat is in Auto now'); },
  handled: (say) => { const id = S.tab.kind === 'inbox' ? S.sel : S.tab.n === 38 ? 'review' : 'disagree'; const tab = S.tab; leave(id, say, false); if (tab.kind !== 'inbox') S.tab = tab; },
  merged: () => leave('merge', 'Merged into main as sam', false),
  'not-merged': () => leave('merge', 'It asks again only after something changed'),
  bundle: (i) => { S.bundleAt = Number(i); },
  'bundle-next': () => { if (S.bundleAt + 1 < bundleRows().length) S.bundleAt++; else leave('bundle', 'That was the last one'); },
  'bundle-back': () => { S.bundleAt = null; },
  fold: (id) => { S.open.has(id) ? S.open.delete(id) : S.open.add(id); },
  pause: () => { S.paused = !S.paused; snack(S.paused ? 'Paused. Nothing goes out by itself' : 'Agents go on. They look at everything again first'); },
  tab: (kind) => { if (kind === 'chat') { S.tab = { kind: 'chat', of: 'disagree' }; S.cat = 'chats'; } else go(kind); },
  'open-pr': (n) => openPr(n),
  filter: (id) => { S.filter = id; },
  'turn-on': (name) => { S.state = 'normal'; if (S.project !== name) chooseProject(name); Object.assign(S, { own: 'ask', reviews: 'mine', comments: 'ask', approve: 'trial', merge: 'off', isOn: true, watchHere: 'ask' }); snack(`On for ${name}. Agents prepare, and you decide what is sent`); },
  'how-here': (_, anchor) => menu(anchor, [{ head: 'On this pull request' }, { text: 'By itself', sub: `Pushes and answers as ${ME}`, checked: S.watchHere === 'self', run: () => { S.watchHere = 'self'; } }, { text: 'Prepare, then ask me', sub: 'You see it before it goes out', checked: S.watchHere === 'ask', run: () => { S.watchHere = 'ask'; } }, { text: 'Nothing', sub: 'No agent looks at it', checked: S.watchHere === 'off', run: () => { S.watchHere = 'off'; } }]),
  solve: (id) => { S.solved.add(id); snack('Marked as solved on GitHub', () => S.solved.delete(id)); },
  unsolve: (id) => { S.solved.delete(id); },
  on: () => { S.isOn = !S.isOn; }, keep: () => { S.keep = !S.keep; },
  own: (v) => set('own', v), reviews: (v) => { S.reviews = v; }, comments: (v) => set('comments', v), approve: (v) => set('approve', v), merge: (v) => set('merge', v),
  agree: (id) => { S[id] = 'self'; if (id === 'own') S.watchHere = 'self'; S.consent = null; }, 'agree-not': () => { S.consent = null; },
  project: (_, anchor) => menu(anchor, ['garden-planner', 'greenhouse-api'].map((text) => ({ text, icon: 'folder', checked: text === S.project, run: () => chooseProject(text) }))),
  kind: (id) => { const { rules } = S; rules.kinds = rules.kinds.includes(id) ? rules.kinds.filter((one) => one !== id) : [...rules.kinds, id]; },
  person: (id) => { S.rules.people = S.rules.people.filter((one) => one !== id); },
  'add-person': (_, anchor) => { const rest = ['mila', 'noor', 'ravi', 'tom', 'jonas'].filter((one) => !S.rules.people.includes(one)); if (rest.length) menu(anchor, [{ head: 'People who can write here' }, ...rest.map((text) => ({ text, run: () => S.rules.people.push(text) }))]); },
  path: (path) => { S.rules.paths.push(path); snack(`Never approves ${path}`, () => { S.rules.paths = S.rules.paths.filter((one) => one !== path); }); },
  'project-menu': (name, anchor) => menu(anchor, [{ text: 'Settings of this project', icon: 'settings', run: () => go('projects') }, { text: 'Remove from Puffin', icon: 'delete', run: () => { S.dialog = 'remove'; } }]),
  'remove-project': () => { S.dialog = 'remove'; },
  'remove-now': () => { S.dialog = null; snack('garden-planner is removed. Its folder stays', () => {}); },
  dialog: (id) => { S.dialog = id || null; },
  'add-plugin': () => { S.dialog = null; S.key = 'none'; go('plugin'); },
  key: (state) => { S.key = state; if (state === 'none') snack('The key is gone from this Mac'); },
};
const FORMS = {
  settle: (text) => DO.settle(`You answered “${text}”. The agent gets it now`),
  about: () => { S.pinned = false; snack('Sent, with what it is about'); },
  answer: (text) => leave(S.sel, `You answered “${text}”. The agent goes on`, false), reply: () => leave(S.sel, 'Sent', false), agree: () => {}, key: () => { S.key = 'saved'; },
  thread: (text, id) => { (S.replies[id] ??= []).push([ME, 'now', text]); snack('Posted as sam'); },
};

document.addEventListener('click', (event) => {
  const tour = event.target.closest('#tour');
  if (tour) return menu(tour, SCREENS.map(([text, setUp]) => ({ text, run: () => show(setUp) })));
  const one = event.target.closest('[data-do]');
  if (!event.target.closest('.menu')) closeMenu();
  if (!one) return;
  DO[one.dataset.do](one.dataset.arg, one);
  if (!document.querySelector('.menu')) draw();
  if (one.dataset.do.startsWith('bundle')) toCard();
});
document.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = event.target.querySelector('[data-words]').value.trim();
  if (!text) return;
  FORMS[event.target.dataset.form](text, event.target.dataset.arg);
  draw();
});
document.addEventListener('change', (event) => {
  const { rule } = event.target.dataset;
  if (!rule) return;
  S.rules[rule] = rule === 'paths' ? event.target.value.split(',').map((one) => one.trim()).filter(Boolean) : Number(event.target.value);
  draw();
});
// One letter does something only in the Inbox, never while you type, never by holding a key, and not in the first moment of a new item.
document.addEventListener('keydown', (event) => {
  if (S.dialog || document.querySelector('.menu')) return;
  const isTyping = event.target.matches('input, textarea');
  if (isTyping && event.key === 'Escape') return event.target.blur();
  if (S.cat !== 'inbox' || S.tab.kind !== 'inbox' || isTyping || event.metaKey || event.ctrlKey || event.altKey) return;
  const inList = document.activeElement?.closest('#side');
  const key = event.key.toLowerCase();
  const by = { j: 1, k: -1, ...(inList && { arrowdown: 1, arrowup: -1 }) }[key];
  const item = S.sel && ITEMS[S.sel];
  if (by) {
    event.preventDefault();
    DO.step(by);
    draw();
    if (inList) document.querySelector('#side [data-first]')?.focus();
    return;
  }
  if (!item || event.repeat) return;
  if (inList && event.key === 'Enter') { event.preventDefault(); return toCard(true); }
  if (Date.now() - shownAt < 400) return;
  const did = { l: () => later(document.querySelector('[data-key=later-button]')), o: () => DO['open-place'](), r: () => document.querySelector('#work [data-words]')?.focus(), a: () => item.kind === 'approval' && DO.allow(), d: () => item.kind === 'approval' && DO.refuse() }[key] ?? (item.options?.[key - 1] && (() => DO.answer(item.options[key - 1][0])));
  if (!did) return;
  event.preventDefault();
  did();
  if (key !== 'l' && key !== 'r') { draw(); if (inList) document.querySelector('#side [data-first]')?.focus(); }
});

const START = structuredClone(S);
function show(setUp) { Object.assign(S, structuredClone(START), { mode: S.mode }); setUp(S); shownAt = Date.now(); }
const inbox = (s, sel, waiting = NORMAL) => { s.waiting = [...waiting]; s.cat = 'inbox'; choose(sel); };
const SCREENS = [
  ['Inbox: a question', (s) => inbox(s, 'question')],
  ['Inbox: an approval', (s) => inbox(s, 'approval')],
  ['Inbox: every kind', (s) => inbox(s, 'merge', EVERY)],
  ['Inbox: something for later', (s) => { inbox(s, 'result', NORMAL.slice(1)); s.later = [{ id: 'question', until: 'at 14:00' }]; s.laterOpen = true; }],
  ['Inbox: 30 pull requests in an hour', (s) => { inbox(s, 'bundle', FLOOD); s.state = 'flood'; }],
  ['Inbox: what was done', (s) => { inbox(s, null); s.period = 'now'; s.open.add('Approved 3 pull requests'); }],
  ['Inbox: empty', (s) => inbox(s, null, [])],
  ['Inbox: the first time', (s) => { inbox(s, null, []); s.state = 'first'; }],
  ['Inbox: signed out, and an agent at its limit', (s) => inbox(s, 'limit', ['signin', 'limit', 'question'])],
  ['Pull requests', () => go('pulls')],
  ['Pull requests: 30 in an hour', (s) => { s.waiting = [...FLOOD]; s.state = 'flood'; go('pulls'); }],
  ['Pull requests: paused', (s) => { s.paused = true; go('pulls'); }],
  ['Pull requests: the first time', (s) => { s.waiting = []; s.state = 'first'; go('pulls'); }],
  ['Pull requests: nobody signed in', (s) => { s.waiting = ['signin', 'question']; s.state = 'nogh'; go('pulls'); }],
  ['Pull requests: no connection', (s) => { s.state = 'offline'; go('pulls'); }],
  ['Pull requests: GitHub takes no more', (s) => { s.state = 'rate'; go('pulls'); }],
  ['One of your own', () => openPr(41)],
  ['One of somebody else', () => openPr(38)],
  ['Its chat', (s) => { s.tab = { kind: 'chat', of: 'disagree' }; s.cat = 'chats'; }],
  ['Settings: pull requests', () => go('settings')],
  ['Settings: a yes that is needed first', (s) => { go('settings'); s.consent = 'merge'; }],
  ['Rules and trial', () => go('rules')],
  ['Settings: notifications and summaries', () => go('notices')],
  ['Settings: remove a project', () => go('projects')],
  ['Remove a project: what is going on', (s) => { go('projects'); s.dialog = 'remove'; }],
  ['Approval in a chat, with Auto', () => go('chat')],
  ['Plugin that needs a key', () => go('plugin')],
  ['Adding a plugin with a key', (s) => { go('plugin'); s.dialog = 'rights'; }],
  ['Narrow pane: Inbox beside a chat', (s) => { inbox(s, 'disagree'); s.split = true; }],
  ['Inbox: ready to push and answer', (s) => inbox(s, 'prepared', EVERY)],
  ['Inbox: a line of reviews, one by one', (s) => { inbox(s, 'bundle'); s.bundleAt = 0; }],
  ['Questions: one line, while the agent goes on', (s) => asking(s, ['old'])],
  ['Questions: open', (s) => { asking(s, ['old', 'broken']); s.asksOpen = true; }],
  ['Questions: two chats side by side', (s) => { asking(s, ['old', 'broken']); s.beside = true; }],
  ['Questions: a message that you keep in view', (s) => { asking(s, []); s.pinned = true; s.asksOpen = true; }],
  ['Inbox: a question that nobody waits for', (s) => { inbox(s, 'old'); s.asks = ['old', 'broken']; }],
  ['Questions: the turn is over, and one is open', (s) => { asking(s, ['old']); s.isOver = true; s.waiting = ['old', ...NORMAL]; }],
  ['Light or dark', (s) => { s.mode = s.mode === 'dark' ? 'light' : 'dark'; }],
];
// For the pictures: index.html?screen=3&mode=dark
const asked = new URLSearchParams(location.search);
if (asked.get('mode')) S.mode = asked.get('mode');
if (asked.has('screen')) { document.body.classList.add('picture'); show(SCREENS[Number(asked.get('screen'))][1]); }
draw();
