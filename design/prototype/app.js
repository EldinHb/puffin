/* State, actions, the scripted agents, dragging, keys and the prototype scenes. */
let S, gen = 0, uid = 0;
const savedTheme = { seed: SEEDS[0][1], mode: 'light', name: 'standard' };

const on = (id) => !!S.plugins.find(p => p.id === id)?.on;
const add = (c, m) => { m.id = ++uid; if (m.type === 'user') m.snap = clone({ files: S.files, head: S.head, commits: S.commits, tasks: c.tasks, spent: c.spent }); c.msgs.push(m); return m; };
const clock = (c) => { c.min = (c.min || 2) + 1; return '10:' + String(c.min).padStart(2, '0'); };
const isBusy = (c) => !!c.sim && !c.sim.paused && !c.sim.waiting;
const busyTask = (c, t) => !!c.sim && !c.sim.paused && (t.stage === 1 || t.stage === 2) && !/^Waits/.test(t.note);
const openMsg = (m) => (m.type === 'question' && !m.answer) || (['plan', 'result', 'limit'].includes(m.type) && m.state === 'open');
const needs = () => S.order.map(i => S.chats[i]).filter(c => !c.studio).flatMap(c => c.msgs.filter(openMsg).map(m => ({ c, m })));
const shareAnswer = () => S.chats.share?.msgs.find(m => m.type === 'question')?.answer;
function needOfTask(c, t) {
  if (c.msgs.some(m => m.type === 'question' && !m.answer) && t.note === 'Waits for your answer') return 'Has a question for you';
  if (c.msgs.some(m => m.type === 'plan' && m.state === 'open')) return 'Approve the plan first';
  if (c.msgs.some(m => m.type === 'limit' && m.state === 'open') && t.stage === 1) return 'Stopped at its limit';
  if (c.msgs.some(m => m.type === 'result' && m.state === 'open') && t.stage === 3 && t.note === 'Ready to accept') return 'Ready to accept';
  return '';
}
const nextRun = (s) => ({ Day: 'Tomorrow', Weekday: 'Mon 28 Dec', Week: 'Mon 28 Dec' }[s.every]) + ', ' + s.time;

/* ---- State ---- */
function newChat(id, over = {}) {
  const c = { id, title: 'New chat', project: S.project, app: S.defaults.app, limit: S.defaults.limit, spent: '$0', msgs: [], tasks: [], talk: [], draft: '', ...over };
  S.chats[id] = c; if (!S.order.includes(id)) S.order.unshift(id); return c;
}
function reset(first) {
  gen++; closeMenu();
  S = { cat: 'chats', side: !first, first, project: 'garden-planner', projects: ['garden-planner', 'recipe-box'], chats: {}, order: [], shut: {}, q: '', mark: '', files: clone(FILES), head: clone(FILES), talkFilter: {}, boardFilter: {}, terms: {}, webs: {}, site: {}, siteCss: {}, commitDraft: {}, recent: [], usedPalette: S?.usedPalette || false, siteBeds: 0, siteLink: '', accepted: {},
    schedules: SCHEDULES(), plugins: PLUGINS(), defaults: { app: 'Claude Code', limit: '$5' }, theme: S?.theme || savedTheme, draftPlugin: { stage: 0, v: { line: false, mark: false } },
    jobs: { frost: { ...clone(CHANGES.frost), title: 'Frost warning', project: 'garden-planner' }, share: { ...clone(CHANGES.share), title: 'Share a garden', project: 'garden-planner' } },
    commits: { 'garden-planner': [{ id: '9fa1c20', msg: 'Update 2 packages', when: 'Monday', pushed: true }, { id: 'b0817de', msg: 'Smaller icons for beds', when: 'Friday', pushed: true }, { id: '55d02f1', msg: 'Add the sowing calendar', when: 'Thursday', pushed: true }], 'recipe-box': [{ id: '1c44e0b', msg: 'Print on one page', when: 'Last week', pushed: true }] } };
  if (first) { S.projects = []; const c = newChat('first', { draft: EXAMPLE_SMALL }); Panes.set(Panes.pane(['chat:first'])); return c; }
  S.files['garden-planner']['README.md'] = S.files['garden-planner']['README.md'].replace('Plan your beds, see', 'Plan your beds together, see');
  const print = newChat('print', { project: 'recipe-box', title: 'Print recipes on one page', spent: '$0.31' });
  add(print, { type: 'user', text: 'A printed recipe takes three pages. Make it fit on one.' });
  add(print, { type: 'agent', took: '39 s', steps: [work('description', 'Read 2 files'), work('edit', 'Changed src/print.css')], text: 'It fits on one page now, in two columns, without the menu. You accepted it last week.' });
  print.tasks = [{ id: 'print-1', title: 'Print on one page', agent: 'lead', stage: 3, note: 'Accepted', days: 9 }];
  const deps = newChat('deps', { title: 'Check for outdated packages', spent: '$0.55', limit: '$2' });
  add(deps, { type: 'user', text: 'Look for outdated packages. Update the safe ones and run the tests.' });
  add(deps, { type: 'agent', took: '2 min', steps: [work('terminal', 'Looked for updates', '$ npm outdated\nreact    19.0.0 → 19.1.0\nfastify  5.3.0 → 5.3.2'), work('terminal', 'Ran the tests: all passed')], text: 'I updated react and fastify. Both are small updates and the tests pass.' });
  deps.tasks = [{ id: 'deps-1', title: 'Update two packages', agent: 'lead', stage: 3, note: 'Accepted', days: 3 }];
  const seeds = newChat('seeds', { title: 'Import the seed list', spent: '$5.00' });
  add(seeds, { type: 'user', text: 'Import seeds.csv so I can pick a variety for each bed.' });
  add(seeds, { type: 'agent', took: '11 min', steps: [work('description', 'Read seeds.csv', '3,120 rows'), work('edit', 'Wrote an importer'), work('terminal', 'Ran it: 2,400 rows in')], text: 'The importer works. Many rows have two names for the same plant, and I am still matching those.' });
  add(seeds, { type: 'limit', state: 'open', text: '2,400 of 3,120 rows are in. The rest should cost about $2.' });
  seeds.tasks = [{ id: 'seeds-1', title: 'Import 3,120 seeds', agent: 'lead', stage: 1, note: 'Stopped' }];
}

/* ---- The scripted agents ---- */
function play(c, steps) { c.sim = { steps, i: 0 }; tick(c); render(); }
function tick(c) {
  const g = gen, sim = c.sim; if (!sim) return;
  const st = sim.steps[sim.i];
  if (!st) { c.sim = null; render(); return; }
  sim.waiting = !!(st.wait && c.msgs.some(m => m.type === st.wait && !m.answer));
  if (sim.waiting || sim.paused) { render(); return; }
  clearTimeout(sim.timer);
  sim.timer = setTimeout(() => { if (g !== gen || c.sim !== sim || sim.paused) return; st.run(); sim.i++; tick(c); render(); }, st.t);
}
function forward(c, steps, upTo = steps.length) { c.sim = { steps, i: 0 }; for (; c.sim.i < upTo; c.sim.i++) steps[c.sim.i].run(); if (upTo >= steps.length) c.sim = null; }

const NOTE = 'This is a prototype, so I can only play three scripts. In the real app your message goes to the agent as you wrote it.';
function say(c, text, ref) {
  text = text.trim(); if (!text) return;
  const fresh = !c.msgs.length, first = S.first;
  add(c, { type: 'user', text, ref }); c.draft = '';
  if (fresh && first) { S.first = false; S.side = true; S.projects = [c.project]; }
  if (ref) return;
  if (c.studio) return studioSay(c, text, fresh);
  const stopped = c.msgs.find(m => m.type === 'stopped');
  if (c.sim) { add(c, { type: 'agent', text: stopped ? 'I will use that when you carry on.' : 'Noted. I will take that along and pass it on where needed.' }); render(); return; }
  if (/frost/i.test(text) && !S.accepted.frost && !taken('frost', c)) return play(c, smallScript(c));
  if (/share|sharing|neighbou?r/i.test(text) && !S.accepted.share && !taken('share', c)) { c.jobKey = 'share'; if (c.id !== 'share') alias(c, 'share'); return play(c, planScript(c)); }
  if (fresh) c.title = text.length > 34 ? text.slice(0, 32) + '…' : text;
  add(c, { type: 'agent', text: NOTE, pick: [!S.accepted.frost && !taken('frost', c) && EXAMPLE_SMALL, !S.accepted.share && !taken('share', c) && EXAMPLE_BIG].filter(Boolean) });
  render();
}
const taken = (job, c) => Object.values(S.chats).some(x => x !== c && (x.jobKey === job || x.id === job || x.msgs.some(m => m.type === 'result' && m.job === job)));
/* The share script looks itself up by name; give this chat that name everywhere. */
function alias(c, id) {
  const old = c.id; delete S.chats[old]; S.order[S.order.indexOf(old)] = id; c.id = id; S.chats[id] = c;
  const p = Panes.ofTab('chat:' + old); if (p) { p.tabs[p.tabs.indexOf('chat:' + old)] = 'chat:' + id; if (p.active === 'chat:' + old) p.active = 'chat:' + id; }
  const el = tabEls.get('chat:' + old); if (el) { tabEls.delete('chat:' + old); tabEls.set('chat:' + id, el); el.id = 'tp-chat:' + id; }
}
function startTeam(c, m) { m.state = 'approved'; c.jobStarted = true; Object.entries(m.team).forEach(([a, app]) => AGENTS[a].app = app); }

function studioSay(c, text, fresh) {
  const d = S.draftPlugin; let m;
  if (fresh) {
    openTab('preview:bundle', { beside: true, keep: true });
    return play(c, [
      { t: 600, run() { c.title = 'App size panel'; m = add(c, { type: 'agent', busy: 'Making an empty panel', steps: [], text: '' }); d.stage = 0; } },
      { t: 1300, run() { d.stage = 1; m.steps.push(work('edit', 'Made the panel')); m.busy = 'Reading the size of each build'; } },
      { t: 1300, run() { d.stage = 2; m.steps.push(work('description', 'Read the last eight builds', 'dist/stats.json')); m.busy = 'Checking what it needs'; } },
      { t: 1100, run() { d.stage = 3; m.steps.push(work('shield', 'Listed what it needs', 'Read dist/stats.json. No network, no commands.')); m.busy = null; m.took = '52 s'; c.spent = '$0.29'; m.text = 'It shows the size after each commit. It only reads one file. Try it on the right, and tell me what to change or install it.'; add(c, { type: 'try', options: ['Mark builds over 200 kB', 'Use a line instead of bars'] }); } },
    ]);
  }
  const line = /line/i.test(text), bars = /bars/i.test(text) && !/instead of bars/i.test(text), mark = /200|mark|over/i.test(text);
  c.msgs.filter(x => x.type === 'try').forEach(x => x.done = true);
  if (!line && !bars && !mark) { add(c, { type: 'agent', text: 'In this prototype I can change two things about the panel.' }); add(c, { type: 'try', options: ['Mark builds over 200 kB', d.v.line ? 'Go back to bars' : 'Use a line instead of bars'] }); return render(); }
  play(c, [
    { t: 500, run() { m = add(c, { type: 'agent', busy: 'Changing the panel', steps: [], text: '' }); } },
    { t: 1100, run() { if (mark) d.v.mark = true; else d.v.line = !bars; m.busy = null; m.took = '12 s'; m.steps.push(work('edit', 'Changed the panel')); m.text = mark ? 'Builds over 200 kB now have a mark. What it may do stays the same.' : bars ? 'Back to bars.' : 'It is a line now. What it may do stays the same.'; add(c, { type: 'try', options: [!d.v.mark && 'Mark builds over 200 kB', d.v.line ? 'Go back to bars' : 'Use a line instead of bars'].filter(Boolean) }); } },
  ]);
}

/* ---- Tabs ---- */
const work_ = () => $('#work'), size = () => { const w = work_(); return [w.clientWidth, w.clientHeight]; };
function prepare(tid) {
  const [k, a] = splitOnce(tid, ':');
  if (k === 'term' && !S.terms[a]) S.terms[a] = { lines: [], project: S.project };
  if (k === 'web' && !S.webs[a]) { const job = S.jobs[a] ? a : null, path = a === 'share' ? '/sharing' : '/beds'; S.webs[a] = { path, hist: [path], pos: 0, point: false, sel: null, job, n: 0 }; }
}
function openTab(tid, { beside, keep } = {}) {
  recent(tid);
  prepare(tid);
  const have = Panes.ofTab(tid), before = Panes.focusId;
  if (have) { have.active = tid; Panes.focus(have.id); if (Panes.zoomId && Panes.zoomId !== have.id) Panes.zoom(); }
  else if (beside) {
    const [W, H] = size(), from = Panes.focusId;
    const right = Panes.neighbour(from, 'right', W, H);
    if (Panes.zoomId) Panes.zoom();
    if (right) Panes.moveTo(right, tid);
    else if (Panes.fits(Panes.rects(W, H).panes[from], 'right')) Panes.splitAt(from, 'right', tid);
    else { const other = Panes.all().find(p => p.id !== from); Panes.moveTo((other || Panes.focused()).id, tid); }
  } else Panes.moveTo(Panes.focusId, tid);
  if (keep) Panes.focus(before);
  const [k, a] = splitOnce(tid, ':');
  if (k === 'chat' && !S.chats[a].studio) S.project = S.chats[a].project;
  /* An untouched “New chat” tab makes way for what you open. */
  const p = Panes.ofTab(tid), blank = p.tabs.find(t => t !== tid && t.startsWith('chat:') && !S.chats[argOf(t)].msgs.length && !S.chats[argOf(t)].draft);
  if (blank) closeTab(blank, true);
}
function closeTab(tid, quiet) {
  Panes.close(tid);
  const [k, a] = splitOnce(tid, ':');
  if (k === 'chat' && !S.chats[a].msgs.length) { delete S.chats[a]; S.order = S.order.filter(x => x !== a); }
  if (!Panes.root) { const c = newChat('n' + (++uid)); Panes.set(Panes.pane(['chat:' + c.id])); }
  if (!quiet) render();
}
const closeKinds = (pred) => Panes.all().flatMap(p => [...p.tabs]).filter(pred).forEach(t => closeTab(t, true));

/* ---- Drawing ---- */
const paneEls = new Map(), tabEls = new Map();
let queued = null;
/* A chat that was at its end stays at its end when its pane changes size. */
const atEnd = (s) => s.scrollHeight - s.scrollTop - s.clientHeight < 4;
const grown = new ResizeObserver(es => es.forEach(e => $$('.scroll', e.target).forEach(s => {
  if (!s.clientHeight) return;
  s.scrollTop = s.dataset.stick && s.atEnd !== false ? 1e6 : s.want || 0; s.put = s.scrollTop;
})));
/* `want` is where the user scrolled to. A pane that gets wider can cut that short; it must not be forgotten. */
document.addEventListener('scroll', e => { const s = e.target; if (!s.classList?.contains('scroll') || s.scrollTop === s.put) return; s.put = null; s.want = s.scrollTop; s.atEnd = atEnd(s); }, true);
function render() {
  if (!Panes.root) return;
  closeKinds(t => { const pl = kindOf(t).plugin; return (pl && !on(pl)) || (t.startsWith('diff:mine:') && !on('git')) || (t.startsWith('file:') && !on('files') && !on('search')); });
  drawSide();
  drawPanes();
  $('.palette[open]')?.refresh();
}
/* Rail and sidebar only. Choosing a category goes through here, so it cannot touch the working area. */
const sideAt = {};
function drawSide() {
  document.body.classList.toggle('noside', !S.side);
  morph($('#rail'), railView());
  const side = $('#side'); side.inert = !S.side; side.setAttribute('aria-label', CATS.find(c => c.id === S.cat).name);
  const other = side.dataset.cat !== S.cat;
  if (other) { sideAt[side.dataset.cat] = $('.scroll', side)?.scrollTop; side.innerHTML = ''; side.dataset.cat = S.cat; }
  morph(side, sideView());
  if (other && sideAt[S.cat]) $('.scroll', side).scrollTop = sideAt[S.cat];
}
let lastShape = null, springTimer;
function drawPanes() {
  const work = work_(), z = Panes.zoomId, many = Panes.all().length > 1;
  const shape = JSON.stringify([Panes.root, z], (k, v) => k === 'tabs' || k === 'active' ? undefined : v), loaded = lastShape !== null;
  if (loaded && shape !== lastShape && !drag?.bar) { work.classList.add('spring'); clearTimeout(springTimer); springTimer = setTimeout(() => work.classList.remove('spring'), 700); }
  lastShape = shape;
  for (const p of Panes.all()) {
    let el = paneEls.get(p.id);
    if (!el) { el = document.createElement('section'); el.className = 'pane'; el.dataset.pane = p.id; el.innerHTML = '<header class="strip"></header><div class="body"></div>'; paneEls.set(p.id, el); work.append(el); if (loaded) enter(el, 'grow'); }
    const foc = p.id === Panes.focusId;
    el.classList.toggle('focus', foc); el.classList.toggle('zoomed', z === p.id);
    el.inert = !!z && z !== p.id; el.classList.toggle('away', !!z && z !== p.id);
    el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Pane: ' + titleOf(p.active));
    morph($('.strip', el), `<div role="tablist" aria-label="Tabs">${p.tabs.map(t => `<div role="tab" class="tab" data-key="${esc(t)}" data-tab="${esc(t)}" tabindex="${t === p.active ? 0 : -1}" aria-selected="${t === p.active}" aria-controls="tp-${esc(t)}">${ic(kindOf(t).icon, t === p.active)}<span>${esc(titleOf(t))}</span><span class="x" data-act="close" data-arg="${esc(t)}" aria-hidden="true">${ic('close')}</span></div>`).join('')}</div>${btn('plus', p.id, ic('add'), 'icon', 'aria-label="Open in this pane" data-tip="Terminal, browser and panels" aria-haspopup="menu"')}<span class="grow"></span>${many ? btn('zoom', p.id, ic(z ? 'close_fullscreen' : 'open_in_full'), 'icon zoom', `aria-label="${z ? 'Show all panes' : 'Zoom this pane'}" data-tip="${z ? `Show all ${Panes.all().length} panes` : 'Zoom this pane'}" aria-pressed="${!!z}"`) : ''}`);
    const body = $('.body', el);
    for (const t of p.tabs) {
      let c = tabEls.get(t);
      if (!c) { c = document.createElement('div'); c.className = 'content k-' + splitOnce(t, ':')[0]; c.id = 'tp-' + t; c.setAttribute('role', 'tabpanel'); tabEls.set(t, c); grown.observe(c); }
      const old = $('.scroll', c)?.scrollTop, moved = c.parentElement !== body;
      if (moved) body.append(c);
      c.setAttribute('aria-label', titleOf(t));
      const was = c.hidden; c.hidden = t !== p.active;
      if (!c.hidden) {
        const sc = $('.scroll', c), stuck = !sc || (!was && sc.atEnd !== false);
        const at = t.startsWith('board:') && !moved && !was ? new Map($$('.tcard', c).map(x => [x.dataset.key, x.getBoundingClientRect()])) : null;
        morph(c, kindOf(t).view(argOf(t)));
        if (at && !still()) $$('.tcard', c).forEach(x => { const a = at.get(x.dataset.key), b = x.getBoundingClientRect(); if (a && Math.hypot(a.x - b.x, a.y - b.y) > 2) x.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px)` }, {}], { duration: parseFloat(token('--move')) * 1000, easing: token('--glide') }); });
        const sn = $('.scroll[data-stick]', c);
        if (sn && (stuck || !c.dataset.seen)) sn.scrollTop = 1e6; else if (moved && old) $('.scroll', c).scrollTop = old;
        c.dataset.seen = '1';
      }
    }
    [...body.children].forEach(c => { if (!p.tabs.some(t => tabEls.get(t) === c)) c.remove(); });
  }
  for (const [k, el] of paneEls) if (!Panes.byId(k)) { el.remove(); paneEls.delete(k); }
  const open = new Set(Panes.all().flatMap(p => p.tabs));
  for (const [k, el] of tabEls) if (!open.has(k)) { el.remove(); tabEls.delete(k); }
  placePanes();
  if (queued) { const q = queued; queued = null; requestAnimationFrame(q); }
}
/* Sizes and places only. The window and the sidebar go through here: nothing inside a pane is redrawn. */
function placePanes() {
  const work = work_(), [W, H] = size(), { panes, bars } = Panes.rects(W, H), z = Panes.zoomId;
  for (const [k, r0] of Object.entries(panes)) { const r = z === k ? { x: 0, y: 0, w: W, h: H } : r0; Object.assign(paneEls.get(k).style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }); }
  $$('.split', work).slice(bars.length).forEach(e => e.remove());
  bars.forEach((b, i) => {
    let el = $$('.split', work)[i];
    if (!el) { el = document.createElement('div'); el.className = 'split'; el.tabIndex = 0; el.setAttribute('role', 'separator'); work.append(el); }
    el.bar = b; el.hidden = !!z; el.dataset.dir = b.node.dir;
    el.setAttribute('aria-orientation', b.node.dir === 'row' ? 'vertical' : 'horizontal');
    el.setAttribute('aria-label', 'Divider. Arrow keys resize.');
    el.setAttribute('aria-valuenow', Math.round(b.node.sizes[b.i] / (b.node.sizes[b.i] + b.node.sizes[b.i + 1]) * 100));
    Object.assign(el.style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });
  });
  $$('.pin').forEach(placePin);
  $$('.tab[aria-selected=true]').forEach(t => { const l = t.parentNode; if (l.scrollWidth > l.clientWidth) l.scrollLeft = t.offsetLeft - l.offsetLeft - 30; });
}
function placePin(pin) {
  const body = pin.closest('.webbody'), t = $('.pt.sel', body); if (!t) return;
  const a = t.getBoundingClientRect(), b = body.getBoundingClientRect();
  const h = pin.offsetHeight, w = pin.offsetWidth;
  const below = a.bottom - b.top + 10;
  pin.style.left = Math.max(10, Math.min(a.left - b.left, b.width - w - 10)) + 'px';
  pin.style.top = (below + h < b.height - 6 ? below : Math.max(10, a.top - b.top - h - 10)) + 'px';
}
const focusTab = (pid = Panes.focusId) => $(`[data-pane="${pid}"] .tab[aria-selected=true]`)?.focus();
const focusIn = (tid) => { const c = tabEls.get(tid); const f = c && $('.composer textarea', c); (f || $(`[data-tab="${CSS.escape(tid)}"]`))?.focus({ preventScroll: true }); };
const tell = (t) => { $('#live').textContent = ''; requestAnimationFrame(() => $('#live').textContent = t); };
const tab_open = (arg, o) => { const [tid, at] = splitOnce(arg, '|'); openTab(tid, o); if (at) queued = () => { const s = $(`[data-file="${CSS.escape(at)}"]`, tabEls.get(tid)); s?.scrollIntoView({ block: 'start' }); flash(s); }; render(); };
const flash = (el) => el?.animate([{ boxShadow: '0 0 0 3px var(--primary)' }, { boxShadow: '0 0 0 3px var(--primary)', offset: .4 }, { boxShadow: '0 0 0 3px transparent' }], 1400);
const recent = (id) => { const k = id.startsWith('board:') ? 'cat:board' : id; if (/^(chat|file|settings|cat|cmd|task):/.test(k)) S.recent = [k, ...S.recent.filter(x => x !== k)].slice(0, 12); };

/* ---- Actions ---- */
const msgOf = (arg) => { const [cid, mid, ...rest] = arg.split('|'); const c = S.chats[cid]; return [c, c.msgs.find(m => m.id == mid), ...rest]; };
const limitMenu = (el, cur, set) => menu(el, [{ head: 'Stop and ask me at' }, ...LIMITS.map(l => ({ text: l, on: l === cur, run() { set(l); render(); } }))], 'Limit');
const ACT = {
  cat(id) { if (S.cat === id && S.side) S.side = false; else { S.cat = id; S.side = true; recent('cat:' + id); } drawSide(); if (id === 'search' && S.side) $('#side input')?.focus(); },
  open(a) { tab_open(a); },
  beside(a, el) { const p = el.closest('.pane'); if (p) Panes.focus(p.dataset.pane); tab_open(a, { beside: true }); },
  close(t) { closeTab(t); },
  need(a) { const [cid, mid] = a.split('|'); openTab('chat:' + cid); queued = () => { const m = $(`[data-msg="${mid}"]`, tabEls.get('chat:' + cid)); m?.scrollIntoView({ block: 'nearest' }); flash(m); $('button.filled', m || document)?.focus({ preventScroll: true }); }; render(); },
  newChat() { const have = Object.values(S.chats).find(c => !c.msgs.length && !c.studio); const c = have || newChat('n' + (++uid)); openTab('chat:' + c.id); render(); focusIn('chat:' + c.id); },
  twist(k) { S.shut[k] = !S.shut[k]; render(); },
  project(_, el) { menu(el, S.projects.map(p => ({ text: p, on: p === S.project, run() { S.project = p; render(); } })), 'Project'); },
  fold(id) { for (const c of Object.values(S.chats)) { const m = c.msgs.find(m => m.id == id); if (m) m.open = !m.open; } render(); },
  say(a) { const [c, t] = splitOnce(a, '|'); say(S.chats[c], t); render(); },
  pickProject(id, el) { menu(el, [{ head: 'Folder on this computer' }, ...Object.keys(FILES).map(p => ({ text: p, on: S.chats[id].project === p, run() { S.chats[id].project = S.project = p; render(); } }))], 'Project'); },
  pickApp(id, el) { menu(el, APPS.map(p => ({ text: p, on: S.chats[id].app === p, run() { S.chats[id].app = p; render(); } })), 'Agent'); },
  limit(id, el) { limitMenu(el, S.chats[id].limit, l => S.chats[id].limit = l); },
  stop(id) { const c = S.chats[id]; if (!c.sim) return; c.sim.paused = true; clearTimeout(c.sim.timer); add(c, { type: 'stopped' }); render(); focusIn('chat:' + id); },
  resume(id) { const c = S.chats[id]; c.msgs = c.msgs.filter(m => m.type !== 'stopped'); if (c.sim) { c.sim.paused = false; tick(c); } render(); },
  rewind(a) {
    const [c, m] = msgOf(a), i = c.msgs.indexOf(m), keep = clone({ msgs: c.msgs, files: S.files, head: S.head, commits: S.commits, accepted: S.accepted, tasks: c.tasks, title: c.title, spent: c.spent, talk: c.talk, jobs: S.jobs, draftPlugin: S.draftPlugin });
    if (c.sim) { clearTimeout(c.sim.timer); c.sim = null; }
    c.msgs.slice(i).forEach(x => { if (x.type === 'result') { delete S.accepted[x.job]; if (S.jobs[x.job]) delete S.jobs[x.job].before; } });
    Object.assign(S, clone({ files: m.snap.files, head: m.snap.head, commits: m.snap.commits })); c.tasks = clone(m.snap.tasks); c.spent = m.snap.spent; c.talk = []; c.jobStarted = false;
    c.msgs = c.msgs.slice(0, i); c.draft = m.text; if (!c.msgs.length) c.title = 'New chat';
    if (c.studio && !i) S.draftPlugin.stage = 0;
    render(); focusIn('chat:' + c.id);
    snack('Chat and code are back to before that message.', () => { const { msgs, tasks, title, spent, talk, ...rest } = keep; Object.assign(c, { msgs, tasks, title, spent, talk, draft: '' }); Object.assign(S, rest); render(); });
  },
  swap(a, el) { const [, m, who] = msgOf(a); menu(el, APPS.map(p => ({ text: p, on: m.team[who] === p, run() { m.team[who] = p; render(); } })), AGENTS[who].name); },
  approvePlan(a) { const [c, m] = msgOf(a); startTeam(c, m); play(c, teamScript(c)); },
  talk(id) { tab_open('talk:' + id, { beside: true }); },
  talkFilter(a) { const [c, w] = a.split('|'); S.talkFilter[c] = w; render(); },
  answer(a) { const [c, m, t] = msgOf(a); m.answer = t; if (c.sim) tick(c); render(); focusIn('chat:' + c.id); },
  limitMore(a) { const [c, m] = msgOf(a); m.state = 'more'; c.limit = '$10'; let r; const t = c.tasks[0]; t.note = 'Matching plant names'; play(c, [{ t: 500, run() { r = add(c, { type: 'agent', busy: 'Matching the last 720 rows', steps: [], text: '' }); } }, { t: 2200, run() { r.busy = null; r.took = '4 min'; r.steps.push(work('terminal', 'Ran the importer: 720 rows in')); r.text = 'All 3,120 seeds are in. 14 rows had no name, and I listed them in seeds-skipped.csv.'; t.stage = 3; t.note = 'Done'; c.spent = '$6.70'; } }]); },
  limitStop(a) { const [c, m] = msgOf(a); m.state = 'stopped'; c.tasks[0].note = 'Stopped by you'; render(); },
  accept(a) {
    const [c, m] = msgOf(a), j = S.jobs[m.job], p = j.project; j.before = clone(S.head[p]);
    for (const [f, t] of Object.entries(j.files)) S.files[p][f] = S.head[p][f] = t;
    m.state = 'accepted'; m.commit = (0x3f2a91c + uid * 7919).toString(16).slice(0, 7); S.accepted[m.job] = true;
    S.commits[p].unshift({ id: m.commit, msg: { frost: 'Use the day of the garden for frost warnings', share: 'Share a garden with a link' }[m.job] || c.title, when: 'Now', pushed: false });
    c.tasks.forEach(t => { if (t.stage === 3) t.note = 'Accepted'; }); render(); focusIn('chat:' + c.id); tell('Accepted into main');
  },
  drop(a) { const [c, m] = msgOf(a), tasks = clone(c.tasks); m.state = 'dropped'; c.tasks = []; closeKinds(t => t === 'diff:' + m.job); render(); snack('Changes thrown away.', () => { m.state = 'open'; c.tasks = tasks; render(); }); },
  plus(pid, el) {
    const go = (f) => { Panes.focus(pid); f(); };
    menu(el, [{ text: 'Terminal', icon: 'terminal', run: () => go(openTerminal) }, on('browser') && { text: 'Browser', icon: 'language', run: () => go(openBrowser) }, ...S.plugins.filter(p => p.made && p.on).map(p => ({ text: p.name, icon: p.icon, run: () => go(() => tab_open('panel:bundle')) }))].filter(Boolean), 'Open in this pane');
  },
  zoom(pid) { Panes.zoom(pid); render(); },
  hit(a) { const i = a.lastIndexOf(':'); S.mark = a; openTab('file:' + a.slice(0, i)); queued = () => $(`[data-line="${a.slice(i + 1)}"]`, tabEls.get('file:' + a.slice(0, i)))?.scrollIntoView({ block: 'center' }); render(); },
  push(p) { const l = S.commits[p].filter(c => !c.pushed); approve({ title: `Push ${plural(l.length, 'commit')} to origin/main?`, lead: 'Everyone with access to the shared copy will see them.', rows: [['Commits', l.map(c => c.msg)]], yes: 'Push', run() { l.forEach(c => c.pushed = true); render(); snack('Pushed to origin/main.'); } }); },
  boardPick(a) { const [p, c] = a.split('|'); S.boardFilter[p] = c; tab_open('board:' + p); },
  schedNew() { const id = 's' + (++uid); S.schedules.push({ id, on: false, title: '', text: '', every: 'Day', time: '09:00', project: S.project, limit: '$2', runs: [] }); tab_open('sched:' + id); $('input', tabEls.get('sched:' + id)).focus(); },
  schedOn(id) { const s = S.schedules.find(x => x.id === id); if (!s.on && !s.text.trim()) { snack('First say what to do.'); $('textarea', tabEls.get('sched:' + id))?.focus(); return; } s.on = !s.on; render(); },
  schedEvery(a) { const [id, v] = a.split('|'); S.schedules.find(x => x.id === id).every = v; render(); },
  schedLimit(id, el) { const s = S.schedules.find(x => x.id === id); limitMenu(el, s.limit, l => s.limit = l); },
  schedDelete(id) { const keep = S.schedules; closeTab('sched:' + id, true); S.schedules = keep.filter(s => s.id !== id); render(); snack('Schedule deleted.', () => { S.schedules = keep; tab_open('sched:' + id); }); },
  plug(id) { const p = S.plugins.find(x => x.id === id); p.on = !p.on; if (id === 'ledger' && !p.on && S.theme.name === 'ledger') setTheme({ name: 'standard' }); render(); },
  unplug(id) { const keep = S.plugins, p = keep.find(x => x.id === id); if (id === 'ledger' && S.theme.name === 'ledger') setTheme({ name: 'standard' }); closeTab('plugin:' + id, true); S.plugins = keep.filter(x => x !== p); render(); snack(`${p.name} removed.`, () => { S.plugins = keep; render(); }); },
  rollback(a) { const [id, v] = a.split('|'), p = S.plugins.find(x => x.id === id); p.current = v; render(); snack(`${p.name} now uses version ${v}.`); },
  studio() { if (!S.chats.studio) newChat('studio', { title: 'New plugin', studio: true, draft: 'A panel that shows how big our app is after each commit.' }); openTab('chat:studio'); if (S.chats.studio.msgs.length) openTab('preview:bundle', { beside: true, keep: true }); render(); focusIn('chat:studio'); },
  install() {
    const have = S.plugins.find(p => p.id === 'bundle'), v = have ? (Number(have.versions[0]) + 1).toString() : '1';
    approve({
      title: have ? `Update App size to version ${v}?` : 'Install App size?', lead: `${LEVELS.panel[0]}. ${LEVELS.panel[1]}`,
      rows: [['It may', ['Show a panel', 'Add “Open App size” to the command palette', 'Read dist/stats.json in the open project']], ['It may not', ['Use the network', 'Run commands', 'Read your chats or other files'], 'no']],
      note: have ? 'It asks for the same as the version you have. You can go back to that version.' : 'Made in Plugin Studio on this computer. You can turn it off or remove it at any time.', yes: have ? 'Update' : 'Install',
      run() {
        if (have) { have.versions.unshift(v); have.config[v] = clone(S.draftPlugin.v); have.current = v; }
        else S.plugins.push({ id: 'bundle', name: 'App size', icon: 'bar_chart', made: true, on: true, level: 'panel', about: 'Shows how big the app is after each commit. Open it with + in any pane.', commands: [{ id: 'bundle', name: 'Open App size', icon: 'bar_chart', open: 'panel:bundle' }], can: ['Show a panel', 'Add “Open App size” to the command palette', 'Read dist/stats.json in the open project'], versions: ['1'], current: '1', config: { 1: clone(S.draftPlugin.v) } });
        add(S.chats.studio, { type: 'agent', text: have ? `Version ${v} is in use.` : 'Installed. Open it with + in any pane.' }); render(); $('[data-pane] .k-preview .tonal')?.focus();
      },
    });
  },
  webGo(a) { const [id, path] = a.split('|'), w = S.webs[id]; if (w.point) return; go(w, path); render(); },
  webBack(id) { const w = S.webs[id]; w.typed = null; w.path = w.hist[--w.pos]; w.sel = null; render(); },
  webNext(id) { const w = S.webs[id]; w.typed = null; w.path = w.hist[++w.pos]; w.sel = null; render(); },
  webReload(id) { const w = S.webs[id]; w.n++; w.sel = null; S.siteBeds = 0; S.siteLink = ''; render(); },
  webBed(id) { if (!S.webs[id].point) { S.siteBeds++; render(); } },
  webLink(id) { if (!S.webs[id].point) { S.siteLink = 'k7Qm2x'; render(); } },
  point(id) { const w = S.webs[id]; w.point = !w.point; w.sel = null; render(); if (w.point) $('.pt', tabEls.get('web:' + id))?.focus({ preventScroll: true }); },
  pinSay(a) { const [id, t] = splitOnce(a, '|'); pointSay(id, t); },
  mode(m) { setTheme({ mode: m }); }, seed(s) { setTheme({ seed: s }); }, theme(n) { setTheme({ name: n }); },
  defApp(a) { S.defaults.app = a; render(); }, defLimit(_, el) { limitMenu(el, S.defaults.limit, l => S.defaults.limit = l); },
};
const go = (w, path) => { if (w.path === path) return; w.hist = [...w.hist.slice(0, w.pos + 1), path]; w.pos++; w.path = path; w.typed = null; w.sel = null; };
function setTheme(o) { Object.assign(S.theme, o); applyTheme(S.theme); render(); }

/* ---- Point at something ---- */
function pointChat(id) {
  const w = S.webs[id], ok = c => c && !c.studio && c.msgs.length && c.project === 'garden-planner';
  if (w.job && Object.values(S.chats).some(c => c.msgs.some(m => m.job === w.job))) return Object.values(S.chats).find(c => c.msgs.some(m => m.job === w.job)).id;
  const visible = Panes.all().map(p => p.active).filter(t => t.startsWith('chat:')).map(argOf).find(i => ok(S.chats[i]));
  return visible || null;
}
function pointSay(id, text) {
  text = text.trim(); if (!text) return;
  const w = S.webs[id], k = w.sel, [name, sel] = PT[k], cid = pointChat(id);
  const c = cid ? S.chats[cid] : newChat('n' + (++uid), { project: 'garden-planner', title: 'Change the ' + name.toLowerCase() });
  say(c, text, `${name}, ${w.path}`);
  w.sel = null; w.point = false;
  const colours = { blue: ['#1d4f91', '#fff'], red: ['#a3262a', '#fff'], orange: ['#ffb066', '#2b1700'], green: ['#2f6b35', '#fff'], yellow: ['#ffe08a', '#2b2200'], purple: ['#5e3b94', '#fff'], black: ['#1c1c1c', '#fff'], white: ['#ffffff', '#1c1c1c'] };
  const o = {}, css = [], col = Object.keys(colours).find(x => new RegExp(x, 'i').test(text));
  if (/big|large/i.test(text)) { o.scale = Math.min(1.8, (S.site[k]?.scale || 1) * 1.25); css.push(`font-size: ${o.scale.toFixed(2)}em;`); }
  if (/small/i.test(text)) { o.scale = Math.max(.6, (S.site[k]?.scale || 1) * .8); css.push(`font-size: ${o.scale.toFixed(2)}em;`); }
  if (/round/i.test(text)) { o.round = 22; css.push('border-radius: 22px;'); }
  if (col) { [o.bg, o.fg] = colours[col]; css.push(`background: ${o.bg};`, `color: ${o.fg};`); }
  if (/hide|remove|delete/i.test(text)) { o.hide = true; css.push('display: none;'); }
  openTab('chat:' + c.id, { beside: true, keep: true });
  const paused = c.sim; let m;
  const steps = !css.length ? [{ t: 700, run() { add(c, { type: 'agent', text: `I got your message and know it is about the ${name.toLowerCase()}. In this prototype I can only change size, corners and colour, or hide it.` }); } }] : [
    { t: 500, run() { m = add(c, { type: 'agent', busy: `Changing the ${name.toLowerCase()}`, steps: [], text: '' }); } },
    { t: 1400, run() {
      S.site[k] = { ...S.site[k], ...o };
      let r = c.msgs.find(x => x.type === 'result' && x.state === 'open'), key = r?.job || (c.jobStarted && !S.accepted.share ? 'share' : null);
      if (!key) { key = 'look' + (++uid); S.jobs[key] = { branch: 'look/' + sel.split('.').pop(), title: name, project: 'garden-planner', files: {} }; }
      const path = 'src/look.css', base = S.jobs[key].files[path] ?? S.head['garden-planner'][path] ?? '';
      S.jobs[key].files[path] = base + `${sel} {\n${css.map(x => '  ' + x).join('\n')}\n}\n`;
      m.busy = null; m.took = '9 s'; m.steps.push(work('ads_click', 'Looked at what you pointed at', `${sel} on ${w.path}`), work('edit', 'Changed src/look.css', css.join('\n')));
      m.text = r ? `Done: the ${name.toLowerCase()} is changed. It is part of the result above, so you accept it together with the rest.` : `Done. Have a look at the ${name.toLowerCase()} in the browser.`;
      if (r) { if (r.reviewer) r.reviewer = 'before'; c.msgs.splice(c.msgs.indexOf(r), 1); c.msgs.push(r); m.text = m.text.replace('above', 'below'); }
      else if (key !== 'share') { add(c, { type: 'result', job: key, state: 'open' }); c.tasks.push({ id: key, title: 'Change the ' + name.toLowerCase(), agent: 'lead', stage: 3, note: 'Ready to accept' }); }
    } },
  ];
  if (paused) { const g = gen; let at = 0; steps.forEach(s => { at += s.t; setTimeout(() => { if (g === gen) { s.run(); render(); } }, at); }); } else play(c, steps);
  render();
}

/* ---- Terminal ---- */
function runCommand(id, text) {
  const t = S.terms[id], p = t.project, cmd = text.trim(), out = (x, k = 'o') => x.split('\n').forEach(l => t.lines.push([k, l]));
  t.lines.push(['cmd', cmd]);
  const mine = changedMine(p), ahead = S.commits[p].filter(c => !c.pushed).length;
  if (!cmd) ;
  else if (cmd === 'clear') t.lines = [];
  else if (cmd === 'ls') out([...new Set(Object.keys(S.files[p]).map(f => f.split('/')[0]))].join('   '));
  else if (cmd === 'git status') out(`On branch main\n${ahead ? `Your branch is ahead of 'origin/main' by ${plural(ahead, 'commit')}.\n` : ''}${mine.length ? mine.map(f => '  modified:   ' + f).join('\n') : 'nothing to commit, working tree clean'}`);
  else if (cmd === 'git log') out(S.commits[p].map(c => c.id + ' ' + c.msg).join('\n'));
  else if (/^(npm (run )?test|npm t)$/.test(cmd)) out(p === 'recipe-box' ? 'No tests in this project.' : `✓ src/frost/warning.test.ts\n✓ ${S.accepted.share ? 11 : 10} other files\n${42 + (S.accepted.frost ? 1 : 0) + (S.accepted.share ? 5 : 0)} passed in 1.8 s`, 'ok');
  else if (cmd === 'npm run dev') out('Local: http://localhost:5173/', 'ok');
  else if (cmd.startsWith('cat ')) out(S.files[p][cmd.slice(4)] ?? `cat: ${cmd.slice(4)}: No such file`);
  else if (cmd === 'help') out('This prototype knows: ls, cat <file>, git status, git log, npm test, npm run dev, clear');
  else out(`zsh: command not found: ${cmd.split(' ')[0]}`, 'bad');
  render();
}

/* ---- Events ---- */
document.addEventListener('click', e => {
  const w = e.target.closest('.pointing');
  if (w && !e.target.closest('.pin')) { e.preventDefault(); const t = e.target.closest('.pt'); if (t) pick(w.dataset.web, t.dataset.pt); return; }
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  if (el.tagName === 'A') e.preventDefault();
  ACT[el.dataset.act](el.dataset.arg, el);
});
function pick(id, k) { S.webs[id].sel = k; render(); $('.pin input', tabEls.get('web:' + id))?.focus(); }
document.addEventListener('submit', e => {
  e.preventDefault(); const f = e.target, d = f.dataset;
  if (d.chat) { const c = S.chats[d.chat]; if (c.draft.trim()) { const key = c.id; say(c, c.draft); render(); focusIn('chat:' + (S.chats[key] ? key : c.id)); } }
  if (d.term) { const i = $('input', f), v = i.value; i.value = ''; runCommand(d.term, v); }
  if (d.web && f.tagName === 'FORM' && !d.pin) { const w = S.webs[d.web], v = $('input', f).value.trim(), path = '/' + v.replace(/^(https?:\/\/)?(localhost:\d+)?\/?/, ''); go(w, path === '/' ? '/beds' : path); render(); }
  if (d.pin) pointSay(d.pin, $('input', f).value);
  if (d.commit) { const i = $('input', f), p = d.commit, v = i.value.trim(); if (!v) { snack('First say what you changed.'); i.focus(); return; } changedMine(p).forEach(x => S.head[p][x] = S.files[p][x]); S.commits[p].unshift({ id: (0x7c1d3e5 + uid++ * 104729).toString(16).slice(0, 7), msg: v, when: 'Now', pushed: false }); S.commitDraft[p] = ''; render(); }
});
document.addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if (d.v != null) d.v = t.value;
  if (d.draft) { S.chats[d.draft].draft = t.value; }
  if (d.edit) { const [p, f] = splitOnce(d.edit, ':'); S.files[p][f] = t.value; render(); }
  if (d.addr) S.webs[d.addr].typed = t.value;
  if (d.draftcommit) S.commitDraft[d.draftcommit] = t.value;
  if (d.search) { S.q = t.value; render(); }
  if (d.sched) { const [id, k] = d.sched.split('|'); S.schedules.find(s => s.id === id)[k] = t.value; render(); }
  if (d.hue) { const h = MCU.Hct.from(Number(t.value), 48, 50); setTheme({ seed: MCU.hexFromArgb(h.toInt()) }); }
});
document.addEventListener('change', async e => {
  if (!e.target.dataset.image) return; const f = e.target.files[0]; if (!f) return;
  const img = new Image(); img.src = URL.createObjectURL(f);
  try { await img.decode(); const src = await MCU.sourceColorFromImage(img); setTheme({ seed: MCU.hexFromArgb(src) }); } catch { snack('That file is not an image this app can read.'); }
  URL.revokeObjectURL(img.src); e.target.value = '';
});
document.addEventListener('focusin', e => {
  const p = e.target.closest?.('.pane'); if (!p || p.dataset.pane === Panes.focusId || !Panes.byId(p.dataset.pane)) return;
  Panes.focus(p.dataset.pane); markFocus();
});
document.addEventListener('pointerdown', e => {
  const p = e.target.closest('.pane'); if (p && p.dataset.pane !== Panes.focusId) { Panes.focus(p.dataset.pane); markFocus(); }
  if (paneKeys) setKeys(false);
});
function markFocus() { const a = argOf(Panes.focused().active); if (Panes.focused().active.startsWith('chat:') && S.chats[a] && !S.chats[a].studio && S.projects.includes(S.chats[a].project)) S.project = S.chats[a].project; $$('.pane').forEach(p => p.classList.toggle('focus', p.dataset.pane === Panes.focusId)); if (S.side) morph($('#side'), sideView()); }

/* ---- Dragging tabs and dividers ---- */
let drag = null;
document.addEventListener('pointerdown', e => {
  const tab = e.target.closest('.tab'), bar = e.target.closest('.split');
  if (e.button || e.target.closest('.x')) return;
  if (tab) drag = { tid: tab.dataset.tab, x: e.clientX, y: e.clientY, from: tab.closest('.pane').dataset.pane };
  if (bar) { e.preventDefault(); bar.focus(); drag = { bar: bar.bar, el: bar, at: bar.bar.node.dir === 'row' ? e.clientX : e.clientY }; work_().classList.add('sizing-' + bar.bar.node.dir); }
});
document.addEventListener('pointermove', e => {
  if (!drag) return;
  if (drag.bar) { const p = drag.bar.node.dir === 'row' ? e.clientX : e.clientY; Panes.resizeBar(drag.bar.node, drag.bar.i, drag.bar.total, p - drag.at); drag.at = p; placePanes(); return; }
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.on = true; document.body.classList.add('dragging');
    const p = Panes.byId(drag.from); p.active = drag.tid; Panes.focus(p.id); render();
    drag.ghost = document.createElement('div'); drag.ghost.className = 'dragtab'; drag.ghost.innerHTML = ic(kindOf(drag.tid).icon, true) + `<span>${esc(titleOf(drag.tid))}</span>`; document.body.append(drag.ghost);
    drag.zone = document.createElement('div'); drag.zone.className = 'zone'; work_().append(drag.zone);
  }
  drag.ghost.style.transform = `translate(${e.clientX + 10}px, ${e.clientY + 10}px)`;
  drag.to = target(e.clientX, e.clientY); showZone(drag.to);
});
/* Where would a drop end up? The outer rim splits the whole area, a pane edge splits that pane, the middle joins it. */
function target(cx, cy) {
  const w = work_().getBoundingClientRect(), x = cx - w.left, y = cy - w.top, [W, H] = size();
  if (x < -4 || y < -4 || x > W + 4 || y > H + 4) return null;
  const { panes } = Panes.rects(W, H), z = Panes.zoomId, count = Panes.all().length;
  const hit = z ? [z, { x: 0, y: 0, w: W, h: H }] : Object.entries(panes).find(([, r]) => x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y - 4 && y <= r.y + r.h + 4);
  if (!hit) return null;
  const [pid, r] = hit, p = Panes.byId(pid), alone = p.tabs.length === 1 && p.tabs[0] === drag.tid;
  if (y - r.y < 42) {
    const el = paneEls.get(pid), tabs = $$('.tab', el); let i = tabs.findIndex(t => { const b = t.getBoundingClientRect(); return cx < b.left + b.width / 2; }); if (i < 0) i = tabs.length;
    const ref = tabs[i] || tabs.at(-1), b = ref.getBoundingClientRect();
    return { pid, index: i, rect: { x: (tabs[i] ? b.left - 3 : b.right + 1) - w.left, y: b.top - w.top + 3, w: 3, h: b.height - 6 }, thin: true };
  }
  const rim = 18;
  if (count > 1 && !z) {
    const e = x < rim ? 'left' : x > W - rim ? 'right' : y > H - rim ? 'bottom' : null;
    if (e && !(count === 2 && alone && Panes.root.type === 'split' && (Panes.root.dir === 'row') === (e !== 'bottom') && Panes.root.children[e === 'left' ? 0 : 1].id === pid)) return { pid: 'root', edge: e, rect: half({ x: 0, y: 0, w: W, h: H }, e, 1 / 3) };
  }
  const d = { left: (x - r.x) / r.w, right: (r.x + r.w - x) / r.w, top: (y - r.y - 40) / (r.h - 40), bottom: (r.y + r.h - y) / r.h };
  const [edge, near] = Object.entries(d).sort((a, b) => a[1] - b[1])[0];
  if (alone) return null;
  if (near < .27 && Panes.fits(r, edge)) return { pid, edge, rect: half(r, edge, .5) };
  return pid === drag.from ? null : { pid, rect: r };
}
function half(r, e, f) { const w = r.w * f, h = r.h * f; return { left: { ...r, w: w - 4 }, right: { ...r, x: r.x + r.w - w + 4, w: w - 4 }, top: { ...r, h: h - 4 }, bottom: { ...r, y: r.y + r.h - h + 4, h: h - 4 } }[e]; }
function showZone(t) {
  const z = drag.zone; z.classList.toggle('on', !!t); if (!t) return;
  z.classList.toggle('thin', !!t.thin);
  Object.assign(z.style, { left: t.rect.x + 'px', top: t.rect.y + 'px', width: t.rect.w + 'px', height: t.rect.h + 'px' });
  z.textContent = t.thin ? '' : t.edge ? 'Split here' : 'Add as a tab';
}
function endDrag(drop) {
  if (!drag) return; const d = drag; drag = null;
  work_().classList.remove('sizing-row', 'sizing-col'); document.body.classList.remove('dragging');
  d.ghost?.remove(); d.zone?.remove();
  if (d.tid && !d.on && drop) { const p = Panes.ofTab(d.tid); p.active = d.tid; Panes.focus(p.id); render(); markFocus(); }
  if (d.on && drop && d.to) { d.to.edge ? Panes.splitAt(d.to.pid, d.to.edge, d.tid) : Panes.moveTo(d.to.pid, d.tid, d.to.index); render(); focusTab(); }
}
document.addEventListener('pointerup', () => endDrag(true));
document.addEventListener('pointercancel', () => endDrag(false));
document.addEventListener('dblclick', e => { const b = e.target.closest('.split'); if (b) { b.bar.node.sizes = b.bar.node.children.map(() => 1 / b.bar.node.children.length); render(); } });
document.addEventListener('auxclick', e => { const t = e.target.closest('.tab'); if (t && e.button === 1) closeTab(t.dataset.tab); });

/* ---- Keyboard ---- */
let paneKeys = false, keysFrom = null;
function setKeys(v) {
  closeMenu();
  paneKeys = v; document.body.classList.toggle('panekeys', v); const k = $('#keys'); k.hidden = !v;
  if (v) k.innerHTML = [['← ↑ ↓ →', 'Move'], ['Shift + arrow', 'Push tab'], ['Option + arrow', 'Resize'], ['| -', 'Split'], ['Z', 'Zoom'], ['=', 'Equal'], ['[ ]', 'Tabs'], ['X', 'Close'], ['C', 'New chat'], ['T', 'Terminal'], ['S', 'Sidebar'], ['Esc', 'Done']].map(([a, b]) => `<span><kbd>${a}</kbd>${b}</span>`).join('');
  tell(v ? 'Pane keys on. Arrow keys move, Shift and arrow pushes the tab, Escape stops.' : 'Pane keys off');
}
const EDGE = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };
function paneKey(e) {
  const [W, H] = size(), p = Panes.focused(), edge = EDGE[e.key]; let said = '';
  if (['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape' || e.key === 'Enter') { setKeys(false); focusTab(); return; }
  if (edge && e.shiftKey) { const r = Panes.push(p.active, edge, W, H); said = { split: 'Split. The tab has its own pane now.', joined: 'Moved into the next pane.', small: 'This pane is too small to split.', none: 'Open a second tab first, then you can split.' }[r]; if (r === 'small' || r === 'none') snack(said); }
  else if (edge && e.altKey) { if (!Panes.resizePane(p.id, edge, W, H)) snack('There is no divider in that direction.'); }
  else if (edge) { const to = Panes.neighbour(p.id, edge, W, H); if (to) Panes.focus(to); }
  else {
    const cmd = commands().find(c => c.key === e.key.toUpperCase());
    if (!cmd) return;
    if (cmd.leaves) { setKeys(false); return runCmd(cmd); }
    cmd.run();
  }
  render(); markFocus(); focusTab(); tell(said || titleOf(Panes.focused().active));
}
document.addEventListener('keydown', e => {
  const t = e.target;
  if (e.key.toLowerCase() === 'k' && !e.altKey && !e.shiftKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) && !$('.approve[open]') && !drag) { e.preventDefault(); togglePalette(); return; }
  if ($('dialog[open]')) return;
  if (e.key === 'Escape' && drag?.on) { endDrag(false); render(); return; }
  if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'b') { e.preventDefault(); const i = paneKeys && keysFrom?.closest('.term') ? keysFrom : null; keysFrom = t; setKeys(!paneKeys); if (i) { i.focus(); const at = Math.max(0, i.selectionStart - 1); i.setSelectionRange(at, at); tell('Control B sent to the terminal'); } return; }
  if (paneKeys) return paneKey(e);
  if (e.key === 'F6') { e.preventDefault(); const parts = [() => $('#rail button[tabindex="0"]'), () => S.side && $('#side button, #side input'), () => $(`[data-pane="${Panes.focusId}"] .tab[aria-selected=true]`)]; const at = t.closest('#rail') ? 0 : t.closest('#side') ? 1 : 2; for (let i = 1; i <= 3; i++) { const el = parts[(at + (e.shiftKey ? 3 - i : i)) % 3](); if (el) { el.focus(); break; } } return; }
  if (t.dataset.draft && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); t.form.requestSubmit(); return; }
  if (t.closest('#rail') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); const b = $$('#rail button'); b.at((b.indexOf(t) + (e.key === 'ArrowDown' ? 1 : -1)) % b.length).focus(); return; }
  if (t.closest('#side') && t.classList.contains('item') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); const b = $$('#side .item'); b[b.indexOf(t) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus(); return; }
  if (t.classList.contains('tab')) {
    const b = $$('.tab', t.parentNode), i = b.indexOf(t);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const n = b.at((i + (e.key === 'ArrowRight' ? 1 : -1)) % b.length); Panes.ofTab(n.dataset.tab).active = n.dataset.tab; render(); focusTab(); }
    if (e.key === 'Delete' || e.key === 'Backspace') { closeTab(t.dataset.tab); focusTab(); }
    return;
  }
  if (t.classList.contains('split') && EDGE[e.key]) { e.preventDefault(); const b = t.bar; if ((b.node.dir === 'row') === (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { Panes.resizeBar(b.node, b.i, b.total, /Left|Up/.test(e.key) ? -32 : 32); render(); } return; }
  const w = t.closest('.webbody.pointing');
  if (e.key === 'Escape') { const web = Object.entries(S.webs).find(([, x]) => x.point); if (web) { const [id, x] = web; if (x.sel) { const k = x.sel; x.sel = null; render(); $(`[data-pt="${k}"]`, tabEls.get('web:' + id))?.focus(); } else ACT.point(id); } return; }
  if (w && t.classList.contains('pt') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(w.dataset.web, t.dataset.pt); }
});

/* ---- Tooltips ---- */
let tip;
function showTip(e) { const t = e.target.closest?.('[data-tip]'); tip?.remove(); tip = null; if (!t || $('.menu') || drag || (e.type === 'focusin' && !t.matches(':focus-visible'))) return; tip = document.createElement('div'); tip.className = 'tip'; tip.setAttribute('aria-hidden', 'true'); tip.textContent = t.dataset.tip; document.body.append(tip); const r = t.getBoundingClientRect(), rail = t.closest('#rail'); tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, rail ? r.right + 8 : r.left + r.width / 2 - tip.offsetWidth / 2)) + 'px'; const up = r.bottom + 34 > innerHeight; tip.style.top = (rail ? r.top + r.height / 2 - tip.offsetHeight / 2 : up ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + 'px'; }
['pointerover', 'focusin'].forEach(n => document.addEventListener(n, showTip));
['pointerdown', 'focusout', 'scroll'].forEach(n => document.addEventListener(n, () => { tip?.remove(); tip = null; }, true));

/* ---- Prototype scenes. Not part of the product. ---- */
const chatFor = (id, first) => { const c = newChat(id); add(c, { type: 'user', text: first }); return c; };
function base({ share = 'plan' } = {}) {
  reset(false);
  const s = chatFor('share', EXAMPLE_BIG); s.jobKey = 'share'; forward(s, planScript(s));
  if (share !== 'plan') { startTeam(s, s.msgs.at(-1)); const st = teamScript(s); if (share === 'done') { for (let i = 0; i < st.length; i++) { st[i].run(); const q = s.msgs.find(m => m.type === 'question'); if (q) q.answer = 'The owner chooses per guest'; } } else { forward(s, st, 5); } }
  const f = chatFor('frost', EXAMPLE_SMALL); forward(f, smallScript(f));
}
const tabs = (...t) => { t.forEach(prepare); return Panes.pane(t); };
const SCENES = {
  first: ['First launch', () => reset(true)],
  small: ['Small job, finished', () => { base(); Panes.set(tabs('chat:frost')); openTab('diff:frost', { beside: true, keep: true }); }],
  big: ['Bigger job: approve the plan', () => { base(); Panes.set(tabs('chat:share')); }],
  team: ['Bigger job: team at work', () => { base({ share: 'team' }); Panes.set(tabs('chat:share')); openTab('talk:share', { beside: true, keep: true }); }],
  done: ['Bigger job: finished', () => { base({ share: 'done' }); Panes.set(tabs('chat:share')); }],
  panes: ['Six panes', () => { base({ share: 'team' }); S.side = false; prepare('term:1'); const P = Panes; P.set(P.split('row', [P.split('col', [tabs('chat:share', 'talk:share'), tabs('term:1')], [.68, .32]), P.split('col', [tabs('diff:frost', 'file:garden-planner:src/app.tsx'), tabs('file:garden-planner:src/frost/warning.ts')], [.55, .45]), P.split('col', [tabs('web:share'), tabs('board:garden-planner')], [.55, .45])], [.34, .33, .33])); ['cat src/frost/warning.ts', 'git status', 'npm test'].slice(1).forEach(x => runQuiet('1', x)); }],
  board: ['Board', () => { base({ share: 'team' }); S.cat = 'board'; Panes.set(tabs('board:garden-planner')); }],
  browser: ['Browser: point at something', () => { base({ share: 'done' }); Panes.set(tabs('chat:share')); openTab('web:share', { beside: true }); const w = S.webs.share; w.path = '/beds'; w.hist = ['/beds']; w.point = true; w.sel = 'share'; }],
  studio: ['Plugin Studio', () => { base(); S.cat = 'plugins'; newChat('studio', { title: 'New plugin', studio: true, draft: 'A panel that shows how big our app is after each commit.' }); Panes.set(tabs('chat:studio')); }],
  theme: ['Colours and themes', () => { base(); S.cat = 'settings'; Panes.set(tabs('settings:look')); }],
};
function runQuiet(id, x) { const r = render; render = () => {}; runCommand(id, x); render = r; }
function scene(k) { SCENES[k][1](); paneEls.forEach(e => e.remove()); paneEls.clear(); tabEls.forEach(e => e.remove()); tabEls.clear(); $('#snack').classList.remove('on'); lastShape = null; seen.clear(); $('.palette')?.close(); render(); [...S.order.map(i => 'chat:' + i), 'file:garden-planner:src/app.tsx'].forEach(k => { if (!S.recent.includes(k) && !(k.startsWith('chat:') && !S.chats[k.slice(5)].msgs.length) && !S.first) S.recent.push(k); }); const c = Object.values(S.chats).find(c => c.sim); if (c) tick(c); if (k === 'first' || k === 'studio') focusIn(Panes.focused().active); history.replaceState(null, '', '#' + k); }
$('#tour').addEventListener('click', e => menu(e.currentTarget, [{ head: 'Not part of the app' }, ...Object.entries(SCENES).map(([k, [t]]) => ({ text: t, run: () => scene(k) }))], 'Screens'));

new ResizeObserver(() => S && placePanes()).observe(work_());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(S.theme); });

document.title = PRODUCT;
const url = new URLSearchParams(location.search);
if (url.get('mode')) savedTheme.mode = url.get('mode');
if (url.get('theme') in THEMES) savedTheme.name = url.get('theme');
applyTheme(savedTheme);
scene(location.hash.slice(1) in SCENES ? location.hash.slice(1) : 'first');
