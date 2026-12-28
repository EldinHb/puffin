// A throwaway sketch, to click through. Not production code.
const mark = ({ shape, pic }, isOn) => `<span class="mark mark-${shape} ${isOn ? 'on' : ''}" aria-hidden="true">${icon(pic, { filled: true })}</span>`;
const of = (id) => S.people.find((p) => p.id === id);
const whoDoes = (task) => of(S.swap[task] ?? task);
/** One that you put beside its like is a second one, and is called that everywhere. */
const nameIn = (task) => { const p = whoDoes(task), same = ['designer', 'backend', 'frontend', 'tester', 'reviewer'].filter((t) => whoDoes(t) === p); const own = same.find((t) => t === p.id) ?? same[0]; const at = [own, ...same.filter((t) => t !== own)].indexOf(task); return at ? `${p.name} ${at + 1}` : p.name; };
const chip = (text, does, arg, label) => `<button type="button" class="chip" aria-haspopup="menu" ${label ? `aria-label="${esc(label)}"` : ''} data-key="${does}-${arg ?? ''}" ${attrs(does, arg)}><span>${esc(text)}</span>${icon('keyboard_arrow_down')}</button>`;
const WHEN = { alone: ['Alone', 'Your agent does everything itself. It only brings in a specialist when you ask.'], ask: ['Ask me first', 'A specialist may check something at any time, such as a designer who reads a screen. Before several agents start changing files, you see a plan and say yes or no.'], self: ['By itself', 'The same, but they start without your yes. You can stop them. You still approve commands and accept the result.'] };
const LINE = 'Share a garden with a neighbour';

// ---- The page ----
const about = (p) => `Uses ${p.agent === ALIKE ? 'the same agent as your chat' : p.agent === OTHER ? 'a different agent than the one that wrote the code' : p.agent} · ${{ 'Strongest model': 'strongest model', 'Everyday model': 'everyday model' }[p.model] ?? p.model}, ${p.effort.toLowerCase()} effort · ${p.writes ? 'can change files' : 'cannot change files'}`;
const labelled = (label, html) => `<div class="labelled"><span>${label}</span>${html}</div>`;
function form(p) {
  const d = S.draft;
  return `<form class="promptform" data-form="person" aria-label="${p ? `Edit ${esc(p.name)}` : 'New specialist'}">
    <label><span>Name</span><input class="input" maxlength="40" data-field="name" value="${esc(d.name)}"></label>
    <label><span>Good at</span><input class="input" maxlength="120" data-field="line" value="${esc(d.line)}"><small class="dim">Your agent chooses by this line.</small></label>
    <label><span>Instructions</span><textarea class="input" maxlength="4000" rows="8" data-field="text">${esc(d.text)}</textarea></label>
    <div class="setting check"><span>May change files<small class="dim">${d.writes ? 'In a copy of its own. You accept the work as always.' : 'It only reads, and says what it finds.'}</small></span>${toggle(d.writes, 'May change files', 'd-writes')}</div>
    <div class="row choices">${labelled('Agent', chip(d.agent, 'd-agent', undefined, `Agent: ${d.agent}`))}${labelled('Model', chip(d.model, 'd-model', undefined, `Model: ${d.model}`))}${labelled('Effort', chip(d.effort, 'd-effort', undefined, `Effort: ${d.effort}`))}${labelled('Available in', chip(d.project ?? 'All projects', 'd-project', undefined, `Available in: ${d.project ?? 'All projects'}`))}</div>
    ${S.problem ? `<p class="dim" role="alert">${icon('error')} ${S.problem}</p>` : ''}
    <div class="row">${p ? button('text', 'Copy', 'copy', p.id) : ''}${p && p.isOurs && p.isChanged ? button('text', 'Reset', 'reset', p.id) : ''}${p && !p.isOurs ? button('text', 'Remove', 'remove', p.id) : ''}<span class="grow"></span>${button('text', 'Cancel', 'cancel')}<button class="filled">Save</button></div></form>`;
}
function page() {
  const row = (p) => S.edit === p.id ? `<li>${form(p)}</li>` : `<li class="prompt person ${p.isOn ? '' : 'off'}">${mark(p)}<div><b>${esc(p.name)}</b><small>${esc(p.line)}</small><small class="dim">${about(p)}${p.isChanged ? ' · Changed by you' : ''}${p.project ? ` · Only in ${p.project}` : ''}</small>${S.noCodex && p.agent === 'Codex' ? '<small>Codex is not signed in. Until then it uses the same agent as your chat.</small>' : ''}</div><div class="row"><button type="button" class="text" data-key="edit-${p.id}" aria-label="Edit ${esc(p.name)}" ${attrs('edit', p.id)}>Edit</button>${toggle(p.isOn, p.name, 'switch', p.id)}</div></li>`;
  const p = S.plugin;
  return col(`<div class="prompts"><h2>Specialists</h2><p class="dim">Agents that are good at one thing. Your agent brings them in when that helps, and stays the only one that speaks to you.</p>
    <section class="when" aria-label="When may your agent bring in specialists?"><b>When may your agent bring in specialists?</b>${seg('When may your agent bring in specialists?', 'when', S.when, Object.entries(WHEN).map(([id, [name]]) => [id, name]))}<p class="dim">${WHEN[S.when][1]}${S.when === 'self' ? ' There is no spending limit unless you set one for the chat.' : ''} This is how new chats start.</p></section>
    ${S.people.some(({ isOn }) => isOn) || p.isOn ? '' : `<p class="dim">${icon('error')} Your agent has nobody to bring in, so it works alone.</p>`}
    <ul>${S.people.map(row).join('')}</ul>
    ${S.edit === 'new' ? form() : `<button type="button" class="tonal" data-key="edit-new" ${attrs('edit', 'new')}>${icon('add')}New specialist</button>`}
    <h3>From plugins</h3><ul><li class="prompt person whole ${p.isOn ? '' : 'off'}">${mark(p)}<div><b>${p.name}</b><small>${p.line}</small><small>${esc(p.text)}</small><small class="dim">Strongest model · cannot change files · From the plugin Plant guide</small></div><div class="row"><button type="button" class="text" aria-label="Copy ${p.name}" ${attrs('copy-plugin')}>Copy</button>${toggle(p.isOn, p.name, 'switch', 'plugin')}</div></li></ul></div>`, 'wide-not');
}

// ---- The chat ----
function planCard() {
  const row = ([title, id, why, text]) => {
    const p = whoDoes(id), m = S.plan[id];
    const isReview = id === 'reviewer', isOff = isReview && !S.withReview;
    const key = `t-${id}`;
    const same = isReview && S.noCodex;
    return `<li class="planrow ${isOff ? 'off' : ''}"><button type="button" class="task" aria-expanded="${S.open.has(key)}" data-key="${key}" ${attrs('fold', key)}>${mark(p)}<span><b>${title}</b><small>${isOff ? 'Nobody looks at it but you' : `${nameIn(id)}: ${S.swap[id] ? 'you chose this one' : same ? 'reads what others built' : why}`}</small></span></button>
      ${isOff ? '' : chip(`${m.agent === 'Claude Code' ? '' : `${m.agent}, `}${m.model}, ${m.effort}`, 'pick', id, `${nameIn(id)}: ${m.agent}, ${m.model}, ${m.effort}. Change`)}${isReview ? toggle(S.withReview, 'Review the work', 'review') : ''}
      ${same && !isOff ? `<p class="dim warn sub-says">${icon('error')}Codex is not signed in, so an agent that built it also checks it.</p>` : ''}
      ${S.open.has(key) ? `<p class="dim">${text}</p>` : ''}</li>`;
  };
  const count = S.withReview ? 5 : 4;
  return `<section class="card teamplan" tabindex="-1" data-key="card" aria-label="Plan for a team"><h3>Plan</h3><div class="tasks">${STAGES.filter(([, rows]) => rows).map(([name, rows]) => `<h4>${name}</h4><ol class="tasks">${rows.map(row).join('')}</ol>`).join('')}</div>
    <p class="dim warn">${icon('error')}<span>Claude Code has used 91% of its week. This team may reach the limit.</span></p>
    <p class="dim">${count} agents work on this, so it uses about ${count} times as much as one. Your last three teams cost $2.10 to $5.80.${S.withReview && !S.noCodex ? ' The price of Codex is not known, so a limit does not count it.' : ''}</p>
    <form data-form="other"><input class="input" data-words aria-label="What should be different" placeholder="Say what should be different"><button class="text">Change the plan</button></form>
    <div class="row end">${chip(S.asks, 'asks', undefined, `How much they ask: ${S.asks}`)}<span class="grow"></span><button type="button" class="text" aria-haspopup="menu" data-key="limit" ${attrs('limit')}>${S.limit}${icon('keyboard_arrow_down')}</button>${button('text', 'Without a team', 'without')}${button('filled', 'Approve and start', 'start', undefined, 'data-key="start"')}</div></section>`;
}
const PROGRESS = { designer: ['Done, will be reviewed at the end', 'done'], backend: ['Works', 'on'], frontend: ['Works', 'on'], tester: ['Waits for “Make the links” and “Build the dialog”', ''], reviewer: ['Waits for the others', ''] };
function workCard() {
  const rows = STAGES.flatMap(([, r]) => r).filter(([, id]) => S.withReview || id !== 'reviewer');
  return `<section class="card" tabindex="-1" data-key="card" aria-label="The team at work"><h3>1 of ${rows.length} tasks done</h3><div class="wave" role="progressbar" aria-label="Tasks done" aria-valuemin="0" aria-valuemax="${rows.length}" aria-valuenow="1"><i style="width:${100 / rows.length}%"></i></div>
    <ul class="tasks">${rows.map(([title, id]) => { const p = whoDoes(id), isStuck = S.atLimit && id === 'frontend'; const [says, state] = isStuck ? ['<b>Waits until 21:22, Codex is at its limit</b>', ''] : PROGRESS[id]; return `<li><button type="button" class="task" ${attrs('none')}>${mark(p, state === 'on')}<span><b>${title}</b><small>${nameIn(id)} · ${says}</small></span>${state === 'done' ? icon('check', { cls: 'good' }) : ''}</button></li>${isStuck ? `<li class="limitrow"><small>The others go on.</small>${button('tonal', 'Let Claude Code do it', 'over')}</li>` : ''}`; }).join('')}</ul>
    <div class="row"><button type="button" class="tonal" ${attrs('talk')}>${icon('groups')}Read what the agents say 2</button></div></section>`;
}
const LOOKS = [
  ['Is it clear who can see the shared garden?', 'Worked for 48 s · Opus 5.6, High · about $0.21', ['The dialog says “Shared”, but not with whom. Write “Anyone with the link can see this garden”.', '“Take back” is behind the menu. People look for it beside the link, so put it there.', 'After taking it back nothing changes on the screen. Say “The link does not work any more”.']],
];
function lookView() {
  const p = of('designer'), [question, use, found] = LOOKS[0];
  return `<div class="bubbles"><div class="bubble">Is the share dialog clear enough? Improve it if not.</div></div>
    <div class="msg"><p>I let the designer look at it before I change anything.</p></div>
    <button type="button" class="look" aria-expanded="${S.lookOpen}" data-key="look" ${attrs('look')}>${mark(p)}<span><b>Designer</b> checked this: 3 remarks<small>“${question}”</small></span>${icon('chevron_right')}</button>
    ${S.lookOpen ? `<div class="lookbody"><ol>${found.map((t) => `<li>${t}</li>`).join('')}</ol><p class="dim">Why your agent asked: The words are for people who do not know the app. ${use}.</p><div class="row">${button('text', 'See what it did', 'talk')}</div></div>` : ''}
    <button type="button" class="look" data-key="look2" ${attrs('none')}>${mark(of('security'), true)}<span><b>Security</b> is checking: “Can somebody guess a link?”<small>Working</small></span></button>
    <div class="msg"><p>I take over all three. The words are done, and I am moving “Take back” beside the link now.</p></div>`;
}
const nameOfChoice = () => { const now = S.whenHere ?? S.when; return now === S.when ? '' : `, ${WHEN[now][0].toLowerCase()}`; };
const composer = (hint, isBusy) => `<div class="foot"><section class="composer"><textarea rows="1" aria-label="${hint}" placeholder="${hint}"></textarea><div class="row"><div class="chips"><button type="button" class="chip quiet mode" ${attrs('none')}>${icon('edit')}<span>Accept edits</span></button><button type="button" class="chip quiet" aria-haspopup="menu" data-key="model" ${attrs('model')}><span>Opus 5.6, High${nameOfChoice()}</span>${icon('keyboard_arrow_down')}</button></div>${isBusy ? `<button type="button" class="send" aria-label="Stop" data-tip="Stop all agents" ${attrs('stop')}>${icon('stop', { filled: true })}</button>` : `<button type="button" class="send" aria-label="Send" ${attrs('none')}>${icon('arrow_upward')}</button>`}</div></section></div>`;
function chat() {
  const asked = `<div class="bubbles"><div class="bubble">Let people share a garden with a neighbour, by a link.</div></div>`;
  const body = S.view === 'look' ? lookView()
    : S.view === 'plan' ? `${asked}<div class="msg"><p>This needs a flow first, and then two parts that can be built side by side.</p></div>${planCard()}`
    : S.view === 'without' ? `${asked}<p class="dim">${icon('close')} You let the agent work alone.</p><div class="msg"><p>I do it myself then, and begin with the links.</p></div>`
    : S.view === 'again' ? againView()
    : `${asked}<div class="msg"><p>This needs a flow first, and then two parts that can be built side by side.</p></div><button type="button" class="fold" aria-expanded="${S.open.has('agreed')}" data-key="agreed" ${attrs('fold', 'agreed')}>${icon('chevron_right')}<span>${S.view === 'self' ? 'Started by itself' : 'You approved the plan'}: ${S.withReview ? '5 tasks, 5 agents' : '4 tasks, 4 agents'}</span></button>${S.open.has('agreed') ? `<ol class="tasks">${STAGES.flatMap(([, r]) => r).map(([title, id, why]) => `<li>${mark(whoDoes(id))}<span><b>${title}</b><small>${nameIn(id)}: ${S.swap[id] ? 'you chose this one' : why} · ${S.plan[id].model}, ${S.plan[id].effort}</small></span></li>`).join('')}</ol>` : ''}${workCard()}`;
  return `<div class="chat"><div class="scroll" tabindex="0" role="region" aria-label="Chat"><div class="col"><div class="turn">${body}</div></div></div>${composer(['work', 'self'].includes(S.view) ? 'Add something while they work' : 'Add something while it works', true)}</div>`;
}
const againView = () => `<p class="dim">${icon('check')} You accepted the work: 9 files.</p><div class="bubbles"><div class="bubble">The dialog is too wide on a phone.</div></div><div class="msg"><p>I ask the one who built it.</p></div><button type="button" class="look" ${attrs('none')}>${mark(of('frontend'), true)}<span><b>Frontend</b>, who worked here before, is checking: “Why is it wider than the screen?”<small>Working</small></span></button>`;
function newChat() {
  return `<div class="chat new"><h1>What should we work on?</h1><div class="foot"><section class="composer"><textarea aria-label="Your message" placeholder="Say what you want to make or fix"></textarea><div class="row"><div class="chips">${['garden-planner', 'Claude Code'].map((t, i) => `<button type="button" class="chip" ${attrs('none')}>${i ? '' : icon('folder')}<span>${t}</span>${i ? icon('keyboard_arrow_down') : ''}</button>`).join('')}<button type="button" class="chip" aria-haspopup="menu" data-key="model" ${attrs('model')}><span>Opus 5.6</span>${icon('keyboard_arrow_down')}</button><button type="button" class="chip" ${attrs('none')}><span>High</span>${icon('keyboard_arrow_down')}</button><button type="button" class="chip" aria-haspopup="menu" aria-label="When your agent may bring in specialists: ${WHEN[S.whenHere ?? S.when][0]}" data-key="when" ${attrs('when-here')}>${icon('groups')}<span>${{ alone: 'Works alone', ask: 'Specialists', self: 'Specialists: by itself' }[S.whenHere ?? S.when]}</span>${icon('keyboard_arrow_down')}</button></div><button type="button" class="send" aria-label="Send" ${attrs('none')}>${icon('arrow_upward')}</button></div></section></div></div>`;
}
function talk() {
  const say = (p, head, at, text) => `<div class="say">${mark(p)}<div><p class="from"><b>${p.name}</b> ${head}<time>${at}</time></p><p>${text}</p></div></div>`;
  const who = S.person && of(S.person);
  const names = ['Everyone', 'Your agent', 'Designer', 'Backend', 'Frontend', 'Tester', 'Reviewer'];
  return col(`<div class="talk" style="display:grid;gap:16px"><p class="dim">You can read along. To say something, write to your agent in the chat.</p><div class="row">${names.map((n) => `<button type="button" class="chip" aria-pressed="${(who?.name ?? 'Everyone') === n}" ${attrs('person', n.toLowerCase())}>${n}</button>`).join('')}</div>
    ${who ? `<div class="when"><p><b>${who.name}</b> · ${who.line}</p><p class="dim">${S.plan[who.id] ? `${S.plan[who.id].agent}, ${S.plan[who.id].model}, ${S.plan[who.id].effort}` : ''} · 41k tokens read, 3k written</p>${S.open.has('text') ? `<p class="dim" style="white-space:pre-wrap">${esc(who.text)}</p>` : ''}<div>${button('text', S.open.has('text') ? 'Hide its instructions' : 'See its instructions', 'fold', 'text')}</div></div>` : ''}
    ${!who || who.id === 'designer' ? say(of('designer'), 'handed in “Draw how sharing works”, to your agent', '14:08', 'One dialog with three states: not shared, shared, and taken back. “Anyone with the link can see this garden.”') : ''}
    ${!who || who.id === 'backend' ? say(of('backend'), 'to Frontend', '14:11', 'The function is called <code>linkTo(garden)</code>. It gives null after it was taken back.') : ''}</div>`);
}

// ---- The window ----
const pane = (pic, name, view, place, isFocus) => `<section class="pane ${isFocus ? 'focus' : ''}" style="${place}"><div class="strip"><div class="tabs" role="tablist"><div class="tab" role="tab" aria-selected="true" tabindex="0">${icon(pic, { filled: true })}<span class="name"><span>${name}</span></span><span class="x">${icon('close')}</span></div></div><button type="button" class="icon" aria-label="Open" ${attrs('none')}>${icon('add')}</button></div></section><div class="content" ${isFocus ? 'data-focus' : ''} style="${place};top:42px"><div class="view">${view}</div></div>`;
const RAIL = [['inbox', 'Inbox', 'inbox'], ['chats', 'Projects and chats', 'forum'], ['files', 'Files', 'folder'], ['search', 'Search', 'search'], ['git', 'Git', 'commit'], ['board', 'Board', 'view_kanban']];
function side() {
  if (S.cat === 'settings') return `<div class="sidehead"><h2>Settings</h2></div><div class="scroll">${[['palette', 'Appearance'], ['forum', 'New chats'], ['groups', 'Specialists'], ['bookmark', 'Prompts'], ['folder', 'Projects'], ['merge', 'Pull requests'], ['web', 'Browser'], ['notifications', 'Notifications'], ['history', 'Kept files'], ['keyboard', 'Keyboard']].map(([pic, name]) => `<button type="button" class="item ${name === 'Specialists' ? 'cur' : ''}" ${attrs(name === 'Specialists' ? 'cat' : 'none', 'settings')}>${icon(pic)}<span class="t">${name}</span></button>`).join('')}</div>`;
  const says = { plan: 'Proposes a team', work: 'Team works', self: 'Team works', look: 'Working', again: 'Working' }[S.view];
  return `<div class="sidehead"><h2>Chats</h2><button type="button" class="tonal" ${attrs('new')}>${icon('add')}New</button></div><div class="scroll"><section><h3><button type="button" aria-expanded="true" ${attrs('none')}>${icon('chevron_right')}<span>garden-planner</span></button></h3>${[[S.view === 'look' ? 'Make the share dialog clear' : LINE, says, S.view !== 'new'], ['Frost warning at night', ''], ['Colours of the map', '']].map(([name, small, isCur]) => `<button type="button" class="item ${isCur ? 'cur' : ''}" ${attrs('none')}><span class="t">${name}</span>${small ? `<small>${small}</small>` : ''}</button>`).join('')}</section></div>`;
}
function draw() {
  const key = document.activeElement?.dataset?.key;
  const what = [S.cat, S.view, S.edit].join();
  const tops = [...document.querySelectorAll('#work .scroll')].map((e) => e.scrollTop);
  document.documentElement.dataset.mode = S.mode;
  document.getElementById('top').innerHTML = '<span class="lights"><i></i><i></i><i></i></span>';
  const railOne = ([id, name, pic]) => `<button type="button" class="${S.cat === id ? 'open' : ''}" aria-label="${name}" data-key="cat-${id}" ${attrs(['chats', 'settings'].includes(id) ? 'cat' : 'none', id)}>${icon(pic, { filled: S.cat === id })}</button>`;
  document.getElementById('rail').innerHTML = `${RAIL.map(railOne).join('')}<span class="grow"></span>${railOne(['settings', 'Settings', 'settings'])}`;
  document.getElementById('side').innerHTML = side();
  const isTwo = S.talk && S.cat === 'chats' && S.view !== 'new';
  const main = S.cat === 'settings' ? ['settings', 'Specialists', page()] : S.view === 'new' ? ['forum', 'New chat', newChat()] : ['forum', S.view === 'look' ? 'Make the share dialog clear' : LINE, chat()];
  document.getElementById('work').innerHTML = isTwo ? pane(...main, S.narrow ? 'left:0;width:430px;top:0;bottom:0' : 'left:0;right:50.4%;top:0;bottom:0', true) + pane('groups', `Agents: ${main[1]}`, talk(), S.narrow ? 'left:438px;right:0;top:0;bottom:0' : 'left:50.4%;right:0;top:0;bottom:0', false) : pane(...main, 'inset:0', true);
  if (draw.what === what) document.querySelectorAll('#work .scroll').forEach((e, i) => { e.scrollTop = tops[i] ?? 0; });
  draw.what = what;
  if (S.focus) { document.querySelector(S.focus)?.focus(); S.focus = null; } else if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

// ---- What a click does ----
const pickOne = (anchor, head, all, now, run) => menu(anchor, [{ head }, ...all.map((v) => ({ text: v ?? 'All projects', checked: v === now, run: () => run(v) }))]);
const field = (name) => (_, anchor) => { keep(); const all = { agent: [ALIKE, OTHER, 'Claude Code', 'Codex', 'Antigravity'], model: ['Strongest model', 'Everyday model', ...(MODELS[S.draft.agent] ?? [])], effort: ['Low', 'Medium', 'High'], project: [null, 'garden-planner', 'greenhouse-api'] }[name]; pickOne(anchor, { agent: 'Agent', model: 'Model', effort: 'Effort', project: 'Available in' }[name], all, S.draft[name], (v) => { S.draft[name] = v; if (name === 'agent' && !/model/.test(S.draft.model)) S.draft.model = 'Strongest model'; }); };
/** What was typed stays when the form is drawn again. */
const keep = () => document.querySelectorAll('[data-field]').forEach((e) => { S.draft[e.dataset.field] = e.value; });
const close = () => { S.focus = `[data-key="edit-${S.edit}"]`; S.edit = S.draft = S.problem = null; };
const edit = (p, id) => { S.edit = id; S.draft = { ...p }; S.problem = null; S.focus = '[data-field=name]'; };
const whenItems = () => [{ head: 'When may your agent bring in specialists?' }, ...Object.entries(WHEN).map(([id, [text, sub]]) => ({ text, sub, checked: id === (S.whenHere ?? S.when), run: () => { S.whenHere = id; } }))];
const DO = {
  none: () => snack('Not in this prototype'),
  undo: () => { undoing?.(); undoing = null; document.querySelector('.snack').classList.remove('on'); },
  cat: (id) => { S.cat = id; }, new: () => { S.view = 'new'; }, when: (id) => { S.when = id; },
  switch: (id) => { const p = id === 'plugin' ? S.plugin : of(id); p.isOn = !p.isOn; },
  edit: (id) => edit(id === 'new' ? { name: '', line: '', text: '', writes: false, agent: ALIKE, model: 'Everyday model', effort: 'Medium', project: null } : of(id), id),
  cancel: close,
  copy: () => { keep(); const p = of(S.edit); edit({ ...S.draft, name: `${p.name} 2` }, 'new'); },
  'copy-plugin': () => edit({ ...S.plugin, name: 'Plant names 2', agent: ALIKE, model: 'Strongest model', effort: 'High', project: null }, 'new'),
  reset: (id) => { const p = of(id), was = { ...p }; Object.assign(p, p.first, { isChanged: false }); close(); snack(`${p.name} is as Puffin made it`, () => Object.assign(p, was)); },
  remove: (id) => { const all = S.people, p = of(id); S.people = all.filter((x) => x !== p); S.edit = null; S.focus = '[data-key=edit-new]'; snack(`Removed “${p.name}”`, () => { S.people = all; }); },
  'd-writes': () => { keep(); S.draft.writes = !S.draft.writes; }, 'd-agent': field('agent'), 'd-model': field('model'), 'd-effort': field('effort'), 'd-project': field('project'),
  fold: (id) => { S.open.has(id) ? S.open.delete(id) : S.open.add(id); },
  review: () => { S.withReview = !S.withReview; },
  pick: (id, anchor) => {
    const m = S.plan[id], isReview = id === 'reviewer', used = STAGES.flatMap(([, r]) => r.map(([, x]) => x)).filter((x) => x !== id).map((x) => whoDoes(x).id);
    menu(anchor, [{ head: 'Specialist' }, ...S.people.filter((p) => p.isOn && (isReview ? !p.writes : !used.includes(p.id) || p.writes)).map((p) => ({ text: p.name, icon: p.pic, sub: !isReview && !p.writes ? 'Only reads, and this task changes files' : null, checked: p === whoDoes(id), cannot: !isReview && !p.writes, run: () => { if (p.id === id) delete S.swap[id]; else S.swap[id] = p.id; } })),
      { head: 'Agent' }, ...Object.keys(MODELS).map((a) => ({ text: a, checked: a === m.agent, cannot: S.noCodex && a === 'Codex', sub: S.noCodex && a === 'Codex' ? 'Not signed in' : null, run: () => Object.assign(m, { agent: a, model: MODELS[a][0] }) })),
      { head: 'Model' }, ...MODELS[m.agent].map((x) => ({ text: x, checked: x === m.model, run: () => { m.model = x; } })),
      { head: 'Effort' }, ...['Medium', 'High'].map((x) => ({ text: x, checked: x === m.effort, run: () => { m.effort = x; } }))]);
    document.querySelectorAll('.menu [role=menuitem]').forEach((e) => { if (/Only reads, and|Not signed in/.test(e.textContent)) e.setAttribute('aria-disabled', 'true'); });
  },
  asks: (_, a) => pickOne(a, 'How much they ask', ['Ask', 'Accept edits'], S.asks, (v) => { S.asks = v; }),
  limit: (_, a) => pickOne(a, 'Limit for this chat', ['No limit', 'Stop at $10', 'Stop at $20'], S.limit, (v) => { S.limit = v; }),
  start: () => { S.view = 'work'; S.focus = '[data-key=card]'; }, without: () => { S.view = 'without'; }, over: () => { S.atLimit = false; Object.assign(S.plan.frontend, { agent: 'Claude Code', model: 'Sonnet 5.6' }); snack('Claude Code goes on with it'); },
  talk: () => { S.talk = !S.talk; }, stop: () => snack('All agents stopped'), look: () => { S.lookOpen = !S.lookOpen; },
  person: (id) => { S.person = ['everyone', 'your agent'].includes(id) ? null : id; },
  model: (_, a) => menu(a, [{ head: S.view === 'new' ? 'Model' : 'Model, from the next message on' }, ...MODELS['Claude Code'].map((text, i) => ({ text, checked: !i, run: () => {} })), ...(S.view === 'new' ? [] : [{ head: 'Effort' }, ...['Medium', 'High'].map((text) => ({ text, checked: text === 'High', run: () => {} })), ...whenItems()])]),
  'when-here': (_, a) => menu(a, whenItems()),
};
// A grey choice of a menu does nothing.
document.addEventListener('click', (event) => { if (event.target.closest('.menu [aria-disabled]')) { event.stopImmediatePropagation(); event.preventDefault(); } }, true);
document.addEventListener('click', (event) => {
  const tour = event.target.closest('#tour');
  if (tour) return menu(tour, SCREENS.map(([text, setUp]) => ({ text, run: () => { show(setUp); draw(); S.after?.(); S.after = null; } })));
  const hit = event.target.closest('[data-do]');
  if (!event.target.closest('.menu')) closeMenu();
  if (!hit) return;
  if (S.edit) keep();
  DO[hit.dataset.do](hit.dataset.arg, hit);
  if (!document.querySelector('.menu')) draw();
});
document.addEventListener('submit', (event) => {
  event.preventDefault();
  if (event.target.dataset.form === 'other') { if (event.target.querySelector('[data-words]').value.trim()) { S.view = 'without'; snack('Your agent changes the plan'); draw(); } return; }
  keep();
  const d = S.draft, isTaken = S.people.some((p) => p.id !== S.edit && p.name.toLowerCase() === d.name.trim().toLowerCase() && p.project === d.project);
  S.problem = !d.name.trim() ? 'It has no name yet.' : !d.line.trim() ? 'Say what it is good at. Your agent chooses by that.' : isTaken ? `There is a ${esc(d.name)} for ${d.project ?? 'all projects'} already. Choose another name, or ${d.project ? 'another' : 'one'} project.` : null;
  if (S.problem) return draw();
  if (S.edit === 'new') { const id = `own-${S.people.length}`; S.people.push({ shape: 'b', pic: 'build', ...d, id, isOurs: false, isOn: true, isChanged: false }); S.edit = id; } else { const p = of(S.edit); Object.assign(p, { first: p.first ?? { ...p } }, d, { isChanged: p.isOurs }); }
  close();
  draw();
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && S.edit && !document.querySelector('.menu')) { const p = of(S.edit); keep(); if (!p || ['name', 'line', 'text'].every((k) => p[k] === S.draft[k])) { close(); draw(); } } });

const START = structuredClone(S);
function show(setUp) { Object.assign(S, structuredClone(START), { mode: S.mode }); setUp(S); draw.what = null; }
const SCREENS = [
  ['The plan', () => {}],
  ['The plan: change who does it', (s) => { s.after = () => document.querySelector('[data-key=pick-backend]').click(); }],
  ['The plan: a preferred agent is not there', (s) => { s.noCodex = true; Object.assign(s.plan.reviewer, { agent: 'Claude Code', model: 'Opus 5.6' }); s.open.add('t-backend'); }],
  ['The plan in a narrow pane', (s) => { s.talk = s.narrow = true; }],
  ['The team at work', (s) => { s.view = 'work'; s.talk = true; }],
  ['Started by itself, and one at a limit', (s) => { s.view = 'self'; s.when = 'self'; s.atLimit = true; Object.assign(s.plan.frontend, { agent: 'Codex', model: 'GPT-5.5' }); }],
  ['One specialist checks something', (s) => { s.view = 'look'; s.lookOpen = true; }],
  ['Asked again after Accept', (s) => { s.view = 'again'; }],
  ['New chat: the choice', (s) => { s.view = 'new'; s.after = () => document.querySelector('[data-key=when]').click(); }],
  ['Running chat: the choice', (s) => { s.view = 'look'; s.whenHere = 'alone'; s.after = () => document.querySelector('[data-key=model]').click(); }],
  ['Settings: specialists', (s) => { s.cat = 'settings'; }],
  ['Settings: change one', (s) => { s.cat = 'settings'; Object.assign(of('frontend'), { isChanged: true, first: { ...of('frontend') } }); DO.edit('frontend'); }],
  ['Settings: own, changed, off, and an agent that is not there', (s) => { s.cat = 'settings'; s.noCodex = true; s.when = 'self'; Object.assign(of('designer'), { isChanged: true, agent: 'Codex' }); of('tester').isOn = false; s.people.push({ ...of('frontend'), id: 'own-6', isOurs: false, project: 'garden-planner', line: 'Our screens: the map, the beds and the calendar' }); }],
  ['Light or dark', (s) => { s.mode = s.mode === 'dark' ? 'light' : 'dark'; }],
];
const asked = new URLSearchParams(location.search);
if (asked.get('mode')) S.mode = asked.get('mode');
if (asked.has('screen')) { document.body.classList.add('picture'); show(SCREENS[Number(asked.get('screen'))][1]); }
draw();
// With the font, else the menu opens where its button was before.
if (S.after) document.fonts.ready.then(() => { S.after(); S.after = null; });
