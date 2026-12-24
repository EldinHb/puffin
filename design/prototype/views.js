/* Everything that turns state into HTML. No state is changed here. */
const btn = (act, arg, label, cls = '', extra = '') => `<button type="button" class="${cls}" data-act="${act}" data-arg="${esc(arg ?? '')}" ${extra}>${label}</button>`;
const agentMark = (a, on, cls = '') => `<span class="mark s-${AGENTS[a].shape} ${on ? 'on' : ''} ${cls}" aria-hidden="true">${ic(AGENTS[a].icon, true)}</span>`;
const loader = () => '<span class="mark on bare" aria-hidden="true"></span>';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/* ---- Diffs ---- */
function lineDiff(a, b) {
  a = a ? a.replace(/\n$/, '').split('\n') : []; b = b ? b.replace(/\n$/, '').split('\n') : [];
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push([' ', a[i], ++i, ++j]);
    else if (i < a.length && (j >= b.length || L[i + 1][j] >= L[i][j + 1])) out.push(['-', a[i], ++i, null]);
    else out.push(['+', b[j], null, ++j]);
  }
  return out;
}
const count = (d) => [d.filter(l => l[0] === '+').length, d.filter(l => l[0] === '-').length];
const delta = ([p, m]) => `<span class="delta"><b class="plus">+${p}</b> <b class="minus">−${m}</b></span>`.replace(/ ?<b class="(plus|minus)">.0<\/b>/g, '');
function diffFiles(arg) {
  if (arg.startsWith('mine:')) {
    const p = arg.slice(5);
    return changedMine(p).map(path => ({ path, lines: lineDiff(S.head[p][path] || '', S.files[p][path]) }));
  }
  const j = S.jobs[arg];
  return Object.entries(j.files).map(([path, after]) => ({ path, lines: lineDiff((j.before || S.head[j.project])[path] || '', after) }));
}
const changedMine = (p) => Object.keys(S.files[p]).filter(f => S.files[p][f] !== S.head[p][f]);

function code(line, path) {
  if (!/\.(ts|tsx|json|css)$/.test(path)) return esc(line);
  const re = /(\/\/.*$)|("(?:[^"\\]|\\.)*"|`[^`]*`)|\b(import|from|export|const|let|function|return|if|for|new|type|async|await|throw|null|true|false|typeof|keyof|as)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_]\w*)(?=\()/g;
  let out = '', at = 0;
  for (const m of line.matchAll(re)) {
    out += esc(line.slice(at, m.index));
    out += `<i class="${m[1] ? 'c-dim' : m[2] ? 'c-str' : m[3] ? 'c-key' : m[4] ? 'c-num' : 'c-fn'}">${esc(m[0])}</i>`;
    at = m.index + m[0].length;
  }
  return out + esc(line.slice(at));
}

function diffView(arg) {
  const files = diffFiles(arg), j = S.jobs[arg];
  if (!files.length) return `<div class="empty"><h2>No changes</h2><p>Files you edit yourself show up here until you commit them.</p></div>`;
  const sum = files.map(f => count(f.lines)).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
  return `<div class="scroll diff" tabindex="0" aria-label="Changes"><p class="lede">${plural(files.length, 'file')} changed ${delta(sum)} <span class="dim">${j ? (j.before ? 'accepted into main' : 'on ' + j.branch) : 'on main, not committed'}</span></p>
  ${files.map(f => {
    const keep = new Set(); f.lines.forEach((l, i) => { if (l[0] !== ' ') for (let k = i - 3; k <= i + 3; k++) keep.add(k); });
    let rows = '', skipped = 0;
    const flush = () => { if (skipped) rows += `<div class="skip">${plural(skipped, 'line')} the same</div>`; skipped = 0; };
    f.lines.forEach((l, i) => {
      if (!keep.has(i)) { skipped++; return; }
      flush();
      rows += `<div class="ln ${l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}"><span class="no">${l[3] ?? l[2]}</span><span class="sg">${l[0] === '-' ? '−' : l[0]}</span><code>${code(l[1], f.path) || ' '}</code></div>`;
    });
    flush();
    return `<section class="dfile" data-key="${f.path}" data-file="${f.path}"><h3>${esc(f.path)} ${delta(count(f.lines))}</h3><div class="lines"><div>${rows}</div></div></section>`;
  }).join('')}</div>`;
}

/* ---- Chat ---- */
function fold(m, label, body, cls = '') {
  return `<div class="fold ${cls}"><button type="button" data-act="fold" data-arg="${m.id}" aria-expanded="${!!m.open}">${ic('chevron_right')}<span>${label}</span></button>${m.open ? `<div class="fold-body">${body}</div>` : ''}</div>`;
}
const stepList = (steps) => `<ol class="steps">${steps.map(s => `<li>${ic(s.icon)}<div><span>${esc(s.text)}</span>${s.detail ? `<pre>${esc(s.detail)}</pre>` : ''}</div></li>`).join('')}</ol>`;

function message(c, m) {
  const k = `data-key="m${m.id}" data-msg="${m.id}"`;
  const chatArg = c.id + '|' + m.id;
  switch (m.type) {
    case 'user': return `<div class="msg user" ${k}>${btn('rewind', chatArg, ic('history'), 'icon', `aria-label="Rewind to before this message" data-tip="Rewind chat and code to here"`)}<div class="bubble">${m.ref ? `<span class="ref">${ic('ads_click')} ${esc(m.ref)}</span>` : ''}${esc(m.text)}</div></div>`;
    case 'agent': return `<div class="msg agent" ${k}>${m.busy ? `<p class="busy">${loader()}<span>${esc(m.busy)}</span></p>` : ''}${m.text ? `<p>${esc(m.text)}</p>` : ''}${m.steps?.length ? fold(m, m.busy ? plural(m.steps.length, 'step') + ' so far' : `Worked for ${m.took}`, stepList(m.steps)) : ''}${m.pick ? `<div class="row">${m.pick.map(p => btn('say', c.id + '|' + p, esc(p), 'tonal')).join('')}</div>` : ''}</div>`;
    case 'plan': {
      const tasks = `<ol class="plan">${c.tasks.map(t => `<li>${agentMark(t.agent)}<span><b>${esc(t.title)}</b><small>${AGENTS[t.agent].name}</small></span></li>`).join('')}</ol>`;
      const team = Object.entries(m.team).map(([a, app]) => m.state === 'open' ? `<button type="button" class="chip" data-act="swap" data-arg="${chatArg}|${a}" aria-haspopup="menu">${AGENTS[a].name}: ${app}${ic('keyboard_arrow_down')}</button>` : `<span class="chip flat">${AGENTS[a].name}: ${app}</span>`).join('');
      if (m.state !== 'open') return `<div class="msg" ${k}>${fold(m, `You approved the plan: ${c.tasks.length} tasks, ${Object.keys(m.team).length} agents`, tasks + `<div class="row">${team}</div>`)}</div>`;
      return `<section class="card" ${k} aria-label="Plan"><h3>Plan</h3>${tasks}<h3>Team</h3><div class="row">${team}</div><p class="dim">They work in their own copies of the code. Reviewer did not write any of it.</p>
        <div class="row end">${btn('limit', c.id, `Stop at ${c.limit}${ic('keyboard_arrow_down')}`, 'text', 'aria-haspopup="menu"')}${btn('approvePlan', chatArg, 'Approve and start', 'filled')}</div></section>`;
    }
    case 'team': {
      const done = c.tasks.filter(t => t.stage === 3).length, all = done === c.tasks.length;
      const rows = `<ul class="team">${c.tasks.map(t => `<li>${agentMark(t.agent, busyTask(c, t))}<span><b>${esc(t.title)}</b><small>${AGENTS[t.agent].name} · ${esc(t.note)}</small></span>${t.stage === 3 ? ic('check') : ''}</li>`).join('')}</ul>`;
      const talk = btn('talk', c.id, `${ic('groups')}Read what the agents say <span class="n">${c.talk.length}</span>`, 'tonal');
      if (all) return `<div class="msg" ${k}>${fold(m, `The team finished ${c.tasks.length} tasks`, rows + `<div class="row">${talk}</div>`)}</div>`;
      return `<section class="card" ${k} aria-label="Team at work"><h3>${done} of ${c.tasks.length} tasks done</h3><div class="wave" role="progressbar" aria-valuemin="0" aria-valuemax="${c.tasks.length}" aria-valuenow="${done}" aria-label="Tasks done"><i style="width:${Math.max(6, done / c.tasks.length * 100)}%"></i></div>${rows}<div class="row">${talk}</div></section>`;
    }
    case 'question': return m.answer ? `<div class="msg agent" ${k}><p class="dim">${ic('check')} ${esc(m.title)} You chose “${esc(m.answer)}”.</p></div>` :
      `<section class="card ask" ${k} aria-label="Question"><h3>${ic('help')}${esc(m.title)}</h3><p>${esc(m.text)}</p><div class="row">${m.options.map(o => btn('answer', chatArg + '|' + o, esc(o), 'filled')).join('')}</div></section>`;
    case 'limit': return m.state !== 'open' ? `<div class="msg agent" ${k}><p class="dim">${ic('check')} ${m.state === 'more' ? 'You allowed $5 more.' : 'You stopped it here. The work so far is kept.'}</p></div>` :
      `<section class="card ask" ${k} aria-label="Stopped"><h3>${ic('pause_circle')}Stopped at the $5 limit</h3><p>${esc(m.text)}</p><div class="row">${btn('limitMore', chatArg, 'Allow $5 more', 'filled')}${btn('limitStop', chatArg, 'Stop here', 'text')}</div></section>`;
    case 'stopped': return `<div class="msg" ${k}><p class="dim">${ic('pause_circle')} You stopped this.</p><div class="row">${btn('resume', c.id, 'Carry on', 'tonal')}</div></div>`;
    case 'result': return resultCard(c, m, k, chatArg);
    case 'try': return m.done ? '' : `<div class="msg row" ${k}>${m.options.map(o => btn('say', c.id + '|' + o, esc(o), 'tonal')).join('')}</div>`;
  }
}

function resultCard(c, m, k, arg) {
  const j = S.jobs[m.job], files = diffFiles(m.job);
  if (m.state === 'accepted') return `<div class="msg" ${k}><p class="done">${ic('check_circle', true)}<span><b>Accepted into main.</b> Not pushed. <code class="dim">${m.commit}</code></span></p><div class="row">${btn('beside', 'diff:' + m.job, plural(files.length, 'changed file'), 'text')}</div></div>`;
  if (m.state === 'dropped') return `<div class="msg" ${k}><p class="dim">${ic('delete')} You threw these changes away. main is as it was.</p></div>`;
  const tests = TESTS[m.job] || ['43 tests, unchanged'];
  const n = { frost: 43, share: 48 }[m.job] || 43;
  return `<section class="card result" ${k} aria-label="Finished result"><h3>${ic('check_circle', true)}Ready to accept</h3>
    <ul class="files">${files.map(f => `<li>${btn('beside', 'diff:' + m.job + '|' + f.path, `<span class="path">${esc(f.path)}</span>${delta(count(f.lines))}`, 'rowbtn')}</li>`).join('')}</ul>
    ${fold(m, `<b class="ok">${n} tests passed</b>${m.reviewer === 'before' ? ', reviewed before your last change' : m.reviewer ? ', reviewed by another agent' : ''}`, `<ul class="tests">${tests.map(t => `<li>${ic('check')}${esc(t)}</li>`).join('')}</ul>`)}
    ${m.gaps ? `<div class="gaps"><h4>Good to know</h4><ul>${m.gaps.map(g => `<li>${esc(g)}</li>`).join('')}</ul></div>` : ''}
    <div class="row end">${on('browser') ? btn('beside', 'web:' + m.job, `${ic('language')}See it running`, 'text') : ''}${btn('drop', arg, 'Throw away', 'text')}${btn('accept', arg, 'Accept into main', 'filled')}</div></section>`;
}

function composer(c, hero) {
  const busy = isBusy(c);
  const fresh = !c.msgs.length;
  return `<form class="composer" data-chat="${c.id}"><textarea rows="1" data-draft="${c.id}" data-v="${esc(c.draft || '')}" aria-label="Message" placeholder="${fresh ? 'Say what you want to make or fix' : busy ? 'Add something while they work' : 'Reply'}"></textarea>
    <div class="row">${fresh && !c.studio ? btn('pickProject', c.id, `${ic('folder')}${c.project}`, 'chip', 'aria-haspopup="menu" aria-label="Project: ' + c.project + '"') : ''}
    ${fresh ? btn('pickApp', c.id, c.app + ic('keyboard_arrow_down'), 'chip', 'aria-haspopup="menu"') : ''}
    ${btn('limit', c.id, fresh ? `Stop at ${c.limit}` : `${c.spent} of ${c.limit}`, fresh ? 'chip' : 'chip quiet', 'aria-haspopup="menu" data-tip="Spending limit for this chat"')}<span class="grow"></span>
    ${busy ? btn('stop', c.id, ic('stop', true), 'send', 'aria-label="Stop"') : `<button class="send" aria-label="Send">${ic('arrow_upward')}</button>`}</div></form>`;
}

function chatView(id) {
  const c = S.chats[id];
  if (!c.msgs.length) return `<div class="hero"><h1>${c.studio ? 'What should the plugin do?' : 'What should we work on?'}</h1>${composer(c, true)}<p class="dim">${c.studio ? 'You see it take shape next to the chat. It is not installed until you say so.' : S.first ? 'One agent starts on it. Nothing is pushed or posted without your yes.' : S.usedPalette ? '' : 'Command K finds chats, files and commands.'}</p></div>`;
  return `<div class="scroll chat" data-stick="1"><div class="col">${c.msgs.map(m => message(c, m)).join('')}</div></div><div class="foot">${composer(c)}</div>`;
}

function talkView(id) {
  const c = S.chats[id], who = S.talkFilter[id];
  const list = c.talk.filter(t => !who || t.from === who || t.to === who || t.to === 'all');
  const inTeam = [...new Set(c.talk.flatMap(t => [t.from, t.to]))].filter(a => a !== 'all');
  return `<div class="scroll talk" data-stick="1" tabindex="0" aria-label="Agent messages"><div class="col"><p class="dim">You can read along. To say something, write to the lead in the chat.</p>
    <div class="row" role="group" aria-label="Show">${[['', 'Everyone'], ...inTeam.map(a => [a, AGENTS[a].name])].map(([a, n]) => btn('talkFilter', id + '|' + a, n, 'chip', `aria-pressed="${(who || '') === a}"`)).join('')}</div>
    ${list.map((t, i) => `<div class="say" data-key="t-${id}-${c.talk.indexOf(t)}">${agentMark(t.from)}<div><p class="from"><b>${AGENTS[t.from].name}</b> to ${t.to === 'all' ? 'everyone' : AGENTS[t.to].name} <time>${t.at}</time></p><p>${esc(t.text)}</p></div></div>`).join('')}</div></div>`;
}

/* ---- Files, terminal, browser ---- */
function fileView(arg) {
  const [p, path] = splitOnce(arg, ':'), text = S.files[p][path];
  const lines = text.split('\n');
  return `<div class="scroll editor" tabindex="-1"><div class="sheet"><div class="nos" aria-hidden="true">${lines.map((_, i) => `<span data-line="${i + 1}" class="${S.mark === arg + ':' + (i + 1) ? 'hit' : ''}">${i + 1}</span>`).join('')}</div>
    <div class="text"><pre aria-hidden="true">${lines.map((l, i) => `<div class="${S.mark === arg + ':' + (i + 1) ? 'hit' : ''}">${code(l, path) || ' '}</div>`).join('')}</pre><textarea spellcheck="false" wrap="off" data-edit="${esc(arg)}" data-v="${esc(text)}" aria-label="${esc(path)}. Changes are saved as you type."></textarea></div></div></div>`;
}
function termView(id) {
  const t = S.terms[id];
  return `<div class="scroll term" data-stick="1" data-focusin="1"><div class="out">${t.lines.map(l => `<div class="${l[0]}">${l[0] === 'cmd' ? `<b>${t.project} %</b> ` : ''}${esc(l[1])}</div>`).join('')}</div>
    <form data-term="${id}"><label><b>${t.project} %</b><input data-key="i" autocomplete="off" spellcheck="false" aria-label="Command" placeholder="${t.lines.length ? '' : 'Try npm test, git status or ls'}"></label></form></div>`;
}
const PT = { nav: ['Menu', 'nav'], title: ['Page title', 'h1'], frost: ['Frost notice', 'p.frost'], add: ['Add a bed button', 'button.add'], share: ['Share button', 'button.share'], bed1: ['North bed', 'section.bed'], bed2: ['Greenhouse', 'section.bed'], bed3: ['Herb corner', 'section.bed'], who: ['Guest rights', 'select.role'], link: ['Make a link button', 'button.link'], cal: ['Sowing list', 'ul.sowing'] };
function webView(id) {
  const w = S.webs[id];
  const pt = (k) => { const o = S.site[k] || {}; const st = [o.scale && `zoom:${o.scale}`, o.round != null && `border-radius:${o.round}px`, o.bg && `background:${o.bg};color:${o.fg}`, o.hide && 'display:none'].filter(Boolean).join(';'); return `data-pt="${k}" style="${st}" class="pt ${w.sel === k ? 'sel' : ''}" ${w.point ? `role="button" tabindex="0" aria-label="${PT[k][0]}"` : ''}`; };
  const cls = (k, c) => pt(k).replace('class="pt', `class="${c} pt`);
  const hasShare = S.accepted.share || w.job === 'share' || S.chats.share?.jobStarted;
  const link = (path, t) => `<a href="#" data-act="webGo" data-arg="${id}|${path}" ${w.path === path ? 'aria-current="page"' : ''} ${w.point ? 'tabindex="-1"' : ''}>${t}</a>`;
  const bed = (k, n, cells) => `<section ${cls(k, 'bed')}><h2>${n}</h2><div class="cells">${cells.map(c => `<span class="${c}"></span>`).join('')}</div><p>${[...new Set(cells)].map(c => ({ to: 'Tomatoes', be: 'Beans', le: 'Lettuce', ca: 'Carrots', ba: 'Basil' }[c])).join(', ')}</p></section>`;
  const pages = {
    '/beds': `<p ${cls('frost', 'frost')}>Frost tonight. Cover the beans.</p><div class="bar"><h1 ${pt('title')}>My beds</h1><button type="button" ${cls('add', 'sb add')} data-act="webBed" data-arg="${id}">Add a bed</button>${hasShare ? `<button type="button" ${cls('share', 'sb share')} data-act="webGo" data-arg="${id}|/sharing">Share</button>` : ''}</div><div class="beds">${bed('bed1', 'North bed', ['to', 'to', 'be', 'be', 'to', 'to', 'be', 'be'])}${bed('bed2', 'Greenhouse', ['to', 'ba', 'to', 'ba', 'ba', 'to', 'ba', 'to'])}${bed('bed3', 'Herb corner', ['ba', 'ba', 'le', 'le', 'ca', 'ca', 'le', 'le'])}${Array.from({ length: S.siteBeds }, (_, i) => `<section class="bed new"><h2>New bed ${i + 1}</h2><div class="cells">${'<span></span>'.repeat(8)}</div><p>Empty</p></section>`).join('')}</div>`,
    '/calendar': `<div class="bar"><h1 ${pt('title')}>What to sow</h1></div><ul ${cls('cal', 'sowing')}><li><b>This week</b> Lettuce, carrots</li><li><b>Next week</b> Basil, inside</li><li><b>In May</b> Beans, after the last frost</li></ul>`,
    '/sharing': hasShare ? `<div class="bar"><h1 ${pt('title')}>Share this garden</h1></div><div class="sheet2"><label>Guests can <select ${cls('who', 'role')}><option>look</option>${shareAnswer() === 'Only look' ? '' : '<option>look and edit</option>'}</select></label><button type="button" ${cls('link', 'sb link')} data-act="webLink" data-arg="${id}">Make a link</button>${S.siteLink ? `<output>localhost:5173/join/${S.siteLink}</output><p>Works for 7 days.</p>` : ''}</div>` : null,
  };
  const page = pages[w.path] ?? `<div class="bar"><h1>There is no page here</h1></div><p>${link('/beds', 'Go to your beds')}</p>`;
  const job = w.job && S.jobs[w.job] && !S.jobs[w.job].before ? S.jobs[w.job].branch : 'main';
  return `<div class="webbar">${btn('webBack', id, ic('arrow_back'), 'icon', `aria-label="Back" ${w.pos ? '' : 'disabled'}`)}${btn('webNext', id, ic('arrow_forward'), 'icon', `aria-label="Forward" ${w.pos < w.hist.length - 1 ? '' : 'disabled'}`)}${btn('webReload', id, ic('refresh'), 'icon', 'aria-label="Load again"')}
      <form data-web="${id}"><input aria-label="Address" spellcheck="false" data-addr="${id}" data-v="${esc(w.typed ?? 'localhost:5173' + w.path)}"><span class="dim" title="The code you are looking at">${job}</span></form>
      ${btn('point', id, `${ic('ads_click')}<span>Point</span>`, 'toggle', `aria-pressed="${w.point}" data-tip="Point at something to change it"`)}</div>
    <div class="webbody ${w.point ? 'pointing' : ''}" data-web="${id}"><div class="site scroll" data-key="${w.path}-${w.n}"><header ${pt('nav')}><b>Garden planner</b><span>${link('/beds', 'Beds')}${link('/calendar', 'Calendar')}${hasShare ? link('/sharing', 'Sharing') : ''}</span></header><div class="site-main">${page}</div></div>
      ${w.point && !w.sel ? `<p class="hint">Click what you want to change. Escape stops.</p>` : ''}
      ${w.sel ? `<form class="pin" data-pin="${id}"><p><b>${PT[w.sel][0]}</b><code>${PT[w.sel][1]}</code></p><input aria-label="What should change?" placeholder="What should change?" autocomplete="off"><div class="row">${['Make it bigger', 'Rounder corners', 'Make it blue'].map(x => btn('pinSay', id + '|' + x, x, 'chip')).join('')}</div><p class="dim">Goes to “${esc(S.chats[pointChat(id)]?.title || 'a new chat')}”</p></form>` : ''}
    </div>`;
}

/* ---- Board ---- */
/* Accepted work stays on the board for a week. */
const onBoard = (c) => c.tasks.filter(t => !(t.days > 7));
function boardView(p) {
  const f = S.boardFilter[p];
  const chats = S.order.map(i => S.chats[i]).filter(c => c.project === p && onBoard(c).length && (!f || c.id === f));
  if (!chats.length) return `<div class="empty"><h2>No tasks yet</h2><p>Tasks appear here when an agent starts on something you asked for in a chat. Accepted work stays for a week.</p></div>`;
  const cards = chats.flatMap(c => onBoard(c).map(t => ({ c, t })));
  return `<div class="scroll board">${STAGES.map((s, i) => {
    const list = cards.filter(x => x.t.stage === i);
    return `<section data-key="col${i}"><h3>${s} <span class="n">${list.length}</span></h3>${list.map(({ c, t }) => {
      const need = needOfTask(c, t);
      return `<button type="button" class="tcard ${need ? 'need' : ''}" data-key="${t.id}" data-act="beside" data-arg="chat:${c.id}"><b>${esc(t.title)}</b><span class="dim">${esc(c.title)}</span><span class="who">${agentMark(t.agent, busyTask(c, t))}<span>${need ? `<b>${ic({ 'Ready to accept': 'check_circle', 'Stopped at its limit': 'pause_circle', 'Approve the plan first': 'rule' }[need] || 'help')}${need}</b>` : esc(t.note)}</span></span></button>`;
    }).join('') || '<p class="dim none">Nothing here</p>'}</section>`;
  }).join('')}</div>`;
}

/* ---- Schedules, plugins, settings ---- */
const field = (label, body, hint) => `<div class="field"><span class="lab">${label}</span><div>${body}${hint ? `<p class="dim">${hint}</p>` : ''}</div></div>`;
const sw = (act, arg, onn, label) => `<button type="button" role="switch" class="switch" aria-checked="${onn}" aria-label="${esc(label)}" data-act="${act}" data-arg="${arg}"><i>${onn ? ic('check') : ''}</i></button>`;
const seg = (act, arg, opts, cur, label) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([v, t]) => btn(act, arg + v, t, '', `aria-pressed="${v === cur}"`)).join('')}</div>`;

function schedView(id) {
  const s = S.schedules.find(x => x.id === id);
  if (!s) return '<div class="empty"><h2>This schedule was deleted</h2></div>';
  return `<div class="scroll"><div class="col page"><div class="pagehead"><h2>${esc(s.title || 'New schedule')}</h2>${sw('schedOn', id, s.on, 'On')}</div><p class="dim">${s.on ? 'Next run: ' + nextRun(s) : 'Off. It will not run.'}</p>
    ${field('Name', `<input data-sched="${id}|title" data-v="${esc(s.title)}" aria-label="Name" placeholder="Short name">`)}
    ${field('What to do', `<textarea rows="3" data-sched="${id}|text" data-v="${esc(s.text)}" aria-label="What to do" placeholder="Write it as you would in a chat"></textarea>`)}
    ${field('When', seg('schedEvery', id + '|', [['Day', 'Every day'], ['Weekday', 'Weekdays'], ['Week', 'Mondays']], s.every, 'When') + `<input type="time" data-sched="${id}|time" data-v="${s.time}" aria-label="Time">`)}
    ${field('Project', `<b class="plain">${s.project}</b>`)}
    ${field('Limit', btn('schedLimit', id, `Stop at ${s.limit}${ic('keyboard_arrow_down')}`, 'chip', 'aria-haspopup="menu"'), 'Per run. Results wait for you. Nothing is accepted or pushed by itself.')}
    <h3>Last runs</h3>${s.runs.length ? `<ul class="plainlist">${s.runs.map(r => `<li><span>${r[0]}</span><span>${r[1]}</span></li>`).join('')}</ul>` : '<p class="dim">It has not run yet.</p>'}
    <div class="row">${btn('schedDelete', id, `${ic('delete')}Delete schedule`, 'text')}</div></div></div>`;
}

function pluginView(id) {
  const p = S.plugins.find(x => x.id === id);
  if (!p) return '<div class="empty"><h2>This plugin was removed</h2></div>';
  const canOff = p.on ? 'On' : 'Off';
  return `<div class="scroll"><div class="col page"><div class="pagehead"><span class="tile">${ic(p.icon)}</span><h2>${esc(p.name)}</h2>${sw('plug', id, p.on, p.name + ' on or off')}</div><p>${esc(p.about)}</p><p class="dim">${canOff === 'On' ? 'Turn it off and it disappears from the window.' : 'Off. It leaves nothing on screen and runs nothing.'}</p>
    <h3>${LEVELS[p.level][0]}</h3><p class="dim">${LEVELS[p.level][1]}</p><ul class="can">${p.can.map(x => `<li>${ic('check')}${esc(x)}</li>`).join('')}</ul>
    <h3>Versions</h3><ul class="plainlist">${p.versions.map((v, i) => `<li><span>${v}</span><span>${v === (p.current || p.versions[0]) ? '<b>In use</b>' : btn('rollback', id + '|' + v, 'Use this version', 'text')}</span></li>`).join('')}</ul>
    ${p.builtin ? '<p class="dim">Comes with the app.</p>' : `<div class="row">${p.made ? btn('open', 'chat:studio', `${ic('edit')}Change it`, 'tonal') : ''}${btn('unplug', id, `${ic('delete')}Remove`, 'text')}</div>`}</div></div>`;
}

/* The example plugin, drawn both in the preview and, once installed, as a real panel. */
const SIZES = [['a41', 171], ['0c9', 174], ['7be', 182], ['e12', 181], ['55d', 214], ['b08', 196], ['9fa', 188], ['3f2', 190]];
function bundlePanel(v, stage = 3) {
  if (!stage) return `<div class="empty small">${loader()}<p>Setting up the panel</p></div>`;
  const max = 240, last = SIZES.at(-1)[1];
  const X = (i) => 4 + i * 92 / 7.4, Y = (n) => 100 - n / max * 100;
  return `<div class="bundle"><p class="big">${last} kB</p><p class="dim">App size after the last commit, 2 kB more than before</p>
    <div class="plot" role="img" aria-label="App size for the last eight commits: ${SIZES.map(s => s[1] + ' kB').join(', ')}">
    ${v.line ? `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points="${SIZES.map((s, i) => (6.25 + i * 12.5) + ',' + Y(s[1])).join(' ')}"/></svg>` : ''}
    ${SIZES.map(([id, n], i) => { const over = v.mark && n > 200; return `<div class="bar ${over ? 'over' : ''} ${i === 7 ? 'last' : ''} ${v.line ? 'dot' : ''}"><span class="val">${stage > 1 && (i === 7 || over || n === 214) ? (over ? '! ' : '') + n : ''}</span><i style="height:${n / max * 100}%"></i><span class="lab">${stage > 1 ? id : ''}</span></div>`; }).join('')}</div>${v.mark ? '<p class="dim">Marked with “!”: above 200 kB</p>' : ''}</div>`;
}
function previewView() {
  const d = S.draftPlugin, inst = S.plugins.find(p => p.id === 'bundle');
  const same = inst && inst.config && JSON.stringify(inst.config[inst.versions[0]]) === JSON.stringify(d.v);
  return `<div class="preview"><div class="prevbar"><span>${ic('visibility')} Live preview</span><span class="dim">${LEVELS.panel[0]}</span></div><div class="stage" data-key="st"><div class="frame"><h3>App size</h3>${bundlePanel(d.v, d.stage)}</div></div>
    <div class="prevfoot"><p class="dim">${d.stage < 3 ? 'Still being made' : same ? `Version ${inst.versions[0]} is installed` : inst ? `Version ${inst.versions[0]} is installed. This is newer.` : 'Not installed'}</p>${same ? btn('open', 'plugin:bundle', 'Show plugin', 'tonal') : btn('install', '', inst ? 'Review and update' : 'Review and install', 'filled', d.stage < 3 ? 'disabled' : '')}</div></div>`;
}

function settingsView(id) {
  const t = S.theme;
  if (id === 'look') return `<div class="scroll"><div class="col page"><h2>Appearance</h2>
    ${field('Mode', seg('mode', '', [['light', ic('light_mode') + 'Light'], ['dark', ic('dark_mode') + 'Dark'], ['system', ic('contrast') + 'System']], t.mode, 'Mode'))}
    ${field('Colour', `<div class="swatches" role="group" aria-label="Colour">${SEEDS.map(([n, h]) => `<button type="button" class="swatch" data-act="seed" data-arg="${h}" aria-pressed="${t.seed === h}" aria-label="${n}" data-tip="${n}" style="--sw:${h}">${t.seed === h ? ic('check') : ''}</button>`).join('')}</div>
      <label class="hue"><span>Any colour</span><input type="range" min="0" max="359" data-hue="1" data-v="${Math.round(MCU.Hct.fromInt(MCU.argbFromHex(t.seed)).hue)}" aria-label="Any colour"></label>
      <label class="tonal filebtn">${ic('image')}Take it from an image<input type="file" accept="image/*" data-image="1"></label>`, 'One colour sets every colour in the app.')}
    ${field('Theme', `<div class="themes" role="group" aria-label="Theme">${Object.entries(THEMES).filter(([k]) => k === 'standard' || on('ledger')).map(([k, v]) => `<button type="button" class="theme th-${k}" data-act="theme" data-arg="${k}" aria-pressed="${t.name === k}"><span class="sample"><b>Aa</b><i></i><i></i><i></i></span><span><b>${v.name}</b><small>${v.about}</small></span></button>`).join('')}</div>`, 'A theme can change shape, type, spacing, motion and icons too. Approval windows always look the same.')}
    <h3>How it looks</h3><div class="demo"><section class="card"><h3>${ic('check_circle', true)}Ready to accept</h3><div class="lines"><div><div class="ln del"><span class="sg">−</span><code>${code('  const today = now.toISOString()', 'x.ts')}</code></div><div class="ln add"><span class="sg">+</span><code>${code('  const today = dayIn(timeZone, now)', 'x.ts')}</code></div></div></div><p class="row marks">${['lead', 'backend', 'interface', 'reviewer'].map(a => agentMark(a, a === 'backend')).join('')}<span class="dim">Agents, one at work</span></p></section></div></div></div>`;
  if (id === 'agents') return `<div class="scroll"><div class="col page"><h2>Agents</h2><p class="dim">Which agent starts a new chat, and when it has to stop.</p>
    ${field('Start with', `<div class="radios" role="radiogroup" aria-label="Start with">${APPS.map(a => `<button type="button" role="radio" aria-checked="${S.defaults.app === a}" data-act="defApp" data-arg="${a}"><i></i><span><b>${a}</b><small>Signed in on this computer</small></span></button>`).join('')}</div>`)}
    ${field('Limit', btn('defLimit', '', `Stop at ${S.defaults.limit}${ic('keyboard_arrow_down')}`, 'chip', 'aria-haspopup="menu"'), 'For each new chat. You can change it in the chat.')}</div></div>`;
  return `<div class="scroll"><div class="col page"><h2>Keyboard</h2><table class="keys"><tbody>${KEYS.map(([a, b]) => b === '' || b.endsWith(':') ? `<tr class="sub"><th colspan="2">${a}${b ? `. <span>${b}</span>` : ''}</th></tr>` : `<tr><td>${a}</td><td><kbd>${b}</kbd></td></tr>`).join('')}</tbody></table></div></div>`;
}

/* ---- Kinds of tabs ---- */
const KINDS = {
  chat: { icon: 'forum', title: a => S.chats[a].title, view: chatView },
  talk: { icon: 'groups', title: a => 'Agents: ' + S.chats[a].title, view: talkView },
  diff: { icon: 'difference', title: a => a.startsWith('mine:') ? 'My changes' : 'Changes: ' + (S.jobs[a].title), view: diffView },
  file: { icon: 'description', title: a => a.split('/').pop().split(':').pop(), view: fileView },
  term: { icon: 'terminal', title: a => a === '1' ? 'Terminal' : 'Terminal ' + a, view: a => termView(a) },
  web: { icon: 'language', title: a => 'Garden planner', view: a => webView(a), plugin: 'browser' },
  board: { icon: 'view_kanban', title: a => 'Board', view: boardView, plugin: 'board' },
  sched: { icon: 'schedule', title: a => S.schedules.find(s => s.id === a)?.title || 'New schedule', view: schedView, plugin: 'schedules' },
  plugin: { icon: 'extension', title: a => S.plugins.find(p => p.id === a)?.name || 'Plugin', view: pluginView },
  preview: { icon: 'visibility', title: () => 'Preview: App size', view: previewView },
  panel: { icon: 'bar_chart', title: () => 'App size', view: () => { const p = S.plugins.find(x => x.id === 'bundle'); return `<div class="scroll"><div class="col page">${bundlePanel(p.config[p.current || p.versions[0]])}</div></div>`; }, plugin: 'bundle' },
  settings: { icon: 'settings', title: a => ({ look: 'Appearance', agents: 'Agents', keys: 'Keyboard' }[a]), view: settingsView },
};
const splitOnce = (s, ch) => { const i = s.indexOf(ch); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
const kindOf = (tid) => KINDS[splitOnce(tid, ':')[0]];
const argOf = (tid) => splitOnce(tid, ':')[1];
const titleOf = (tid) => kindOf(tid).title(argOf(tid));

/* ---- Rail and sidebar ---- */
const CATS = [
  { id: 'chats', name: 'Projects and chats', icon: 'forum' },
  { id: 'files', name: 'Files', icon: 'folder', plugin: 'files' },
  { id: 'search', name: 'Search', icon: 'search', plugin: 'search' },
  { id: 'git', name: 'Git', icon: 'account_tree', plugin: 'git' },
  { id: 'board', name: 'Board', icon: 'view_kanban', plugin: 'board' },
  { id: 'schedules', name: 'Schedules', icon: 'schedule', plugin: 'schedules' },
  { id: 'plugins', name: 'Plugins', icon: 'extension' },
  { id: 'settings', name: 'Settings', icon: 'settings', end: true },
];
function railView() {
  const n = needs().length;
  return CATS.filter(c => !c.plugin || on(c.plugin)).map(c => {
    const cur = S.cat === c.id, open = cur && S.side;
    return `${c.end ? '<span class="grow" data-key="gap"></span>' : ''}<button type="button" data-key="${c.id}" data-act="cat" data-arg="${c.id}" aria-expanded="${open}" class="${open ? 'open' : cur ? 'was' : ''}" aria-label="${c.name}${c.id === 'chats' && n ? `, ${n} waiting for you` : ''}" data-tip="${c.name}" tabindex="${cur ? 0 : -1}">${ic(c.icon, open)}${c.id === 'chats' && n ? `<span class="badge" aria-hidden="true">${n}</span>` : ''}</button>`;
  }).join('');
}

const NEED = { question: ['help', 'Question'], plan: ['rule', 'Approve the plan'], result: ['check_circle', 'Ready to accept'], limit: ['pause_circle', 'Stopped at its limit'] };
const item = (tab, icon, title, sub, extra = '') => `<button type="button" class="item ${Panes.focused()?.active === tab ? 'cur' : ''}" data-key="${esc(tab)}" data-act="open" data-arg="${esc(tab)}" ${extra}>${icon}<span class="t">${esc(title)}</span>${sub ? `<small>${sub}</small>` : ''}</button>`;
const projectHead = (title) => `<h2>${title}</h2>${btn('project', '', `${S.project}${ic('keyboard_arrow_down')}`, 'projbtn', 'aria-haspopup="menu" aria-label="Project: ' + S.project + '"')}`;

function sideView() {
  const p = S.project;
  switch (S.cat) {
    case 'chats': {
      const list = needs();
      return `<div class="sidehead"><h2>Chats</h2>${btn('newChat', '', `${ic('add')}New`, 'tonal', 'aria-label="New chat"')}</div><div class="scroll">
        ${list.length ? `<section class="needs" data-key="needs" aria-label="Needs you"><h3>Needs you</h3>${list.map(n => `<button type="button" class="item two" data-key="n${n.c.id}-${n.m.id}" data-act="need" data-arg="${n.c.id}|${n.m.id}">${ic(NEED[n.m.type][0])}<span class="t"><b>${n.m.type === 'question' ? esc(n.m.title) : NEED[n.m.type][1]}</b><small>${esc(n.c.title)}</small></span></button>`).join('')}</section>` : ''}
        ${S.projects.map(pr => { const cs = S.order.map(i => S.chats[i]).filter(c => c.project === pr && c.msgs.length && !c.studio); return `<section data-key="p-${pr}"><h3><button type="button" data-act="twist" data-arg="${pr}" aria-expanded="${!S.shut[pr]}">${ic('chevron_right')}${pr}</button></h3>${S.shut[pr] ? '' : cs.map(c => item('chat:' + c.id, '', c.title, isBusy(c) ? '<span class="working">Working</span>' : '')).join('') || '<p class="dim pad">No chats yet</p>'}</section>`; }).join('')}</div>`;
    }
    case 'files': {
      const tree = {}; Object.keys(S.files[p]).sort().forEach(f => { let t = tree; const parts = f.split('/'); parts.forEach((x, i) => { t = i === parts.length - 1 ? (t[x] = f) : (t[x] ??= {}); }); });
      const walk = (t, at, d) => Object.entries(t).sort((a, b) => (typeof a[1] === 'string') - (typeof b[1] === 'string') || a[0].localeCompare(b[0])).map(([n, v]) => typeof v === 'string' ? item(`file:${p}:${v}`, '', n, S.files[p][v] !== S.head[p][v] ? 'Edited' : '', `style="--d:${d}"`) : `<button type="button" class="item dir" style="--d:${d}" data-key="d${at + n}" data-act="twist" data-arg="${p}/${at + n}" aria-expanded="${!S.shut[p + '/' + at + n]}">${ic('chevron_right')}<span class="t">${n}</span></button>${S.shut[p + '/' + at + n] ? '' : walk(v, at + n + '/', d + 1)}`).join('');
      return `<div class="sidehead">${projectHead('Files')}</div><div class="scroll tree">${walk(tree, '', 0)}</div>`;
    }
    case 'search': {
      const q = S.q.trim().toLowerCase(); let hits = 0;
      const res = q.length < 2 ? '' : Object.entries(S.files[p]).map(([f, text]) => { const ls = text.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => l.toLowerCase().includes(q)); hits += ls.length; return ls.length ? `<section data-key="${f}"><h3>${f}</h3>${ls.map(([n, l]) => { const at = l.toLowerCase().indexOf(q), from = Math.max(0, at - 14); return `<button type="button" class="item hitrow" data-act="hit" data-arg="${esc(p + ':' + f + ':' + n)}"><small>${n}</small><span class="t"><code>${from ? '…' : ''}${esc(l.slice(from, at).trimStart())}<mark>${esc(l.slice(at, at + q.length))}</mark>${esc(l.slice(at + q.length))}</code></span></button>`; }).join('')}</section>` : ''; }).join('');
      return `<div class="sidehead">${projectHead('Search')}</div><div class="pad"><input type="search" data-search="1" data-key="q" data-v="${esc(S.q)}" aria-label="Search in files" placeholder="Text in files"></div><p class="dim pad" role="status">${q.length < 2 ? 'Type two letters or more.' : hits ? plural(hits, 'match').replace('matchs', 'matches') : 'Nothing found.'}</p><div class="scroll">${res}</div>`;
    }
    case 'git': {
      const mine = changedMine(p), log = S.commits[p], ahead = log.filter(c => !c.pushed).length;
      return `<div class="sidehead">${projectHead('Git')}</div><div class="scroll"><section data-key="mine"><h3>Your changes on main</h3>${mine.length ? mine.map(f => `<button type="button" class="item" data-act="open" data-arg="diff:mine:${p}|${f}"><span class="t">${f}</span>${delta(count(lineDiff(S.head[p][f] || '', S.files[p][f])))}</button>`).join('') + `<form class="commit" data-commit="${p}"><input aria-label="What did you change?" placeholder="What did you change?" data-draftcommit="${p}" data-v="${esc(S.commitDraft[p] || '')}"><button class="filled">Commit</button></form>` : '<p class="dim pad">Nothing to commit. Work by agents arrives here when you accept it in its chat.</p>'}</section>
        <section data-key="log"><h3>Commits</h3>${ahead ? `<div class="pad">${btn('push', p, `${ic('upload')}Push ${plural(ahead, 'commit')}`, 'tonal')}</div>` : ''}<ul class="log">${log.map(c => `<li data-key="${c.id}"><span class="dot ${c.pushed ? '' : 'new'}"></span><span><b>${esc(c.msg)}</b><small>${c.id} · ${c.when}${c.pushed ? '' : ' · not pushed'}</small></span></li>`).join('')}</ul></section></div>`;
    }
    case 'board': {
      const cs = S.order.map(i => S.chats[i]).filter(c => c.project === p && onBoard(c).length), f = S.boardFilter[p] || '';
      const row = (id, t, n) => `<button type="button" class="item ${f === id && Panes.focused()?.active === 'board:' + p ? 'cur' : ''}" data-act="boardPick" data-arg="${p}|${id}"><span class="t">${esc(t)}</span><small>${n}</small></button>`;
      return `<div class="sidehead">${projectHead('Board')}</div><div class="scroll">${row('', 'All tasks', cs.reduce((a, c) => a + onBoard(c).length, 0))}<section><h3>From one chat</h3>${cs.map(c => row(c.id, c.title, onBoard(c).length)).join('') || '<p class="dim pad">No tasks yet</p>'}</section></div>`;
    }
    case 'schedules': return `<div class="sidehead"><h2>Schedules</h2>${btn('schedNew', '', `${ic('add')}New`, 'tonal', 'aria-label="New schedule"')}</div><div class="scroll">${S.schedules.map(s => item('sched:' + s.id, '', s.title || 'New schedule', s.on ? nextRun(s) : 'Off')).join('') || '<p class="dim pad">A schedule starts a chat at a set time.</p>'}</div>`;
    case 'plugins': {
      const mine = S.plugins.filter(x => !x.builtin), built = S.plugins.filter(x => x.builtin);
      const row = x => item('plugin:' + x.id, ic(x.icon), x.name, x.on ? '' : 'Off');
      return `<div class="sidehead"><h2>Plugins</h2>${btn('studio', '', `${ic('add')}Make one`, 'tonal')}</div><div class="scroll">${S.chats.studio?.msgs.length ? `<section data-key="making"><h3>Plugin Studio</h3>${item('chat:studio', ic('edit'), S.chats.studio.title, isBusy(S.chats.studio) ? 'Working' : '')}</section>` : ''}<section data-key="added"><h3>Added</h3>${mine.map(row).join('')}</section><section data-key="built"><h3>Comes with ${PRODUCT}</h3>${built.map(row).join('')}</section></div>`;
    }
    case 'settings': return `<div class="sidehead"><h2>Settings</h2></div><div class="scroll">${item('settings:look', ic('palette'), 'Appearance')}${item('settings:agents', ic('smart_toy'), 'Agents')}${item('settings:keys', ic('keyboard'), 'Keyboard')}</div>`;
  }
}
