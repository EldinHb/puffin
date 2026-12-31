const of = new URLSearchParams(location.search);
const root = document.documentElement;
root.dataset.mode = of.get('mode') ?? 'light';
if (of.get('mode') === 'ledger') { root.dataset.mode = 'light'; root.dataset.ledger = ''; root.dataset.square = ''; }
root.classList.toggle('picture', of.has('picture'));
const icon = (name, more = '') => { const [one, filled] = ICONS[name] ?? ICONS.help; return `<svg class="ic ${more}" viewBox="0 -960 960 960" aria-hidden="true"><path d="${more.includes('good') && filled ? filled : one}"/></svg>`; };
const mark = (shape, name, isOn) => `<span class="mark mark-${shape} ${isOn ? 'on' : ''}" aria-hidden="true">${icon(name)}</span>`;
const working = '<span class="mark on bare" aria-hidden="true"></span>';

const askLine = `<section class="asks needed" aria-label="Open questions"><button class="askline" aria-expanded="false">${icon('terminal')}<span class="t"><b>Needs you:</b> npm install @garden/frost --save-exact</span>${icon('keyboard_arrow_down', 'up')}</button></section>`;
/** One line of the work. */
const line = ({ of: picture, status, words, end = 'arrow_upward', buttons = '', body = '', isOpen = false }) => `<section class="stands ${isOpen ? 'open' : ''}" aria-label="Work of this chat"><div class="standline"><button class="askline" ${end.startsWith('key') ? `aria-expanded="${isOpen}"` : ''}>${picture}<span class="t"><b>${status}</b> ${words}</span>${icon(end, end.startsWith('key') && !isOpen ? 'up' : '')}</button>${buttons}</div>${body}</section>`;
const goOn = `<button class="tonal" aria-label="Continue with “Add an export of all plants to a file”">Continue</button><button class="icon" aria-label="Leave it stopped" data-tip="Leave it stopped">${icon('close')}</button>`;
const good = icon('check_circle', 'good'), bad = icon('error', 'bad');

const task = (shape, name, title, who, status, isOn) => `<li><button class="task">${mark(shape, name, isOn)}<span><b>${title}</b><small>${who} · ${isOn === null ? `<b>${status}</b>` : status}</small></span></button></li>`;
const rows = (many) => [
  task('b', 'terminal', 'Let a stopped chat continue after a question, also when the engine was restarted in between', 'Backend', 'Working', true),
  task('c', 'web', 'Build the small team view', 'Frontend', 'Running the tests', true),
  task('d', 'rule', 'Review the work', 'Reviewer', 'Asks for approval', null),
  ...(many ? Array.from({ length: 6 }, (_, at) => task(at % 2 ? 'b' : 'c', 'settings', `Part ${at + 1} of the move to the new storage`, `Backend ${at + 2}`, 'Working', true)) : []),
].join('');
const team = (isOpen, many) => line({ of: working, status: many ? '11 of 34 tasks done.' : '3 of 7 tasks done.', words: many ? '8 agents are at work' : 'Backend and Frontend are at work', end: 'keyboard_arrow_down', isOpen, body: isOpen ? `<div class="standbody"><ul class="tasks">${rows(many)}</ul><div class="row"><span class="dim">${many ? '11 done, 14 still to come' : '3 done, 1 still to come'}</span><button class="text">Show the whole team</button></div></div>` : '' });

const CASES = {
  result: ['Result', () => line({ of: good, status: 'Ready to accept:', words: '4 changed files' })],
  busy: ['Agent works', () => line({ of: icon('difference'), status: 'Not accepted yet:', words: '4 changed files' })],
  trouble: ['Clash', () => line({ of: bad, status: 'Cannot be accepted yet:', words: '4 changed files' })],
  stopped: ['Stopped', () => line({ of: icon('pause_circle'), status: 'Stopped:', words: 'Add an export of all plants to a file, with the dates on which they were watered', buttons: goOn })],
  both: ['Stopped, with a result', () => line({ of: good, status: 'Stopped. Ready to accept:', words: '4 changed files', buttons: goOn })],
  team: ['Team', () => team(false)],
  open: ['Team, open', () => team(true)],
  many: ['34 tasks', () => team(true, true)],
  ask: ['Team and a question', () => askLine + team(false)],
  askresult: ['Question and stopped', () => askLine + line({ of: good, status: 'Stopped. Ready to accept:', words: '4 changed files', buttons: goOn })],
};
const now = CASES[of.get('case')] ? of.get('case') : 'result';
document.querySelector('#tour').innerHTML = [...Object.entries(CASES).map(([id, [name]]) => `<a href="?case=${id}&mode=${of.get('mode') ?? 'light'}" ${id === now ? 'aria-current="page"' : ''}>${name}</a>`), ...['light', 'dark', 'ledger'].map((mode) => `<a href="?case=${now}&mode=${mode}">${mode}</a>`)].join('');
const said = (text) => `<div class="msg"><div class="md"><p>${text}</p></div></div>`, asked = (text) => `<div class="msg user"><div class="bubble">${text}</div></div>`;
document.querySelector('#talk').innerHTML = [
  said('The export writes one line for each plant, with its name, its place and the last three dates on which it was watered. A plant without a date gets an empty field, so that a spreadsheet does not move the columns.'),
  asked('And what happens with a plant that I removed?'),
  said('It is left out. Removing a plant takes its dates away as well, so there is nothing left to write. If you want to keep them, the export could have a second part with everything that was removed in the last year, but the garden does not remember that now.'),
  asked('Which file does it use when there is one already?'),
  said('It never writes over one. The second export of a day gets a number behind its name, such as “garden 2026-12-31 (2).csv”.'),
  said('So asking this changed nothing in the work: the four files are the same as before your two questions.'),
].join('');
document.querySelector('#foot').innerHTML = `${CASES[now][1]()}<div class="composer"><textarea rows="1" placeholder="Reply" aria-label="Reply"></textarea><div class="chips"><button class="chip">${icon('attach_file')}</button><button class="chip"><span>Accept edits</span></button><span class="grow"></span><button class="send" aria-label="Send">${icon('arrow_upward')}</button></div></div>`;
const view = document.querySelector('.scroll');
view.scrollTop = view.scrollHeight;
