// A throwaway sketch, to choose from. Not production code. ?way=a|b|c &case=one|three|two &then=menu|switched|pull|changes &mode=dark
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const icon = (name, filled = false, cls = '') => `<svg class="ic ${cls}" viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICONS[name][filled ? 1 : 0]}"/></svg>`;
const asked = new URLSearchParams(location.search);
const S = { way: asked.get('way') ?? 'a', of: asked.get('case') ?? 'three', then: asked.get('then') ?? '', at: null, open: false, said: null };
const isPicture = asked.has('picture');
document.documentElement.dataset.mode = asked.get('mode') ?? 'light';
const chat = () => CASES[S.of];
const all = () => chat().branches;
const nows = () => all().filter(({ now }) => now);
const repos = () => [...new Set(all().map(({ repo }) => repo))];
const act = (does, arg = '') => `data-do="${does}" data-arg="${esc(arg)}"`;
const pullText = ({ pull }) => (pull ? `Pull request ${pull[0]}, ${pull[1]}` : 'No pull request yet');
const isMerged = ({ pull }) => pull?.[1] === 'merged';
const groups = (row) => repos().map((repo) => `${repos().length > 1 ? `<p class="menu-head repohead">${icon('folder')}${repo}</p>` : ''}${all().filter((b) => b.repo === repo).map(row).join('')}`).join('');

// ---- A: at the message box ----
function chipA() {
  const [first, ...more] = nows();
  const rest = more.length ? `and ${more.length} more` : all().length > 1 ? `1 of ${all().length} branches` : pullText(first).toLowerCase();
  return `<button type="button" class="chip branchchip" id="chip" aria-haspopup="dialog" aria-expanded="${S.open}" aria-label="This chat goes on with ${nows().map((b) => b.name).join(' and ')}, ${rest}" ${act('toggle')}>${icon('call_split')}<span class="bname">${first.name}</span><span class="dim2">${rest}</span>${icon('keyboard_arrow_down')}</button>`;
}
const rowA = (b) => `<div class="pickrow ${b.now ? 'is-now' : ''}">
  <button type="button" class="pick" role="radio" aria-checked="${Boolean(b.now)}" ${isMerged(b) ? 'aria-disabled="true"' : ''} ${act('pick', b.name)}><i class="radio"></i><span><b>${b.name}</b><small>${b.now ? 'Your next message goes on here' : isMerged(b) ? 'Merged, so nothing more goes into it' : 'Go on with this one'}</small></span></button>
  ${b.pull ? `<button type="button" class="text pullbtn" ${act('pull', b.name)}>${icon("merge")}Pull request ${b.pull[0]}, ${b.pull[1]}</button>` : `<span class="nopull">No pull request yet</span>`}
  <button type="button" class="icon" aria-label="What changed in ${b.name}" ${act('changes', b.name)}>${icon('difference')}</button></div>`;
const popA = () => `<section class="branchpop" role="dialog" aria-label="Branches of this chat"><h3>Branches of this chat</h3><div role="radiogroup" aria-label="Go on with">${groups(rowA)}</div>
  <button type="button" class="separate" ${act('new')}>${icon('add')}<span><b>Start something separate</b><small>On a new branch from main, without the work above</small></span></button></section>`;

// ---- B: in the chat list ----
const shortPull = (pull) => (pull ? `${icon("merge")}#${pull[0]} ${pull[1]}` : '');
function listB() {
  const sub = (b) => `<div class="chatrow branchrow ${b.now ? 'is-now' : ''}"><button type="button" class="item" ${act('changes', b.name)} aria-label="${b.name}, ${pullText(b)}${b.now ? ', the chat goes on here' : ''}">${b.now ? icon('check_circle', true, 'nowmark') : icon('call_split')}<span class="t"><b>${b.name}</b><small>${b.now ? '<em>Goes on here</em>' : ''}${b.pull ? `<span class="pl">${shortPull(b.pull)}</span>` : 'No pull request yet'}</small></span></button><button type="button" class="icon" id="more-${b.name.replace('/', '-')}" aria-label="More for ${b.name}" aria-haspopup="menu" aria-expanded="${S.at === b.name}" ${act('more', b.name)}>${icon('more_horiz')}</button></div>`;
  const many = all().length > 1;
  const cur = many
    ? `<div class="chatrow"><button type="button" class="item cur" aria-current="true" ${act('none')}><span class="t">${chat().title}</span></button></div><div class="branchesof" role="group" aria-label="Branches of ${chat().title}">${repos().map((r) => `${repos().length > 1 ? `<p class="reponame">${icon('folder')}${r}</p>` : ''}${all().filter((b) => b.repo === r).map(sub).join('')}`).join('')}</div>`
    : `<div class="chatrow"><button type="button" class="item two cur" aria-current="true" ${act('none')}><span class="t">${chat().title}<small>${icon('call_split')}<span class="cut">${all()[0].name}</span><span class="pl">${shortPull(all()[0].pull)}</span></small></span></button></div>`;
  return cur + OTHERS.map(([title, name, pull]) => `<div class="chatrow"><button type="button" class="item ${name ? 'two' : ''}" ${act('none')}><span class="t">${title}${name ? `<small>${icon('call_split')}<span class="cut">${name}</span>${pull ? `<span class="pl">${shortPull(pull)}</span>` : ''}</small>` : ''}</span></button></div>`).join('');
}
const menuB = (b) => [['check_circle', 'Go on with this branch', 'Your next message goes on here', 'pick'], ['difference', 'What changed in it', null, 'changes'], b.pull ? ['merge', `Open pull request ${b.pull[0]}`, null, 'pull'] : ['merge', 'Make a pull request', null, 'none']].map(([pic, text, sub, does]) => `<button type="button" role="menuitem" ${act(does, b.name)}>${icon(pic)}<span>${text}${sub ? `<small class="dim">${sub}</small>` : ''}</span></button>`).join('');

// ---- C: a map beside the chat ----
const cardC = (b) => `<li class="node ${b.now ? 'is-now' : ''} ${isMerged(b) ? 'is-merged' : ''}"><i class="dot">${isMerged(b) ? icon('merge') : ''}</i><section class="bcard" aria-label="${b.name}">
  <div class="btop"><b>${b.name}</b>${b.now ? `<span class="nowtag">${icon('check_circle', true)}Goes on here</span>` : ''}</div>
  <p>${b.last}</p><p class="dim">${b.at} · ${isMerged(b) ? `Merged into ${b.base}, so nothing more goes into it` : b.pull ? `Pull request ${b.pull[0]} is open` : 'No pull request yet, only on this Mac'}</p>
  <div class="row">${!b.now && !isMerged(b) ? `<button type="button" class="tonal" ${act('pick', b.name)}>Go on with this</button>` : ''}${b.pull ? `<button type="button" class="text" ${act('pull', b.name)}>Pull request ${b.pull[0]}</button>` : `<button type="button" class="text" ${act('none')}>Make a pull request</button>`}<button type="button" class="text" ${act('changes', b.name)}>What changed</button></div></section></li>`;
const mapC = () => `<div class="scroll" tabindex="0" role="region" aria-label="Branches of this chat"><div class="col map"><h2>Branches of this chat</h2>${repos().map((r) => `<section><p class="trunk">${icon('folder')}<b>${r}</b><span class="dim">all from main</span></p><ol>${all().filter((b) => b.repo === r).map(cardC).join('')}</ol></section>`).join('')}<button type="button" class="tonal separatec" ${act('new')}>${icon('add')}Start something separate from main</button></div></div>`;

// ---- What a click opens ----
const pullView = (b) => `<div class="scroll" tabindex="0"><div class="col page source"><div><h2>${b.last}</h2><p class="dim">Pull request ${b.pull[0]} in garden/${b.repo}</p></div><div class="row"><span class="chip flat"><code>${b.name}</code> into <code>main</code></span><span class="chip flat">${isMerged(b) ? 'Merged' : 'Waits for a review'}</span><span class="chip flat">Checks passed</span></div><div class="row"><button type="button" class="filled" ${act('none')}>Let an agent watch it</button><button type="button" class="text" ${act('none')}>Open on GitHub</button></div><section class="card"><p>${chat().said}</p></section><section class="card"><p class="dim"><b>noor</b> · 14:31</p><p>Looks good. Can the test also have a garden in the Azores?</p></section></div></div>`;
const line = (sign, text, n) => `<div class="dl ${sign === '+' ? 'plus' : sign === '-' ? 'minus' : ''}"><i>${n}</i><i>${sign === '-' ? '−' : sign}</i><code>${esc(text)}</code></div>`;
const changesView = (b) => `<div class="scroll" tabindex="0"><div class="col page source"><div><h2>${b.name}</h2><p class="dim">All that this branch changes in main · 2 files</p></div><div class="row">${b.pull ? `<button type="button" class="tonal" ${act('pull', b.name)}>${icon('merge')}Pull request ${b.pull[0]}, ${b.pull[1]}</button>` : `<button type="button" class="tonal" ${act('none')}>${icon('merge')}Make a pull request</button>`}</div>
  <section class="mdiff"><h4>src/frost/warning.ts</h4>${line(' ', 'export function nightOf(garden: Garden, now: Date) {', 11)}${line('-', '  return startOfNight(now);', 12)}${line('+', '  return startOfNight(now, garden.timeZone);', 12)}${line(' ', '}', 13)}</section>
  <section class="mdiff"><h4>tests/frost/warning.test.ts</h4>${line('+', "test('a garden in Porto is warned in time', () => {", 24)}${line('+', "  const porto = garden({ timeZone: 'Europe/Lisbon' });", 25)}${line('+', "  expect(nightOf(porto, NOW)).toEqual(at('22:00'));", 26)}${line('+', '});', 27)}</section></div></div>`;

// ---- The window ----
function chatView() {
  const b = nows().find((x) => x.name === S.said) ?? nows()[0];
  const into = (x) => `<div class="msg accepted"><p>${icon('check_circle', true, 'good')}<span><b>Accepted into ${x.name}</b>${repos().length > 1 ? ` in ${x.repo}` : ''} on this Mac. <code>${x.pull ? `a${x.pull[0]}c9e2` : '7be10f4'}</code></span></p></div>`;
  const before = CASES[S.of].began ?? nows();
  return `<div class="chat"><div class="scroll" tabindex="0" role="region" aria-label="Chat"><div class="col"><div class="turn"><div class="msg user"><div class="bubbles"><div class="bubble">${chat().asked}</div></div></div><div class="msg"><p>${chat().said}</p></div>${before.map(into).join('')}${S.said ? `<div class="msg switched" role="status"><p class="dim">${icon('call_split')} This chat goes on with <b>${b.name}</b> now. The agent sees the files of that branch. <button type="button" class="link" ${act('back')}>Undo</button></p></div>` : ''}</div></div></div>
    <div class="foot">${S.way === 'a' && S.open ? popA() : ''}<section class="composer ${S.way === 'a' || repos().length > 1 ? 'stacked' : ''}"><textarea rows="1" aria-label="Reply" placeholder="Reply"></textarea><div class="row"><div class="chips"><button type="button" class="icon" aria-label="Add files" ${act('none')}>${icon('attach_file')}</button>${S.way === 'a' ? chipA() : ''}${S.way !== 'a' && repos().length > 1 ? `<button type="button" class="chip quiet repositories" ${act('none')}>${icon('folder')}<span>2 repositories</span></button>` : ''}<button type="button" class="chip quiet mode" ${act('none')}>${icon('edit')}<span>Accept edits</span></button><button type="button" class="chip quiet model" ${act('none')}><span>Sonnet 5.6, Medium</span>${icon('keyboard_arrow_down')}</button></div><span class="grow"></span><button type="button" class="send" aria-label="Send" ${act('none')}>${icon('arrow_upward')}</button></div></section></div></div>`;
}
const tab = (pic, name, isOn) => `<div class="tab" role="tab" aria-selected="${isOn}" tabindex="${isOn ? 0 : -1}">${icon(pic, isOn)}<span class="name"><span>${name}</span></span>${isOn ? `<span class="x">${icon('close')}</span>` : ''}</div>`;
const pane = (tabs, view, place, isFocus, end = '') => `<section class="pane ${isFocus ? 'focus' : ''}" style="${place}"><div class="strip"><div class="tabs" role="tablist">${tabs}</div><button type="button" class="icon" aria-label="Open" ${act('none')}>${icon('add')}</button><span class="grow"></span>${end}</div></section><div class="content" ${isFocus ? 'data-focus' : ''} style="${place};top:42px"><div class="view">${view}</div></div>`;
function draw() {
  document.getElementById('top').innerHTML = '<span class="lights"><i></i><i></i><i></i></span>';
  document.getElementById('rail').innerHTML = [['inbox', 'Inbox'], ['forum', 'Chats'], ['folder', 'Files'], ['search', 'Search'], ['commit', 'Git'], ['view_kanban', 'Board'], ['schedule', 'Schedules'], ['extension', 'Plugins']].map(([pic, name], i) => `<button type="button" class="${i === 1 ? 'open' : ''}" aria-label="${name}" ${act('none')}>${icon(pic, i === 1)}</button>`).join('') + `<span class="grow"></span><button type="button" aria-label="Settings" ${act('none')}>${icon('settings')}</button>`;
  const rows = S.way === 'b' ? listB() : `<div class="chatrow"><button type="button" class="item cur" ${act('none')}><span class="t">${chat().title}</span></button></div>${OTHERS.map(([t]) => `<div class="chatrow"><button type="button" class="item" ${act('none')}><span class="t">${t}</span></button></div>`).join('')}`;
  document.getElementById('side').innerHTML = `<div class="sidehead"><h2>Chats</h2><button type="button" class="tonal" ${act('none')}>${icon('add')}New</button></div><div class="scroll"><section><h3><button type="button" aria-expanded="true" ${act('none')}>${icon('chevron_right')}<span>garden-planner</span></button></h3>${rows}</section></div>`;
  const b = all().find((x) => x.name === S.at) ?? nows()[0];
  const shown = S.then === 'pull' ? [['merge', b.last], pullView(b)] : S.then === 'changes' ? [['difference', `Changes in ${b.name}`], changesView(b)] : null;
  const isC = S.way === 'c' && S.panel !== false;
  const right = isC ? pane(tab('call_split', 'Branches', !shown) + (shown ? tab(...shown[0], true) : ''), shown ? shown[1] : mapC(), 'left:50.4%;right:0;top:0;bottom:0', true) : shown ? pane(tab(...shown[0], true), shown[1], 'left:50.4%;right:0;top:0;bottom:0', true) : '';
  const end = S.way === 'c' ? `<button type="button" class="chip branchbtn" aria-pressed="${isC}" ${act('panel')}>${icon('call_split')}<span>${all().length === 1 ? '1 branch' : `${all().length} branches`}</span></button>` : '';
  document.getElementById('work').innerHTML = pane(tab('forum', chat().title, true), chatView(), right ? 'left:0;right:50.4%;top:0;bottom:0' : 'inset:0', !right, end) + right;
  const float = document.getElementById('float');
  float.innerHTML = '';
  if (S.then === 'menu' && S.way === 'b') {
    const from = document.getElementById(`more-${S.at.replace('/', '-')}`).getBoundingClientRect();
    float.innerHTML = `<div class="menu" role="menu" aria-label="${S.at}" style="left:${from.left}px;top:${from.bottom + 4}px">${menuB(b)}</div>`;
    if (!isPicture) float.querySelector('button').focus();
  }
  if (!isPicture) document.getElementById('tour').innerHTML = ['a', 'b', 'c'].map((w) => `<b>${w.toUpperCase()}</b>${['one', 'three', 'two'].map((c) => `<a href="?way=${w}&case=${c}" ${w === S.way && c === S.of ? 'aria-current="page"' : ''}>${{ one: '1 branch', three: '3 branches', two: '2 repositories' }[c]}</a>`).join('')}`).join('');
}
const DO = {
  none: () => {},
  toggle: () => { S.open = !S.open; }, panel: () => { S.panel = S.panel === false; S.then = ''; },
  more: (n) => { S.at = n; S.then = S.then === 'menu' ? '' : 'menu'; },
  pull: (n) => { S.at = n; S.then = 'pull'; S.open = false; }, changes: (n) => { S.at = n; S.then = 'changes'; S.open = false; },
  pick: (n) => { const b = all().find((x) => x.name === n); if (isMerged(b) || b.now) return; CASES[S.of].began ??= nows(); S.was = nows(); for (const x of all()) if (x.repo === b.repo) x.now = x === b; S.said = n; S.open = false; S.then = ''; },
  back: () => { for (const x of all()) x.now = S.was.includes(x); S.said = null; }, new: () => {},
};
document.addEventListener('click', (event) => {
  const hit = event.target.closest('[data-do]');
  if (!hit) { if (!event.target.closest('.branchpop, .menu') && (S.open || S.then === 'menu')) { S.open = false; if (S.then === 'menu') S.then = ''; draw(); } return; }
  const wasOpen = S.open;
  DO[hit.dataset.do](hit.dataset.arg);
  draw();
  if (S.open && !wasOpen) document.querySelector('.pick[aria-checked=true]').focus();
  if (wasOpen && !S.open) document.getElementById('chip')?.focus();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (S.open || S.then === 'menu')) { const id = S.open ? 'chip' : `more-${S.at.replace('/', '-')}`; S.open = false; if (S.then === 'menu') S.then = ''; draw(); document.getElementById(id)?.focus(); return; }
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const list = event.target.closest('.branchpop, .menu, #side');
  if (!by || !list) return;
  event.preventDefault();
  const can = [...list.querySelectorAll(list.id === 'side' ? '.item' : list.matches('.menu') ? 'button' : '.pick, .separate')];
  can[(can.indexOf(event.target) + by + can.length) % can.length]?.focus();
});
// For the pictures
if (S.way === 'a' && (S.of !== 'one' || S.then === 'menu') && !S.then.match(/switched|pull|changes/) && isPicture) S.open = true;
if (S.then === 'menu') S.at = 'try/frost-map';
if (S.then === 'switched') { DO.pick('try/frost-map'); }
draw();
