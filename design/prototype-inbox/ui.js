// Small things that every screen uses.
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const icon = (name, { filled = false, cls = '' } = {}) => `<svg class="ic ${cls}" viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICONS[name][filled ? 1 : 0]}"/></svg>`;
const attrs = (does, arg) => `data-do="${does}"${arg === undefined ? '' : ` data-arg="${esc(arg)}"`}`;
const button = (look, text, does, arg, more = '') => `<button type="button" class="${look}" ${attrs(does, arg)} ${more}>${text}</button>`;
const words = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const toggle = (isOn, label, does, arg) => `<button type="button" class="switch" role="switch" aria-checked="${isOn}" aria-label="${esc(label)}" ${attrs(does, arg)}><i>${isOn ? icon('check') : ''}</i></button>`;
const seg = (label, does, now, all) => `<span class="seg" role="group" aria-label="${esc(label)}">${all.map(([id, text]) => `<button type="button" aria-pressed="${id === now}" ${attrs(does, id)}>${text}</button>`).join('')}</span>`;
const setting = (text, small, control) => `<div class="setting"><span>${text}${small ? `<small class="dim">${small}</small>` : ''}</span>${control}</div>`;
const workingMark = '<span class="mark mark-a on" aria-hidden="true"></span>';
const said = (by, at, text, isAgent) => `<article><p class="dim"><b>${by === ME ? 'You' : by}</b> · ${at} ${isAgent ? '<span class="agentsaid">written by the agent</span>' : ''}</p><p>${isAgent || by === ME ? esc(text) : quote(text)}</p></article>`;
/** Words of others: always between quotation marks, never as a title or a button of Puffin. */
const quote = (text) => `<q class="theirs">${esc(text)}</q>`;
const col = (html, cls = '') => `<div class="scroll" tabindex="0" role="region" aria-label="Content"><div class="col page ${cls}">${html}</div></div>`;

const S = {
  mode: 'light', cat: 'inbox', tab: { kind: 'inbox' }, waiting: [...NORMAL], later: [], sel: 'question', period: null, laterOpen: false,
  open: new Set(), chosen: 0, paused: false, state: 'normal', filter: 'all', split: false, noside: false,
  own: 'self', reviews: 'mine', comments: 'ask', approve: 'trial', merge: 'ask', isOn: true, kept: { 'greenhouse-api': { own: 'self', reviews: 'mine', comments: 'ask', approve: 'self', merge: 'self', isOn: true } }, keep: true, summaries: ['09:00', '14:00'], watchHere: 'self', consent: null, project: 'garden-planner',
  rules: { lines: 100, kinds: ['docs', 'text'], people: ['mila', 'noor', 'ravi', 'tom'], paths: [], most: 10 },
  solved: new Set(['t2']), replies: {}, key: 'none', dialog: null, bundleAt: null,
  asks: [], asksOpen: false, askAt: 0, pinned: false, settled: {}, words: {}, beside: false, isOver: false,
};

// ---- What floats ----
let anchorOf = null;
function menu(anchor, items) {
  closeMenu();
  anchorOf = anchor;
  const box = document.createElement('div');
  box.className = 'menu';
  box.setAttribute('role', 'menu');
  box.innerHTML = items.map((one, i) => (one.head ? `<p class="menu-head">${one.head}</p>` : `<button type="button" role="menuitem" data-menu="${i}">${one.icon ? icon(one.icon) : ''}<span>${one.text}${one.sub ? `<small class="dim">${one.sub}</small>` : ''}</span>${one.checked ? icon('check') : ''}</button>`)).join('');
  document.getElementById('float').append(box);
  const at = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${at.bottom + box.offsetHeight + 12 > innerHeight ? Math.max(8, at.top - box.offsetHeight - 4) : at.bottom + 4}px`;
  box.addEventListener('click', (event) => {
    const one = event.target.closest('[data-menu]');
    if (!one) return;
    closeMenu();
    items[one.dataset.menu].run();
    draw();
  });
  box.addEventListener('keydown', (event) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const all = [...box.querySelectorAll('button')];
    if (by) { event.preventDefault(); all.at((all.indexOf(document.activeElement) + by) % all.length).focus(); }
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); const back = anchorOf; closeMenu(); back?.focus(); }
    event.stopPropagation();
  });
  box.querySelector('button').focus();
}
function closeMenu() { document.querySelector('.menu')?.remove(); }

let snackTimer;
let undoing = null;
function snack(text, undo) {
  undoing = undo ?? null;
  const box = document.querySelector('.snack');
  box.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button" data-do="undo">Undo</button>' : ''}`;
  box.classList.add('on');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => box.classList.remove('on'), 6000);
}
