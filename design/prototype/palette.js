/* Command palette. A faster way to things that already have a home. It holds no features of its own:
   every row calls the same code as the button, key or sidebar item it stands for. */
const MAC = /Mac/.test(navigator.platform);

/* ---- Commands. Pane keys read this list too, so a shortcut shown here is always the real one. ---- */
function openTerminal() { let i = 1; while (S.terms[i]) i++; tab_open('term:' + i); $('input', tabEls.get('term:' + i)).focus(); }
function openBrowser() { let i = 1; while (S.webs[i]) i++; tab_open('web:' + i); }
function showCat(id) { if (S.cat !== id || !S.side) ACT.cat(id); $('#side input, #side .item, #side button')?.focus(); }
/* The open tab gets its own pane. If it is the only one, a new chat opens beside it. */
function splitPane(edge) {
  const p = Panes.focused();
  if (!Panes.fits(Panes.rects(...size()).panes[p.id], edge)) return snack('This pane is too small to split.');
  Panes.splitAt(p.id, edge, p.tabs.length > 1 ? p.active : 'chat:' + newChat('n' + (++uid)).id);
}
const turnTab = (n) => { const p = Panes.focused(); p.active = p.tabs.at((p.tabs.indexOf(p.active) + n) % p.tabs.length); };

function commands() {
  const p = Panes.focused(), many = Panes.all().length > 1, tabs = p.tabs.length > 1, r = Panes.rects(...size()).panes[p.id], t = S.theme;
  const ahead = S.commits[S.project].filter(c => !c.pushed).length, web = Panes.all().map(x => x.active).find(x => x.startsWith('web:'));
  return [
    { id: 'chat', name: 'New chat', icon: 'add', key: 'C', leaves: true, run: () => ACT.newChat() },
    { id: 'terminal', name: 'Open a terminal', also: 'shell console command line', icon: 'terminal', key: 'T', leaves: true, run: openTerminal },
    on('browser') && { id: 'browser', name: 'Open a browser', also: 'web page preview', icon: 'language', run: openBrowser },
    on('browser') && web && { id: 'point', name: 'Point at something in the browser', also: 'select element change', icon: 'ads_click', leaves: true, run: () => { if (!S.webs[argOf(web)].point) ACT.point(argOf(web)); } },
    Panes.fits(r, 'right') && { id: 'right', name: 'Split right', also: 'pane vertical', icon: 'splitscreen_right', key: '|', run: () => splitPane('right') },
    Panes.fits(r, 'bottom') && { id: 'down', name: 'Split down', also: 'pane horizontal bottom', icon: 'splitscreen_bottom', key: '-', run: () => splitPane('bottom') },
    many && { id: 'zoom', name: Panes.zoomId ? 'Show all panes' : 'Zoom this pane', also: 'zoom maximise full screen', icon: Panes.zoomId ? 'close_fullscreen' : 'open_in_full', key: 'Z', run: () => Panes.zoom(Panes.focusId) },
    many && { id: 'even', name: 'Make panes equal', also: 'balance resize same size', icon: 'grid_view', key: '=', run: () => Panes.even() },
    tabs && { id: 'next', name: 'Next tab', icon: 'arrow_forward', key: ']', run: () => turnTab(1) },
    tabs && { id: 'previous', name: 'Previous tab', icon: 'arrow_back', key: '[', run: () => turnTab(-1) },
    { id: 'close', name: 'Close this tab', icon: 'close', key: 'X', run: () => closeTab(Panes.focused().active, true) },
    { id: 'side', name: S.side ? 'Hide the sidebar' : 'Show the sidebar', also: 'toggle panel', icon: 'dock_to_right', key: 'S', run: () => ACT.cat(S.cat) },
    { id: 'studio', name: 'Make a plugin', also: 'plugin studio new', icon: 'extension', leaves: true, run: () => ACT.studio() },
    on('schedules') && { id: 'schedule', name: 'New schedule', also: 'repeat timer cron', icon: 'schedule', leaves: true, run: () => ACT.schedNew() },
    on('git') && ahead && { id: 'push', name: `Push ${plural(ahead, 'commit')}`, also: 'git upload', icon: 'upload', leaves: true, run: () => ACT.push(S.project) },
    ...S.projects.filter(x => x !== S.project).map(x => ({ id: 'project-' + x, name: 'Switch to ' + x, also: 'project', icon: 'folder_open', run: () => { S.project = x; } })),
    ...[['light', 'Use light mode'], ['dark', 'Use dark mode'], ['system', 'Use the mode of the system']].filter(([m]) => m !== t.mode).map(([m, n]) => ({ id: 'mode-' + m, name: n, also: 'change theme appearance night day', icon: { light: 'light_mode', dark: 'dark_mode', system: 'contrast' }[m], run: () => setTheme({ mode: m }) })),
    t.name !== 'standard' && { id: 'standard', name: `Use the ${PRODUCT} theme`, also: 'change appearance', icon: 'palette', run: () => setTheme({ name: 'standard' }) },
    ...SEEDS.filter(([, h]) => h !== t.seed).map(([n, h]) => ({ id: 'seed-' + n, name: `Use the colour ${n}`, also: 'change theme color appearance', icon: 'palette', run: () => setTheme({ seed: h }) })),
    ...S.plugins.filter(x => x.on).flatMap(x => (x.commands || []).filter(c => c.theme !== t.name).map(c => ({ id: 'plugin-' + c.id, name: c.name, also: c.theme ? 'change theme appearance' : '', from: x.name, icon: c.icon, run: () => c.theme ? setTheme({ name: c.theme }) : tab_open(c.open) }))),
  ].filter(Boolean);
}
function runCmd(c) { recent('cmd:' + c.id); c.run(); if (!c.leaves) { render(); markFocus(); focusTab(); } }

/* ---- Everything that can be found ---- */
function findable() {
  const chats = S.order.map(i => S.chats[i]).filter(c => c.msgs.length);
  const openIn = (tid) => () => { tab_open(tid); focusIn(tid); };
  return [
    ...commands().map(c => ({ id: 'cmd:' + c.id, title: c.name, also: c.also, sub: c.from ? 'From ' + c.from : '', icon: c.icon, key: c.key, kind: 'Command', run: () => runCmd(c) })),
    ...CATS.filter(c => !c.plugin || on(c.plugin)).map(c => ({ id: 'cat:' + c.id, title: c.name, icon: c.icon, kind: 'Category', run: () => showCat(c.id) })),
    ...[['look', 'Appearance', 'palette', 'theme colour color mode'], ['agents', 'Agents', 'smart_toy', 'default limit'], ['keys', 'Keyboard', 'keyboard', 'shortcuts keys']].map(([a, n, i, also]) => ({ id: 'settings:' + a, title: n, also, sub: 'Settings', icon: i, kind: 'Setting', run: openIn('settings:' + a) })),
    ...chats.map(c => ({ id: 'chat:' + c.id, title: c.title, sub: c.studio ? 'Plugin Studio' : c.project, icon: c.studio ? 'extension' : 'forum', kind: 'Chat', run: openIn('chat:' + c.id) })),
    ...chats.flatMap(c => onBoard(c).map(t => ({ id: 'task:' + t.id, title: t.title, sub: `${c.title} · ${t.note}`, icon: 'task_alt', kind: 'Task', run: () => { recent('task:' + t.id); openIn('chat:' + c.id)(); } }))),
    ...(on('files') ? S.projects.flatMap(p => Object.keys(S.files[p]).map(f => ({ id: `file:${p}:${f}`, title: f.split('/').pop(), also: f, sub: [p === S.project ? '' : p, f.split('/').slice(0, -1).join('/')].filter(Boolean).join(' · '), icon: 'description', kind: 'File', low: p !== S.project, run: openIn(`file:${p}:${f}`) }))) : []),
  ];
}

/* ---- Matching: start of the name, start of a word, initials, inside a word, then a small typo ---- */
const wordsOf = (s) => [...s.matchAll(/[\p{Lu}]?[\p{Ll}\d]+|[\p{Lu}]+/gu)].map(m => [m[0].toLowerCase(), m.index]);
function typos(a, b) { /* edits between two words; two swapped letters count as one */
  const d = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) { d[i] = [i]; for (let j = 1; j <= b.length; j++) { const same = a[i - 1] === b[j - 1]; d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + !same); if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); } }
  return d[a.length][b.length];
}
function matchToken(q, text) {
  const low = text.toLowerCase(), at = low.indexOf(q);
  if (low === q) return [130, [[0, q.length]]];
  if (at === 0) return [100, [[0, q.length]]];
  const words = wordsOf(text), w = words.find(([x]) => x.startsWith(q));
  if (w) return [88, [[w[1], q.length]]];
  if (at > 0 && q.length > 1) return [60, [[at, q.length]]];
  const max = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  let best = null;
  if (max) for (const [x, i] of words) for (const n of [q.length - 1, q.length, q.length + 1]) { if (x.length < n) continue; const e = typos(q, x.slice(0, n)); if (e <= max && (!best || 48 - e * 6 > best[0])) best = [48 - e * 6 - (x[0] === q[0] ? 0 : 8), [[i, n]]]; }
  return best;
}
function match(q, it) {
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean), joined = tokens.join(''), words = wordsOf(it.title);
  let score = 0, marks = [], ok = true;
  for (const t of tokens) {
    const a = matchToken(t, it.title);
    if (a) { score += a[0]; marks.push(...a[1]); continue; }
    const b = [it.also, it.sub].filter(Boolean).map(x => matchToken(t, x)?.[0] || 0).reduce((x, y) => Math.max(x, y), 0);
    if (!b) { ok = false; break; }
    score += b * .55;
  }
  score = ok ? score / tokens.length : 0;
  if (tokens.length > 1 && it.title.toLowerCase().startsWith(tokens.join(' '))) score = 125;
  if (joined.length > 1) {
    const at = words.map(w => w[0][0]).join('').indexOf(joined), s = at === 0 ? 92 : 66;
    if (at >= 0 && s > score) { score = s; marks = words.slice(at, at + joined.length).map(w => [w[1], 1]); }
  }
  if (!score) return null;
  const r = S.recent.indexOf(it.id);
  return { it, marks, score: score - Math.floor(it.title.length / 4) * .2 + (r >= 0 ? 6 - r * .4 : 0) - (it.low ? 8 : 0) };
}
function marked(text, marks) {
  const hot = new Set(marks.flatMap(([i, n]) => Array.from({ length: n }, (_, k) => i + k)));
  let out = '', onn = false;
  [...text].forEach((ch, i) => { if (hot.has(i) !== onn) { out += onn ? '</mark>' : '<mark>'; onn = !onn; } out += esc(ch); });
  return out + (onn ? '</mark>' : '');
}
function results(q) {
  const list = findable();
  if (!q.trim()) {
    const here = Panes.focused().active;
    const rec = S.recent.filter(id => id !== here).map(id => list.find(x => x.id === id)).filter(Boolean).slice(0, 6);
    const more = ['cmd:chat', 'cmd:terminal', 'cmd:right', 'cmd:side'].map(id => list.find(x => x.id === id)).filter(x => x && !rec.includes(x));
    return [...rec.map((it, i) => ({ it, marks: [], head: i ? '' : 'Recent' })), ...more.map((it, i) => ({ it, marks: [], head: i ? '' : 'Commands' }))];
  }
  const found = list.map(it => match(q, it)).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 30);
  if (on('search') && q.trim().length > 1) found.push({ marks: [], it: { id: 'find', title: `Search in files for “${q.trim()}”`, icon: 'search', kind: 'Search', run: () => { S.q = q.trim(); if (S.cat !== 'search' || !S.side) ACT.cat('search'); else drawSide(); $('#side input')?.focus(); } } });
  return found;
}

/* ---- The window ---- */
function togglePalette() {
  const open = $('.palette[open]'); if (open) return open.close();
  closeMenu(); if (paneKeys) setKeys(false);
  S.usedPalette = true;
  const d = document.createElement('dialog'); d.className = 'palette'; d.setAttribute('aria-label', 'Find anything');
  d.innerHTML = `<div class="pal-box">${ic('search')}<input role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" aria-label="Find a chat, file, task or command" placeholder="Find a chat, file, task or command" autocomplete="off" spellcheck="false"></div><div class="pal-list"><div class="pal-pill" aria-hidden="true"></div><div id="pal-list" role="listbox" aria-label="Results"></div></div><div class="sr" role="status"></div>`;
  document.body.append(d);
  const input = $('input', d), list = $('#pal-list', d), pill = $('.pal-pill', d);
  let rows = [], cur = 0;
  const point = (i, glide) => {
    const els = $$('.pal-row', list); if (!els.length) { pill.hidden = true; input.removeAttribute('aria-activedescendant'); return; }
    cur = (i + els.length) % els.length; pill.hidden = false;
    els.forEach((e, k) => e.setAttribute('aria-selected', k === cur));
    pill.classList.toggle('glide', !!glide); pill.style.height = els[cur].offsetHeight + 'px'; pill.style.transform = `translateY(${els[cur].offsetTop}px)`;
    input.setAttribute('aria-activedescendant', 'pal-' + cur);
    if (cur === 0) $('.pal-list', d).scrollTop = 0; else els[cur].scrollIntoView({ block: 'nearest' });
  };
  const fill = () => {
    rows = results(input.value);
    list.innerHTML = rows.map(({ it, marks, head }, i) => `${head ? `<h3 role="presentation">${head}</h3>` : ''}<div class="pal-row" role="option" id="pal-${i}" data-i="${i}">${ic(it.icon)}<span class="t"><b>${marked(it.title, marks)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span><span class="end">${it.key ? `<kbd>Control B</kbd><kbd>${esc(it.key)}</kbd>` : it.kind}</span></div>`).join('') || '<p class="pal-none">Nothing found.</p>';
    $('[role=status]', d).textContent = rows.length ? plural(rows.length, 'result') : 'Nothing found';
    point(0);
  };
  /* Work goes on behind the palette, so its list follows; the chosen row stays chosen. */
  d.refresh = () => { const id = rows[cur]?.it.id; fill(); const i = rows.findIndex(r => r.it.id === id); if (i > 0) point(i); };
  const run = () => { const r = rows[cur]; if (!r) return; d.close(); (r.it.id === 'find' ? r.it : findable().find(x => x.id === r.it.id))?.run(); };
  input.addEventListener('input', fill);
  d.addEventListener('keydown', e => {
    const to = { ArrowDown: cur + 1, ArrowUp: cur - 1, PageDown: Math.min(cur + 8, rows.length - 1), PageUp: Math.max(cur - 8, 0) }[e.key];
    if (to != null) { e.preventDefault(); point(to, true); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  d.addEventListener('pointermove', e => { const r = e.target.closest('.pal-row'); if (r && (e.movementX || e.movementY) && +r.dataset.i !== cur) point(+r.dataset.i, true); });
  d.addEventListener('click', e => { const r = e.target.closest('.pal-row'); if (r) { cur = +r.dataset.i; run(); } else if (e.target === d) d.close(); });
  d.addEventListener('close', () => { d.remove(); if (Panes.focused().active.startsWith('chat:')) drawPanes(); });
  d.showModal(); fill(); input.focus(); enter(d, 'quick');
}
