// A throwaway sketch of design/chat-branches.md. Not production code. ?case=one|three|two|… &open=list|panel|changes|pull|both &do=switch|separate &many=1 &fold=1 &mode=dark
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const icon = (name, filled = false, cls = '') => `<svg class="ic ${cls}" viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICONS[name][filled ? 1 : 0]}"/></svg>`;
const asked = new URLSearchParams(location.search);
const isPicture = asked.has('picture');
const wants = asked.get('open') ?? '';
const S = { list: ['list', 'both'].includes(wants), panel: ['panel', 'both', 'builds'].includes(wants), tab: ['changes', 'pull'].includes(wants) ? wants : null, at: null, isFolded: asked.has('fold'), side: !asked.has('noside'), snack: null, step: null, refused: false, menu: null };
document.documentElement.dataset.mode = asked.get('mode') ?? 'light';
const chat = CASES[asked.get('case') ?? 'three'];
chat.branches = chat.branches.map((b) => ({ ...b }));
const all = () => chat.branches;
const names = () => [...new Set(all().map(({ name }) => name))];
const of = (name) => all().filter((b) => b.name === name);
const repos = () => [...new Set(all().map(({ repo }) => repo))];
const isTwo = () => repos().length > 1;
const act = (does, arg = '') => `data-do="${does}" data-arg="${esc(arg)}"`;
const isDone = (b) => ['merged', 'closed'].includes(b.pull?.[1]) || b.is === 'gone';
const count = (n, one) => `${n} ${one}${n === 1 ? '' : one === 'branch' ? 'es' : 's'}`;

// ---- One set of words ----
/** What is most worth knowing about a branch, in one short sentence. */
const stateOf = (b) => b.pull?.[1] === 'merged' ? 'Merged, so nothing more goes into it'
  : b.pull?.[1] === 'closed' ? (b.is === 'gone' ? 'Not on this computer any more' : 'Closed, so nothing more goes into it')
  : b.is === 'gone' ? 'Not on this computer any more' : b.is === 'behind' ? 'GitHub has newer commits' : b.is === 'diverged' ? 'Has other commits here than on GitHub'
  : b.push ? `${count(b.push.length, 'commit')} not pushed yet` : b.pull ? '' : 'No pull request yet';
const isTrouble = (b) => !isDone(b) && ['behind', 'diverged'].includes(b.is) || (b.is === 'gone' && b.now);
const short = (pulls) => {
  const known = pulls.filter(Boolean);
  if (known.length < 2) return known.length ? `#${known[0][0]}${known[0][1] === 'unknown' ? '' : ` ${known[0][1]}`}` : '';
  const open = known.filter(([, s]) => s === 'open').length;
  return open ? `${open} open` : known.every(([, s]) => s === 'merged') ? 'all merged' : '';
};
const pl = (text) => (text ? `<span class="pl">${icon('merge')}${text}</span>` : '');
const pullName = ([n, s]) => `Pull request ${n}${s === 'unknown' ? '' : `, ${s}`}`;
/** Cut in the middle, because the end tells branches apart. */
const mid = (name) => `<span class="mid" title="${name}" data-name="${name}">${name}</span>`;

// ---- A: at the message box. Where does my next message go? ----
function chipA() {
  if (!all().length) return '';
  const now = [...new Set(all().filter((b) => b.now).map(({ name }) => name))];
  const first = of(now[0]);
  const isWrong = first.some(isTrouble);
  const about = chat.isSeparate ? '' : isWrong ? '' : first[0].push ? 'not pushed yet' : short(first.map(({ pull }) => pull));
  return `<button type="button" class="chip branchchip" id="chip" aria-haspopup="dialog" aria-expanded="${S.list}" aria-label="Your next message goes on with ${chat.isSeparate ? 'a new branch from main' : now.join(' and ')}. ${about || (isWrong ? stateOf(first[0]) : '')}" ${act('list')}>${icon(isWrong ? 'error' : 'call_split', false, isWrong ? 'trouble' : '')}${chat.isSeparate ? '<span class="bname">New branch, from main</span>' : `<span class="bname">${mid(now[0])}</span>`}${now.length > 1 ? `<span class="more">+${now.length - 1}</span>` : ''}${about ? `<span class="prnow">${about}</span>` : ''}${icon('keyboard_arrow_down')}</button>`;
}
function popA() {
  const can = names().filter((n) => !of(n).every(isDone) || of(n).some((b) => b.now));
  const done = names().length - can.length;
  const off = chat.isBusy ? 'aria-disabled="true"' : '';
  const row = (name) => {
    const them = of(name), isNow = them.some((b) => b.now), one = them.find(isTrouble) ?? them[0];
    const where = isTwo() ? (them.length > 1 ? 'In both repositories' : `Only in ${them[0].repo}`) : '';
    return `<div class="pickrow ${isNow ? 'is-now' : ''}"><button type="button" class="pick" ${isNow ? 'aria-current="true"' : off} ${act('pick', name)}>${icon(isNow ? 'check_circle' : 'call_split', isNow, isNow ? 'nowmark' : '')}<span><b>${name}</b><small>${[isNow && 'Goes on here', where, stateOf(one)].filter(Boolean).join(' · ') || one.last}</small></span></button><span class="pulls">${them.map((b) => (b.pull ? `<button type="button" class="text pullbtn" aria-label="Open pull request ${b.pull[0]}${isTwo() ? ` in ${b.repo}` : ''}, ${b.pull[1]}" ${act('pull', `${b.repo} ${b.name}`)}>${icon('merge')}${isTwo() ? `#${b.pull[0]} ${b.pull[1]}` : pullName(b.pull)}</button>` : '')).join('')}</span></div>`;
  };
  if (S.refused === 'list') return `<section class="branchpop" role="dialog" aria-label="This work needs ${chat.buildsOn}">${refusal()}</section>`;
  return `<section class="branchpop" role="dialog" aria-label="Your next message goes on with"><h3>Your next message goes on with</h3>${chat.problem ? `<p class="bnote">${icon(chat.problem[0])}<span>${chat.problem[1]}</span></p>` : ''}${chat.isBusy ? `<p class="bnote">${icon('sync')}<span>${chat.isBusy}</span></p>` : ''}
    ${chat.isSeparate ? `<div class="pickrow is-now"><button type="button" class="pick" aria-current="true" ${act('none')}>${icon('check_circle', true, 'nowmark')}<span><b>New branch, from main</b><small>Goes on here · You name it when you accept</small></span></button></div>` : ''}${can.map(row).join('')}
    ${chat.isSeparate ? '' : `<div class="pickrow"><button type="button" class="pick" ${off} ${act('separate')}>${icon('add')}<span><b>Start something separate</b><small>A new branch from main, without the work above</small></span></button></div>`}
    ${chat.hasResult ? '<p class="bnote plain">The result that you have not accepted yet goes along, and its tests run again.</p>' : ''}
    <button type="button" class="pick allof" ${act('panel')}>${icon('account_tree')}<span><b>Branches of this chat</b><small>What changed, and all you can do with them${done ? `. ${done} more ${done === 1 ? 'is' : 'are'} finished` : ''}</small></span></button></section>`;
}

// ---- B: in the chat list. All chats at a glance ----
const lineB = (list, pulls) => (list.length ? `<span class="line">${icon('call_split')}${list.length > 1 ? `<span class="many">${list.length} branches</span>` : mid(list[0])}${pl(short(pulls))}</span>` : '');
function openB() {
  const list = names(), isMany = list.length > 1 || (chat.isSeparate && list.length);
  const status = chat.isBusy ? '<small class="working">Working</small>' : '';
  const row = `<div class="chatrow" data-key="chat"><button type="button" class="item lined cur" aria-current="true" ${isMany ? `aria-expanded="${!S.isFolded}"` : ''} ${act('none')}><span class="first"><span class="t">${chat.title}</span>${status}</span>${!isMany || S.isFolded ? lineB(list, all().map(({ pull }) => pull)) : ''}</button>${isMany ? `<button type="button" class="icon foldbtn" aria-label="${S.isFolded ? 'Show' : 'Hide'} the branches of ${chat.title}" ${act('fold')}>${icon(S.isFolded ? 'chevron_right' : 'keyboard_arrow_down')}</button>` : ''}<button type="button" class="icon dots" id="dots" aria-label="More for ${chat.title}" aria-haspopup="menu" ${act('menu')}>${icon('more_horiz')}</button></div>`;
  if (!isMany || S.isFolded) return row;
  const can = list.filter((n) => !of(n).every(isDone) || of(n).some((b) => b.now)), done = list.length - can.length;
  const shown = done > 1 || can.length > 4 ? can.slice(0, 4) : list, rest = list.length - shown.length;
  const sub = (n) => { const them = of(n), isNow = them.some((b) => b.now), one = them.find(isTrouble) ?? them[0]; const said = isTrouble(one) || one.push || !one.pull ? stateOf(one) : ''; return `<button type="button" class="item sub ${isNow ? 'is-now' : ''}" ${act('card', n)} aria-label="${n}${isNow ? ', goes on here' : ''}, ${said || short(them.map(({ pull }) => pull))}">${icon(isTrouble(one) ? 'error' : isNow ? 'check_circle' : 'call_split', isNow && !isTrouble(one), isTrouble(one) ? 'trouble' : isNow ? 'nowmark' : '')}<span class="t">${mid(n)}<span class="line">${isNow && !said ? '<em>Goes on here</em>' : ''}${said ? `<span class="many">${said}</span>` : pl(short(them.map(({ pull }) => pull)))}</span></span></button>`; };
  return `${row}<div class="branchesof" role="group" aria-label="Branches of ${chat.title}">${chat.isSeparate ? `<button type="button" class="item sub is-now" ${act('panel')}>${icon('check_circle', true, 'nowmark')}<span class="t"><span class="mid">New branch, from main</span><span class="line"><em>Goes on here</em></span></span></button>` : ''}${shown.map(sub).join('')}${rest ? `<button type="button" class="item sub rest" ${act('panel')}><span class="t">${rest} more${done === rest ? ', finished' : ''}</span></button>` : ''}</div>`;
}
const otherB = ([title, list, pulls, status]) => `<div class="chatrow"><button type="button" class="item lined" ${act('none')}><span class="first"><span class="t">${title}</span>${status ? `<small class="${status === 'Working' ? 'working' : 'needed'}">${status}</small>` : ''}</span>${lineB(list, pulls)}</button></div>`;

// ---- C: the panel. Everything about each branch, and all you can do ----
function cardC(b) {
  const off = chat.isBusy ? 'aria-disabled="true"' : '', key = `${b.repo} ${b.name}`, isBoth = of(b.name).length > 1;
  const said = [b.is === 'gone' && b.pull?.[1] === 'closed' ? `Not on this computer any more. Pull request ${b.pull[0]} is closed` : stateOf(b) || (b.pull ? (b.pull[1] === 'unknown' ? `Pull request ${b.pull[0]}, state not known` : `Pull request ${b.pull[0]} is open`) : '')][0];
  const canGo = !b.now && !isDone(b);
  const buttons = [
    b.push && `<button type="button" class="filled" ${act('push', key)}>${b.push.length > 1 ? `Push them to pull request ${b.pull[0]}` : `Push it to pull request ${b.pull[0]}`}</button>`,
    b.is === 'behind' && `<button type="button" class="filled" ${off} ${act('newer', key)}>Get the newer commits</button>`,
    canGo && `<button type="button" class="tonal" ${off} ${act('pick', b.name)}>Go on with this</button>`,
    b.pull ? `<button type="button" class="text" ${act('pull', key)}>Pull request ${b.pull[0]}</button>` : b.is !== 'gone' && `<button type="button" class="text" ${chat.problem ? 'aria-disabled="true"' : ''} ${act('none')}>Make a pull request</button>`,
    b.is !== 'gone' && `<button type="button" class="text" ${act('changes', key)}>What changed</button>`,
  ].filter(Boolean).join('');
  return `<li class="node ${b.now ? 'is-now' : ''} ${isDone(b) ? 'is-merged' : ''}"><i class="dot">${b.pull?.[1] === 'merged' ? icon('merge') : ''}</i><section class="bcard" tabindex="-1" id="card-${key.replace(/\W/g, '-')}" aria-label="${b.name}"><div class="btop"><b>${b.name}</b>${b.now ? `<span class="nowtag">${icon('check_circle', true)}Goes on here</span>` : ''}</div><p>${b.last}<span class="dim"> ·</span> <span class="dim at">${b.at}</span></p><p class="nowis">${isTrouble(b) ? icon('error', false, 'trouble') : ''}<span>${said}${b.isOpen ? '. Open in your folder' : ''}${b.now && isTrouble(b) ? '. Accept waits until you have them' : ''}</span></p>${b.is === 'diverged' ? '<p class="dim">Bring them together with <code>git pull</code> on this branch, or go on with another one.</p>' : ''}${b.push ? `<ul class="topush">${b.push.map((t) => `<li>${icon('commit')}${t}</li>`).join('')}</ul>` : ''}<div class="row">${buttons}</div>${canGo && isBoth ? '<p class="dim">Both repositories go on with it.</p>' : ''}</section></li>`;
}
const panelC = () => `<div class="scroll" tabindex="0" role="region" aria-label="Branches of this chat"><div class="col map" tabindex="-1"><div><h2>Branches of this chat</h2><p class="dim">${chat.title}</p></div>${chat.problem ? `<p class="bnote card">${icon(chat.problem[0])}<span>${chat.problem[1]}</span></p>` : ''}${chat.isBusy ? `<p class="bnote card">${icon('sync')}<span>${chat.isBusy}</span></p>` : ''}${S.refused === 'panel' ? refusal() : ''}${repos().map((r) => `<section><p class="trunk">${icon('folder')}<b>${r}</b><span class="dim">from main</span></p><ol>${chat.isSeparate ? `<li class="node is-now"><i class="dot"></i><section class="bcard"><div class="btop"><b>New branch</b><span class="nowtag">${icon('check_circle', true)}Goes on here</span></div><p>Nothing in it yet. You name it when you accept.</p></section></li>` : ''}${all().filter((b) => b.repo === r).map(cardC).join('')}</ol></section>`).join('')}${chat.isSeparate || S.refused === 'panel' ? '' : `<div class="sep"><button type="button" class="tonal" ${chat.isBusy ? 'aria-disabled="true"' : ''} ${act('separate')}>${icon('add')}Start something separate</button><span class="dim">A new branch from main, without the work above</span></div>`}</div></div>`;
const refusal = () => `<section class="card asksep" id="refusal" tabindex="-1" role="alert"><b>This work needs ${chat.buildsOn}</b><p>The result that you have not accepted yet was made on top of that branch, so it cannot go to another one alone. Nothing changed.</p><div class="row"><button type="button" class="filled" ${act('none')}>Accept it into a new branch</button><button type="button" class="text" ${act('stay')}>Leave it here</button></div><p class="dim">The new branch then has the commits of ${chat.buildsOn} too.</p></section>`;

// ---- What a click opens. The app has these views already ----
const pullView = (b) => `<div class="scroll" tabindex="0"><div class="col page source"><div><h2>${b.last}</h2><p class="dim">Pull request ${b.pull[0]} in garden/${b.repo}</p></div><div class="row"><span class="chip flat"><code>${b.name}</code> into <code>main</code></span><span class="chip flat">${{ open: 'Waits for a review', merged: 'Merged', closed: 'Closed', unknown: 'State not known' }[b.pull[1]]}</span></div><div class="row"><button type="button" class="tonal" ${act('none')}>Open on GitHub</button></div><section class="card"><p>${chat.said}</p></section></div></div>`;
const line = (sign, text, n) => `<div class="dl ${sign === '+' ? 'plus' : sign === '-' ? 'minus' : ''}"><i>${n}</i><i>${sign === '-' ? '−' : sign}</i><code>${esc(text)}</code></div>`;
const changesView = (b) => `<div class="scroll" tabindex="0"><div class="col page source"><div><h2>${b.name}</h2><p class="dim">All that this branch changes in main · 1 file</p></div><section class="mdiff"><h4>src/frost/warning.ts</h4>${line(' ', 'export function nightOf(garden: Garden, now: Date) {', 11)}${line('-', '  return startOfNight(now);', 12)}${line('+', '  return startOfNight(now, garden.timeZone);', 12)}${line(' ', '}', 13)}</section></div></div>`;

// ---- The window ----
function chatView() {
  const into = (b) => `<div class="msg accepted"><p>${icon('check_circle', true, 'good')}<span><b>Accepted into ${b.name}</b>${isTwo() ? ` in ${b.repo}` : ''} on this computer.</span></p></div>`;
  const first = CASES_NOW;
  return `<div class="chat"><div class="scroll" tabindex="0" role="region" aria-label="Chat"><div class="col"><div class="turn"><div class="msg user"><div class="bubbles"><div class="bubble">${chat.asked}</div></div></div><div class="msg"><p>${chat.said}</p></div>${first.map(into).join('')}${chat.isBusy ? '<div class="msg user"><div class="bubbles"><div class="bubble">Do the same for the Azores.</div></div></div><div class="msg"><p class="dim">Reading src/frost/warning.ts</p></div>' : ''}${chat.hasResult ? '<section class="card openresult"><h3>Ready for you to look at</h3><p class="dim">2 files · tests passed</p><div class="row end"><button type="button" class="filled" data-do="none">Accept into fix/frost-warning-time</button></div></section>' : ''}${S.step ? `<div class="msg"><p class="dim step">${icon('call_split')}Go on from ${S.step}</p></div>` : ''}</div></div></div>
    <div class="foot">${S.list ? popA() : ''}<section class="composer stacked"><textarea rows="1" aria-label="Reply" placeholder="Reply"></textarea><div class="row"><div class="chips"><button type="button" class="icon" aria-label="Add files" ${act('none')}>${icon('attach_file')}</button>${chipA()}${isTwo() ? `<button type="button" class="chip quiet repositories" aria-label="2 repositories" ${act('none')}>${icon('folder')}<span>2</span></button>` : ''}<button type="button" class="chip quiet mode" aria-label="Accept edits" ${act('none')}>${icon('edit')}<span>Accept edits</span></button><button type="button" class="chip quiet model" ${act('none')}><span>Sonnet 5.6<span class="effort">, Medium</span></span>${icon('keyboard_arrow_down')}</button></div><span class="grow"></span><button type="button" class="send" aria-label="${chat.isBusy ? 'Stop' : 'Send'}" ${act('none')}>${icon(chat.isBusy ? 'stop' : 'arrow_upward', true)}</button></div></section></div></div>`;
}
const CASES_NOW = all().filter((b) => b.now || (chat.isSeparate && b.name === 'fix/frost-warning-time')).map((b) => ({ ...b }));
const tab = (pic, name, isOn, does = 'none') => `<div class="tab" role="tab" aria-selected="${isOn}" tabindex="${isOn ? 0 : -1}" ${act(does)}>${icon(pic, isOn)}<span class="name"><span>${name}</span></span>${isOn ? `<button type="button" class="x" aria-label="Close" ${act(does === 'chat' ? 'none' : 'shut')}>${icon('close')}</button>` : ''}</div>`;
const pane = (tabs, view, place, isFocus) => `<section class="pane ${isFocus ? 'focus' : ''}" style="${place}"><div class="strip"><div class="tabs" role="tablist">${tabs}</div><button type="button" class="icon" aria-label="Open" ${act('none')}>${icon('add')}</button><span class="grow"></span></div></section><div class="content" ${isFocus ? 'data-focus' : ''} style="${place};top:42px"><div class="view">${view}</div></div>`;
function draw(focus) {
  document.body.classList.toggle('noside', !S.side);
  document.getElementById('top').innerHTML = '<span class="lights"><i></i><i></i><i></i></span>';
  document.getElementById('rail').innerHTML = [['inbox', 'Inbox'], ['forum', 'Chats'], ['folder', 'Files'], ['search', 'Search'], ['commit', 'Git'], ['view_kanban', 'Board'], ['schedule', 'Schedules'], ['extension', 'Plugins']].map(([pic, name], i) => `<button type="button" class="${i === 1 && S.side ? 'open' : ''}" aria-label="${name}" ${act(i === 1 ? 'side' : 'none')}>${icon(pic, i === 1)}</button>`).join('') + `<span class="grow"></span><button type="button" aria-label="Settings" ${act('none')}>${icon('settings')}</button>`;
  document.getElementById('side').innerHTML = `<div class="sidehead"><h2>Chats</h2><button type="button" class="tonal" ${act('none')}>${icon('add')}New</button></div><div class="scroll"><section><h3><button type="button" aria-expanded="true" ${act('none')}>${icon('chevron_right')}<span>garden-planner</span></button></h3>${openB()}${(asked.has('many') ? FIFTY : OTHERS).map(otherB).join('')}</section></div>`;
  const b = all().find((x) => `${x.repo} ${x.name}` === S.at) ?? all().find((x) => x.now) ?? all()[0];
  const tabs = [...(S.panel ? [['account_tree', 'Branches', panelC, 'panel']] : []), ...(S.tab ? [S.tab === 'pull' ? ['merge', b.last, () => pullView(b), 'none'] : ['difference', `Changes in ${b.name}`, () => changesView(b), 'none']] : [])];
  const isNarrow = document.getElementById('work').clientWidth < 700;
  const own = (isOn) => tab('forum', chat.title, isOn, 'chat');
  const drawTabs = tabs.map(([pic, name, , does], i) => tab(pic, name, i === tabs.length - 1, does)).join('');
  document.getElementById('work').innerHTML = !tabs.length ? pane(own(true), chatView(), 'inset:0', true) : isNarrow ? pane(own(false) + drawTabs, tabs.at(-1)[2](), 'inset:0', true) : pane(own(true), chatView(), 'left:0;right:50.4%;top:0;bottom:0', false) + pane(drawTabs, tabs.at(-1)[2](), 'left:50.4%;right:0;top:0;bottom:0', true);
  cutNames();
  const dots = document.getElementById('dots')?.getBoundingClientRect();
  document.getElementById('float').innerHTML = (S.snack ? `<div class="snack on" role="status"><span>${S.snack[0]}</span>${S.snack[1] ? `<button type="button" ${act('undo')}>Undo</button>` : ''}</div>` : '') + (S.menu ? `<div class="menu" role="menu" aria-label="Chat: ${chat.title}" style="left:${dots.left}px;top:${dots.bottom + 4}px">${[['account_tree', 'Branches', 'panel'], ['edit', 'Rename', 'none'], ['delete', 'Remove', 'none']].map(([p, t, d]) => `<button type="button" role="menuitem" ${act(d)}>${icon(p)}<span>${t}</span></button>`).join('')}</div>` : '');
  if (focus) document.querySelector(focus)?.focus();
  if (!isPicture) document.getElementById('tour').innerHTML = [['one', 'One branch'], ['three', 'Three'], ['two', 'Two repositories'], ['push', 'To push'], ['states', 'States'], ['locked', 'Agent works'], ['offline', 'No connection'], ['signedout', 'No GitHub'], ['builds', 'Builds on'], ['separate', 'Separate'], ['three&many=1', '50 chats']].map(([c, t]) => `<a href="?case=${c}">${t}</a>`).join('');
}
function cutNames() {
  for (const e of document.querySelectorAll('.mid[data-name]')) {
    const name = e.dataset.name;
    e.textContent = name;
    for (let keep = name.length - 2; e.scrollWidth > e.clientWidth + 0.5 && keep > 8; keep--) e.textContent = `${name.slice(0, Math.ceil(keep / 2))}…${name.slice(-Math.floor(keep / 2))}`;
  }
}
let before = null;
/** All repositories that have this branch move together. One that does not have it stays. */
const goTo = (name) => { for (const b of all()) if (of(name).some(({ repo }) => repo === b.repo)) b.now = b.name === name; };
const DO = {
  none: () => {}, side: () => { S.side = !S.side; },
  list: () => { S.list = !S.list; return S.list ? '.pick[aria-current]' : '#chip'; },
  panel: () => { S.panel = true; S.tab = null; S.list = false; S.menu = null; return '.map'; },
  chat: () => { S.panel = false; S.tab = null; }, shut: () => { if (S.tab) S.tab = null; else S.panel = false; },
  card: (n) => { S.panel = true; S.tab = null; const b = of(n)[0]; return `#card-${`${b.repo} ${b.name}`.replace(/\W/g, '-')}`; },
  fold: () => { S.isFolded = !S.isFolded; return '.foldbtn'; }, menu: () => { S.menu = !S.menu; return S.menu ? '.menu button' : '#dots'; },
  pull: (k) => { S.at = k; S.tab = 'pull'; S.list = false; }, changes: (k) => { S.at = k; S.tab = 'changes'; S.list = false; },
  pick: (n) => {
    if (of(n).some((b) => b.now)) { S.list = false; return '#chip'; }
    if (chat.isBusy) return; if (chat.buildsOn) return DO.separate();
    before = [all().map((b) => b.now), chat.isSeparate, S.step]; goTo(n); chat.isSeparate = false; S.step = n; S.snack = [`Your next message goes on with ${n}`, true]; S.list = false; return '#chip';
  },
  separate: () => {
    if (chat.isBusy) return; if (chat.buildsOn) { S.refused = S.list ? 'list' : 'panel'; return '#refusal'; }
    S.list = false;
    before = [all().map((b) => b.now), chat.isSeparate, S.step]; for (const b of all()) b.now = false; chat.isSeparate = true; S.step = 'main'; S.snack = ['Your next message starts from main', true]; return '#chip';
  },
  stay: () => { const was = S.refused; S.refused = false; if (was === 'panel') return '.map'; return '.pick[aria-current]'; },
  undo: () => { all().forEach((b, i) => { b.now = before[0][i]; }); [, chat.isSeparate, S.step] = before; S.snack = null; return '#chip'; },
  push: (k) => { const b = all().find((x) => `${x.repo} ${x.name}` === k); S.snack = [`Pushed to pull request ${b.pull[0]}`, false]; delete b.push; b.is = 'here'; return `#card-${k.replace(/\W/g, '-')}`; },
  newer: (k) => { const b = all().find((x) => `${x.repo} ${x.name}` === k); b.is = 'here'; S.snack = [`${b.name} has the newer commits now`, false]; return `#card-${k.replace(/\W/g, '-')}`; },
};
document.addEventListener('click', (event) => {
  const hit = event.target.closest('[data-do]');
  if (!hit) { if (!event.target.closest('.branchpop, .menu') && (S.list || S.menu)) { S.list = false; S.refused = false; S.menu = null; draw(); } return; }
  if (hit.getAttribute('aria-disabled')) return;
  draw(DO[hit.dataset.do](hit.dataset.arg));
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (S.list || S.menu)) { const to = S.list ? '#chip' : '#dots'; S.list = false; S.refused = false; S.menu = null; draw(to); return; }
  const isTitle = event.target.matches('.item.cur[aria-expanded]');
  if (isTitle && ((event.key === 'ArrowLeft' && !S.isFolded) || (event.key === 'ArrowRight' && S.isFolded))) { S.isFolded = !S.isFolded; draw('.item.cur'); return; }
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const list = event.target.closest('.branchpop, .menu, #side');
  if (!by || !list) return;
  event.preventDefault();
  const can = [...list.querySelectorAll(list.id === 'side' ? '.item' : list.matches('.menu') ? 'button' : '.pick')];
  can[(can.indexOf(event.target) + by + can.length) % can.length]?.focus();
});
draw();
document.fonts.ready.then(cutNames);
addEventListener('resize', () => draw());
if (wants === 'builds') { S.panel = false; S.list = true; draw(DO.separate() && null); }
if (asked.get('do') === 'switch') { S.list = false; draw(DO.pick('try/frost-map') && null); }
if (asked.has('menu')) { S.menu = true; draw(); }
