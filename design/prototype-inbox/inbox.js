// The Inbox: the list in the sidebar, and one thing at a time in the working area.
const isMany = () => S.state === 'flood';
const bundleRows = () => (isMany() ? MANY : BUNDLE);
const itemOf = (id) => ({ id, ...ITEMS[id], ...(id === 'bundle' && { title: `${bundleRows().length} reviews to look at` }) });

function inboxSide() {
  const row = (id, small) => {
    const { icon: name, title, chat, at } = itemOf(id);
    const isShown = S.tab.kind === 'inbox' && S.sel === id;
    return `<button type="button" class="item inrow ${isShown ? 'cur' : ''}" ${attrs('choose', id)} data-key="in-${id}" ${isShown ? 'aria-current="true" data-first' : ''}>${icon(name)}<span class="t"><b>${esc(title)}</b><small class="sub"><span>${esc(chat)}</span><time>${small ?? at}</time></small></span></button>`;
  };
  const period = (id, name, small) => `<button type="button" class="item inrow ${S.tab.kind === 'inbox' && S.period === id ? 'cur' : ''}" ${attrs('period', id)} data-key="p-${id}">${icon('history')}<span class="t"><b>${name}</b><small>${small}</small></span></button>`;
  return `<div class="sidehead"><h2>Inbox</h2></div><div class="scroll">
    ${S.paused ? `<div class="pausedline" role="status">Agents do nothing on pull requests now. You paused them at 13:24.${button('text', 'Go on', 'pause')}</div>` : ''}
    <section aria-label="Needs you"><h3>Needs you</h3>${S.waiting.map((id) => row(id)).join('') || '<p class="dim pad">Nothing waits for you.</p>'}</section>
    ${S.later.length ? `<section aria-label="Later"><h3><button type="button" aria-expanded="${S.laterOpen}" ${attrs('later-fold')} data-key="later">${icon('chevron_right')}<span>Later</span><small>${S.later.length}</small></button></h3>${S.laterOpen ? S.later.map(({ id, until }) => row(id, until)).join('') : ''}</section>` : ''}
    ${S.state === 'first' ? '' : `<section aria-label="For your information"><h3>For your information</h3>${period('now', isMany() ? 'Since 14:00' : 'Since 09:00', isMany() ? '32 things were done' : '15 things were done')}${period('yesterday', 'Yesterday', '21 things were done')}</section>`}
  </div>`;
}

function inboxView() {
  if (S.period) return periodView();
  if (!S.sel) return `<div class="empty emptybox">${icon('inbox')}<h2>Nothing waits for you</h2><p>${S.state === 'first' ? 'Questions of agents, approvals and finished work come here, from every chat. You can answer most of them here.' : 'Since 09:00 agents did 15 things without you. The next summary comes at 14:00.'}</p>${S.state === 'first' ? '' : button('tonal', 'See what was done', 'period', 'now')}</div>`;
  const item = itemOf(S.sel);
  const isLater = S.later.some(({ id }) => id === S.sel);
  const at = S.waiting.indexOf(S.sel);
  const place = { question: 'Open the chat', approval: 'Open the chat', result: 'Open the chat', answer: 'Open the chat', disagree: 'Open the pull request', review: 'Open the pull request', merge: 'Open the pull request', prepared: 'Open the pull request', bundle: 'Open the list', schedule: 'Open the schedule' }[item.kind];
  return `<div class="inbar">
      <span>${isLater ? 'Later' : `${at + 1} of ${S.waiting.length}`}</span>
      <button type="button" class="icon" aria-label="Previous" data-tip="Previous (K)" ${attrs('step', -1)}>${icon('arrow_upward')}</button>
      <button type="button" class="icon" aria-label="Next" data-tip="Next (J)" ${attrs('step', 1)}>${icon('arrow_downward')}</button>
      <span class="grow"></span>
      ${isLater ? button('text', 'Back in the list', 'back-now') : button('text', 'Later <kbd>L</kbd>', 'later', undefined, 'aria-haspopup="menu" data-key="later-button"')}
      ${place ? button('text', `${place} <kbd>O</kbd>`, 'open-place') : ''}
    </div>${col(cardOf(item))}`;
}

const from = ({ chat, project, at }, title, kind) => `<div class="where-from"><h2>${esc(title)}</h2><p class="dim">${[kind, project, `waits for ${at.replace('min', 'minutes').replace(/ h$/, ' hours')}`].filter(Boolean).map(esc).join(' · ')}</p></div>`;
const lastWords = (text) => `<div class="lastwords"><small class="dim">The agent said last</small>${text.split('\n\n').map((one) => `<p>${esc(one)}</p>`).join('')}</div>`;

function cardOf(item) {
  switch (item.kind) {
    case 'question':
      return `${from(item, item.chat, 'Chat')}${lastWords(item.said)}
        <section class="card ask" aria-label="Question"><h3>${icon('help')}${esc(item.title)}</h3>
          <div class="options">${item.options.map(([name, about], i) => `<button type="button" class="option" ${attrs('answer', name)}><span><b>${name}</b><small>${about}</small></span><kbd>${i + 1}</kbd></button>`).join('')}</div>
          <form data-form="answer"><input class="input" aria-label="Your own answer" placeholder="Or write your own answer" data-words><button class="filled">Answer</button></form></section>`;
    case 'approval':
      return `${from(item, item.chat, 'Chat')}${lastWords(item.said)}${approval({ title: item.what, detail: item.detail, reason: item.reason, note: item.note, yes: 'Allow', inInbox: true })}`;
    case 'result':
      return `${from(item, item.chat, 'Chat')}${lastWords(item.said)}
        <section class="card result" aria-label="Result"><h3>${icon('check_circle', { filled: true, cls: 'good' })}Ready to accept</h3>
          <div class="files">${item.files.map(([path, plus, minus]) => `<div class="rowbtn"><span class="path">${path}</span><span class="delta"><b class="plus">+${plus}</b> <b class="minus">−${minus}</b></span></div>`).join('')}</div>
          <p class="tests"><b class="passed">Tests passed</b></p>
          <div class="row end">${button('filled', 'Look at the changes', 'open-changes')}</div></section>
        <p class="dim">You accept it beside its changes, not here.</p>`;
    case 'answer':
      return `${from(item, item.chat, 'Chat')}<div class="md">${item.said.split('\n\n').map((one) => `<p>${esc(one)}</p>`).join('')}</div>
        <form class="keyline" data-form="reply"><input class="input" aria-label="Reply" placeholder="Reply" data-words><button class="filled">Send</button></form>
        <p class="dim">It goes away once you have seen it.</p>`;
    case 'schedule':
      return `${from(item, item.chat, 'Schedule')}<section class="card ask"><h3>${icon('error')}Codex is not signed in</h3><p>Meant for 10:00 today. It starts by itself once you signed in, in a terminal, with <code>codex login</code>.</p><div class="row">${button('filled', 'Open a terminal', 'handled', 'A terminal opened beside it')}${button('text', 'Turn the schedule off', 'handled', 'Turned off')}</div></section>`;
    case 'signin':
      return `${from(item, 'Sign in to GitHub again', 'GitHub')}<section class="card ask"><h3>${icon('error')}Puffin cannot see your pull requests</h3><p>GitHub does not know the sign-in of <code>gh</code> any more. Run <code>gh auth login</code> in a terminal. Puffin goes on by itself after that, with everything that came in meanwhile.</p><div class="row">${button('filled', 'Open a terminal', 'handled', 'A terminal opened beside it')}</div></section>`;
    case 'agentlimit':
      return `${from(item, 'Claude Code is at its limit', 'Subscription')}<section class="card ask"><h3>${icon('pause_circle')}7 pull requests wait</h3><p>The limit starts again today at 18:00. They go on by themselves then. Nothing is lost, and nobody was told anything.</p><div class="row">${button('filled', 'Wait until 18:00', 'handled', 'They go on at 18:00')}${button('text', 'Let Codex do these', 'handled', 'Codex goes on with them')}</div></section>`;
    case 'disagree': return `${from(item, item.chat, 'Your pull request 41')}${disagreement()}`;
    case 'merge': return `${from(item, item.chat, 'Your pull request 36')}${mergeCard()}`;
    case 'prepared': return `${from(item, item.chat, 'Your pull request 44')}${preparedCard()}`;
    case 'review': return `${from(item, 'Pull request 38 of mila', 'Reviewed by an agent')}<p class="quoted">${quote('Correct the names of three plants')}</p>${reviewCard()}`;
    case 'bundle': return bundleCard(item);
  }
}

/** The fixed look of approvals. `auto` only stands in the chat itself. */
const approval = ({ title, detail, reason, note, yes, no = 'Don’t allow', auto = false, inInbox = false, does = 'allow', refuse = 'refuse', facts = '' }) => `<section class="approval" aria-label="Approval">
  <p class="by">${icon('shield', { filled: true })} Puffin asks for your approval</p><h3>${esc(title)}</h3>
  ${detail ? `<div class="read-all" role="group" aria-label="What will happen"><div><pre>${esc(detail)}</pre></div></div>` : ''}${facts}
  ${reason ? `<p class="why">${esc(reason)}</p>` : ''}${note ? `<p class="why">The agent says: “${esc(note)}”</p>` : ''}
  <div class="answers">${auto ? `<button type="button" class="quiet auto" ${attrs('auto')}>Allow, and switch this chat to Auto</button>` : ''}<button type="button" ${attrs(refuse)}>${no}${inInbox ? ' <small>D</small>' : ''}</button><button type="button" class="yes" ${attrs(does)}>${yes}${inInbox ? ' <small>A</small>' : ''}</button></div></section>`;

const disagreement = () => `<section class="card ask" aria-label="Disagreement"><h3>${icon('merge')}noor and the agent do not agree</h3>
  <p>After three rounds, one point is left, at <code>src/frost/warning.ts:42</code>. The other 4 comments are solved.</p>
  <div class="sides"><div><small><b>noor</b></small><p>${quote('Gardens do not move. Asking each time costs a request per page.')}</p></div><div><small><b>The agent</b></small><p>${quote('It is one request for all gardens on a page, and it is kept for a day. I would leave it as it is.')}</p></div></div>
  <form data-form="agree"><input class="input" aria-label="What the agent should know" placeholder="Say how to go on, if you like" data-words></form>
  <div class="row">${button('filled', 'Do what noor asks', 'handled', 'The agent does what noor asks')}${button('text', 'Keep it, and tell noor why', 'handled', 'The agent keeps it and tells noor')}${button('text', 'I answer noor myself', 'open-place')}</div>
  <p><small>The agent then has three rounds again.</small></p></section>`;

const mergeCard = () => approval({ title: 'Merge pull request 36 into main?', yes: 'Merge', no: 'Not this one', does: 'merged', refuse: 'not-merged', reason: 'It goes out as sam, as one commit, the way this repository does it. It cannot be taken back from here.',
  facts: `<p class="quoted">${quote('Read the soil data once')}, commit <code>a31f09c</code></p><div style="margin-top:10px">${['tom, who can write here, approved this commit', '8 of 8 checks passed on this commit', 'No comment is open'].map((one) => `<p class="fact">${icon('check')}${one}</p>`).join('')}</div>` });

/** The agent did the work, and nothing went out yet. */
const preparedCard = () => `<section class="card ask" aria-label="Ready to push and answer"><h3>${icon('arrow_upward')}Ready to push and answer</h3><p>ravi left 1 comment. The agent changed 1 file, and the tests passed. Nothing is sent yet.</p>
  <div class="minidiff"><b>src/plants/names.ts</b>${[['-', 'names.sort();'], ['+', 'names.sort((a, b) => a.localeCompare(b, locale));']].map(([sign, text]) => `<div class="${sign === '+' ? 'c-add' : 'c-del'}"><i>${sign === '-' ? '−' : '+'}</i>${esc(text)}</div>`).join('')}</div>
  <div class="sides"><div><small><b>ravi</b> on names.ts:31</small><p>${quote('This puts Ä behind Z.')}</p></div><div><small><b>The answer</b>, as sam</small><p>${quote('Right. It now sorts by the language of the garden.')}</p></div></div>
  <form data-form="agree"><input class="input" aria-label="What should be different" placeholder="Say what should be different" data-words></form>
  <div class="row">${button('filled', 'Push and answer', 'handled', 'Pushed and answered as sam')}${button('text', 'Look at the changes', 'open-place')}${button('text', 'Do nothing with it', 'handled', 'Nothing was sent')}</div></section>`;

const reviewCard = () => `
  <section class="card" aria-label="Review"><h3>${icon('checklist')}The agent found nothing</h3><p>It corrects the Latin names of three plants. I checked them against the list in <code>data/plants.json</code>. Nothing else uses the old names.</p>
  <p class="dim">6 lines changed in 1 file · checks passed · ${S.approve === 'trial' ? 'by your rules Puffin would have approved this' : 'it comes to you because you review these yourself'}</p>
  <div class="minidiff"><b>locales/en/plants.json</b>${[['-', '"basil": "Ocimum basilikum",'], ['+', '"basil": "Ocimum basilicum",'], ['-', '"fig": "Ficus carrica",'], ['+', '"fig": "Ficus carica",'], ['-', '"olive": "Olea europea"'], ['+', '"olive": "Olea europaea"']].map(([sign, text]) => `<div class="${sign === '+' ? 'c-add' : 'c-del'}"><i>${sign === '-' ? '−' : '+'}</i>${esc(text)}</div>`).join('')}</div>
  <div class="row end">${button('text', 'Write a comment', 'open-place')}${button('filled', 'Approve', 'handled', 'Approved as sam')}</div></section>
  <p class="dim">Approve posts it as <b>sam</b>, for commit <code>4f1c2aa</code> only. This is the whole change, so you can judge it here.</p>`;

function bundleCard(item) {
  const all = bundleRows();
  if (S.bundleAt === null) return `<div class="where-from"><h2>${all.length} reviews to look at</h2><p class="dim">${item.project} · the oldest waits for ${item.at.replace('min', 'minutes')} · nothing is posted yet</p></div><div class="row">${button('filled', 'Start with the first', 'bundle', 0)}</div>
    <div class="bundle">${all.map(([n, title, by, plus, minus, says, why], i) => `<button type="button" class="rowbtn prrow" ${attrs('bundle', i)}>${icon('merge')}<span class="two"><b>${quote(title)}</b><small>${n} of ${by} · <span class="delta"><b class="plus">+${plus}</b> <b class="minus">−${minus}</b></span> · ${esc(why)}</small></span><span class="says">${says}</span></button>`).join('')}</div>
    <p class="dim">Three or more from one project are one line in the Inbox, and count as one.</p>`;
  const [n, title, by, plus, minus, says, why] = all[S.bundleAt];
  const has = says !== 'Nothing found';
  return `<div class="where-from"><h2>Pull request ${n} of ${by}</h2><p class="dim">${item.project} · ${S.bundleAt + 1} of ${all.length} in this line</p></div><p class="quoted">${quote(title)}</p>
    <section class="card"><h3>${icon('checklist')}${has ? `The agent has ${says}` : 'The agent found nothing'}</h3>${has ? '' : `<p>${esc(why)}</p>`}
    ${has ? Array.from({ length: parseInt(says, 10) }, (_, i) => `<label class="tickline"><input type="checkbox" checked><code class="where">${['src/api/parts.ts:88', 'src/api/parts.ts:104', 'tests/parts.test.ts:12', 'src/api/plan.ts:40'][i]}</code></label><textarea class="input" aria-label="Comment ${i + 1}" rows="1">${esc([why, 'This also fails when the first part is empty.', 'Please test this with no parts at all.', 'This name is used for something else in plan.ts.'][i])}</textarea>`).join('') : ''}
    <div class="row"><span class="grow"></span>${button('text', 'Look at the changes', 'open-pr', n)}${has ? button('filled', `Post ${says}`, 'bundle-next') : button('tonal', 'Next', 'bundle-next')}</div></section>
    <p class="dim">${plus + minus} lines are too many to judge here. You can approve it beside its changes.</p>
    <div class="row">${button('text', 'Back to the line', 'bundle-back')}</div>`;
}

function periodView() {
  const all = isMany() ? DONE_MANY : DONE;
  const part = (isOut) => all.filter(({ out }) => out === isOut).map(({ icon: name, text, rows }) => {
    const isOpen = S.open.has(text);
    return `<button type="button" class="rowbtn" aria-expanded="${isOpen}" ${attrs('fold', text)} data-key="d-${esc(text)}">${icon(name)}<span>${text}</span>${icon('chevron_right')}</button>${isOpen ? `<ul>${rows.map(([title, about, at]) => { const [, where, rest] = about.match(/^(\S+ \d+(?:, (?:of \w+|yours))?)[.,] (.*)$/) ?? []; return `<li><div><button type="button" class="link" ${attrs('open-pr', 41)}>${esc(where ?? title)}</button><small>${where ? `${quote(title)} · ${esc(rest)}` : esc(about)}</small></div><time>${at}</time></li>`; }).join('')}</ul>` : ''}`;
  }).join('');
  const name = S.period === 'yesterday' ? 'Yesterday' : isMany() ? 'Since 14:00' : 'Since 09:00';
  return col(`<div class="pagehead"><div><h2>${name}</h2><p class="dim">${S.period === 'yesterday' ? 'Saturday 26 December' : 'Sunday 27 December'} · ${S.waiting.length ? `${words(S.waiting.length, 'thing')} still ${S.waiting.length === 1 ? 'waits' : 'wait'} for you` : 'nothing waits for you'}</p></div>${pauseButton()}</div>
    <div class="did"><p class="groupname">Others can see this. It went out as ${ME}</p>${part(true)}</div>
    <div class="did"><p class="groupname">Only you can see this</p>${part(false)}</div>
    <p class="dim">Puffin keeps this for 30 days. What it did on GitHub stays there.</p>`);
}
const pauseButton = () => button('tonal', `${icon(S.paused ? 'play_arrow' : 'pause_circle')}${S.paused ? 'Go on with pull requests' : 'Pause pull requests'}`, 'pause', undefined, 'data-key="pause"');

// ---- What happens when something is handled ----
let shownAt = 0;
function choose(id) { S.sel = id; S.period = null; S.bundleAt = null; S.tab = { kind: 'inbox' }; shownAt = Date.now(); }
function leave(id, say, undo = true) {
  const at = S.waiting.indexOf(id);
  const before = [...S.waiting];
  S.waiting = S.waiting.filter((one) => one !== id);
  S.later = S.later.filter((one) => one.id !== id);
  const next = S.waiting[at] ?? S.waiting[at - 1] ?? null;
  choose(next);
  snack(say, undo ? () => { S.waiting = before; S.later = S.later.filter((one) => one.id !== id); choose(id); } : null);
}
