// Questions in view: a line above the reply box for what a chat asks and that is not on screen.
/** The same card in the chat, in the Inbox and above the reply box. What you typed in one is in the others. */
const questionCard = (item, does = 'answer', form = 'answer') => `<section class="card ask ${item.meanwhile ? 'calm' : ''}" aria-label="Question"><h3>${icon('help')}${esc(item.title)}</h3>
  ${item.meanwhile ? `<p class="meanwhile">${S.isOver ? 'The agent went on without it' : 'The agent goes on'}: “${esc(item.meanwhile)}”</p>` : ''}
  <div class="options">${item.options.map(([name, about], i) => `<button type="button" class="option" ${attrs(does, name)}><span><b>${name}</b><small>${about}</small></span><kbd>${i + 1}</kbd></button>`).join('')}</div>
  <form data-form="${item.meanwhile ? 'settle' : form}"><input class="input" aria-label="Your own answer" placeholder="Or write your own answer" value="${esc(S.words[item.id] ?? '')}" data-words data-ask="${item.id}"><button class="filled">Answer</button></form>
  ${item.meanwhile ? `<div class="row fine">${button('text', 'Fine as it is', 'fine')}${S.isOver ? '<small>An answer starts the agent again.</small>' : ''}</div>` : ''}</section>`;

const KEPT = 'The page asks for all readings of a garden at once. With ten sensors that is about 2 MB. Is that fine for people on a phone in the garden, or should I load one day at a time?';
/** The line. Closed it is one row; open it has the card, one at a time. */
function strip(ids, isKept = false, isNeeded = false) {
  const all = [...ids, ...(isKept ? ['kept'] : [])];
  if (!all.length) return '';
  const at = Math.min(S.askAt, all.length - 1);
  const id = all[at];
  const item = itemOf(id);
  const isOpen = S.asksOpen && !isNeeded;
  const about = id === 'kept' ? 'Is that fine for people on a phone in the garden, or should I load one day at a time?' : item.title;
  const line = `<button type="button" class="askline" aria-expanded="${isOpen}" ${attrs('asks')} data-key="asks">${icon(id === 'kept' ? 'keep' : 'help')}<span class="t"><b>${id === 'kept' ? 'Kept' : isNeeded || S.isOver ? 'Needs you' : 'Question'}:</b> ${esc(about)}</span>${!isOpen && all.length > 1 ? `<small>${all.length} open</small>` : ''}${icon('keyboard_arrow_down')}</button>`;
  const bar = `<div class="askbar">${all.length > 1 ? `<span>${at + 1} of ${all.length}</span><button type="button" class="icon" aria-label="Previous question" ${attrs('ask-step', -1)}>${icon('arrow_upward')}</button><button type="button" class="icon" aria-label="Next question" ${attrs('ask-step', 1)}>${icon('arrow_downward')}</button>` : ''}<span class="grow"></span>${button('text', 'Show in the chat', 'ask-show')}<button type="button" class="icon folded" aria-label="Make it one line" data-tip="Make it one line (Escape)" ${attrs('asks')} data-key="asks">${icon('keyboard_arrow_down')}</button></div>`;
  const card = id === 'kept' ? `<section class="card calm" aria-label="Kept in view"><h3>${icon('keep')}You keep this in view</h3><p>${esc(KEPT)}</p><form data-form="about"><input class="input" aria-label="Reply to this" placeholder="Reply to this" data-words><button class="filled">Send</button></form><div class="row fine">${button('text', 'Take it away', 'ask-away')}</div></section>` : questionCard(item, 'settle-with', 'settle');
  return `<section class="asks ${isOpen ? 'open' : ''} ${isNeeded || S.isOver ? 'needed' : ''}" aria-label="Open questions">${isOpen ? bar + card : line}</section>`;
}

const inChat = (id) => S.asks.includes(id) ? `<div class="turnask" data-asked="${id}">${questionCard(itemOf(id), 'settle-with', 'settle')}</div>` : S.settled[id] ? `<div class="msg" data-asked="${id}"><p class="dim">${icon('check')} ${esc(ITEMS[id].title)} ${esc(S.settled[id])}</p></div>` : '';
/** A long chat in which the agent asked something, and went on. */
function longChat() {
  const p = (text) => `<div class="msg"><p>${text}</p></div>`;
  const code = (text) => `<code>${text}</code>`;
  return `<div class="chat"><div class="scroll" tabindex="0" data-long><div class="col">
    <div class="msg user"><div class="bubble">Store what the sensors measure, and show the last weeks on the page of a garden.</div></div>
    ${p(`I start with the table. Each reading has its sensor, the time and the value, and one index for the page that you want.`)}
    ${inChat('old')}
    ${p(`The table is there, with a migration that can go back. ${code('src/readings/store.ts')} writes the readings in groups of 100, so a garden with many sensors does not slow the others down.`)}
    ${p(`Now the page. It asks for the readings of one garden and draws a line for each sensor. When there is nothing yet it says so, and names the sensor that is silent.`)}
    ${inChat('broken')}
    <div class="msg keepable"><p>${esc(KEPT)}</p>${S.pinned ? '' : `<button type="button" class="icon" aria-label="Keep in view" data-tip="Keep in view" ${attrs('keep-view')}>${icon('keep')}</button>`}</div>
    ${p(`For now it loads the last seven days first, and the rest when you scroll back. That keeps the first picture small, and changing it later is one line in ${code('src/readings/page.tsx')}.`)}
    ${p(`A sensor that sends the same reading twice is stored once. The two that I found in the old files both did that after they lost their connection.`)}
    ${p(`I made the lines easier to tell apart: each has its own dash as well as its own colour, so you can read them without seeing the difference between green and red.`)}
    ${p(`The tests of the table pass. I also added one for the night when the clock goes back, because two readings then have the same hour. They stay in the right order now.`)}
    ${p(`Next are the tests of the page: a garden without sensors, one with a silent sensor, and one with a full month.`)}
    ${S.isOver ? `<section class="card result" aria-label="Result"><h3>${icon('check_circle', { filled: true, cls: 'good' })}Ready to accept</h3><p>6 files changed. <b class="passed">Tests passed</b></p>${S.asks.length ? `<p class="stillopen">${icon('help')}<span>${words(S.asks.length, 'question')} still open. This was made with “${esc(ITEMS.old.meanwhile)}” Accept agrees with that.</span></p>` : ''}<div class="row end">${button('text', 'Throw away', 'none')}${button('filled', 'Accept', 'none')}</div></section>` : `<div class="msg"><div class="busy">${workingMark} Writes tests/readings/page.test.ts</div></div>`}
  </div></div>${composer('Accept edits', false, strip(S.asks, S.pinned))}</div>`;
}
/** A chat in a small pane that does wait, and in which you scrolled up. */
const waitingChat = () => `<div class="chat"><div class="scroll" tabindex="0" data-up><div class="col">
  <div class="msg user"><div class="bubble">Warn me the evening before a night with frost.</div></div>
  <div class="msg"><p>The forecast has the lowest temperature of each night. I compare it with the plants that are in the garden, because a tomato needs a warning earlier than a leek.</p></div>
  <div class="msg"><p>For each plant I took the lowest temperature that it can bear from <code>data/plants.json</code>. Three plants had none. For those I take 2 degrees, which is what the seed packets say.</p></div>
  <div class="msg"><p>The warning goes out at 18:00 in the time zone of the garden. When the forecast changes after that, a second one follows only if it gets colder.</p></div>
  <div class="msg"><p>I tried it with the nights of last April. It would have warned on six evenings, and on five of those there was frost. The sixth was one degree above it.</p></div>
  <div class="msg"><p>A garden without plants gets no warning. A garden without a place gets a line on its page that says why there is none, with a link to where you set it.</p></div>
  <div class="msg"><p>The text of the warning names the plants, coldest first, and never more than five. After that it says how many more there are.</p></div>
  <div class="msg"><p>The forecast has wind too. Cold wind dries out young plants, but it was not in what you asked.</p></div>
  <div class="msg" data-asked="question" style="width:100%">${questionCard(itemOf('question'), 'none', 'none')}</div>
</div></div>${composer('Accept edits', false, strip(['question'], false, true), 'Answer, or write something else')}</div>`;

/** The line is there while an open question is not: its first line counts, measured as if the line were not there, so it never flickers. */
function placeAsks(isNew) {
  for (const view of document.querySelectorAll('[data-long], [data-up]')) {
    if (isNew) view.scrollTop = 'long' in view.dataset ? view.scrollHeight : 0;
    const foot = view.nextElementSibling.querySelector('.asks');
    if (!foot) continue;
    const look = () => {
      if (foot.contains(document.activeElement) || S.pinned || S.asksOpen) return;
      const box = view.getBoundingClientRect();
      const end = box.bottom + (foot.hidden ? 0 : foot.offsetHeight + 8);
      foot.hidden = [...view.querySelectorAll('[data-asked] h3')].every((one) => { const { top, bottom } = one.getBoundingClientRect(); return top >= box.top && bottom <= end; });
    };
    view.addEventListener('scroll', look, { passive: true });
    look();
    if (isNew && 'long' in view.dataset) view.scrollTop = view.scrollHeight;
  }
}

const settleNow = (id, said) => {
  const before = [...S.asks];
  S.asks = S.asks.filter((one) => one !== id);
  S.settled[id] = said;
  return () => { S.asks = before; delete S.settled[id]; };
};
const ASKS_DO = {
  asks: () => { S.asksOpen = !S.asksOpen; },
  'ask-step': (by) => { const count = S.asks.length + (S.pinned ? 1 : 0); S.askAt = (S.askAt + Number(by) + count) % count; },
  'ask-show': () => { const id = S.asks[S.askAt]; S.asksOpen = false; setTimeout(() => (id ? document.querySelector(`[data-long] [data-asked="${id}"]`) : document.querySelector('.keepable'))?.scrollIntoView({ block: 'center' })); },
  'ask-away': () => { S.pinned = false; snack('Not kept in view any more', () => { S.pinned = true; }); },
  'keep-view': () => { S.pinned = true; S.askAt = S.asks.length; snack('Stays above the reply box'); },
  'settle-with': (name) => DO.settle(`You answered “${name}”. The agent gets it now`),
  fine: () => DO.settle('Fine as it is', 'You said it is fine as it is.'),
  settle: (say, said = say.replace(' The agent gets it now', '')) => {
    const id = S.tab.kind === 'inbox' ? S.sel : S.asks[Math.min(S.askAt, S.asks.length - 1)];
    const undo = settleNow(id, said);
    S.askAt = 0;
    if (S.tab.kind === 'inbox') choose(S.asks[0] ?? S.waiting[0] ?? null);
    snack(say, said.startsWith('You said') ? undo : null);
  },
};
const asking = (s, ids) => { s.asks = ids; s.tab = { kind: 'chat', of: 'old' }; s.cat = 'chats'; if (ids.length) s.waiting = NORMAL; };
document.addEventListener('input', ({ target }) => { if (target.dataset.ask) S.words[target.dataset.ask] = target.value; });

// In the line the numbers choose, as in the Inbox. Escape makes it one line and goes back to the reply box.
document.addEventListener('keydown', (event) => {
  const foot = event.target.closest?.('.asks');
  if (!foot) return;
  if (event.key === 'Escape') { S.asksOpen = false; draw(); return document.querySelector('.composer textarea').focus(); }
  if (event.target.matches('input') || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
  const option = /^[1-9]$/.test(event.key) && foot.querySelectorAll('.option')[event.key - 1];
  if (option) { option.click(); document.querySelector('.asks button, .composer textarea')?.focus(); }
});
