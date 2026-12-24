/* Small helpers: icons, DOM patching, menus, dialogs, and the theme. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clone = (o) => JSON.parse(JSON.stringify(o));

let iconStyle = 'rounded';
const ic = (name, fill) => `<svg class="ic" viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICONS[iconStyle][name + (fill ? '-fill' : '')]}"/></svg>`;

/* Patch `el` to match `html` without replacing nodes, so focus, scroll and running motion survive. */
function morph(el, html) {
  const first = !el.firstChild;
  const t = document.createElement('template'); t.innerHTML = html;
  kids(el, t.content);
  function kids(a, b) {
    const want = [...b.childNodes];
    const keyed = new Map([...a.children].filter(c => c.dataset.key).map(c => [c.dataset.key, c]));
    want.forEach((n, i) => {
      let o = a.childNodes[i];
      const key = n.dataset?.key;
      if (key && keyed.has(key)) { const k = keyed.get(key); if (k !== o) a.insertBefore(k, o || null); o = k; }
      else if (!o || o.nodeName !== n.nodeName || o.dataset?.key || key) { a.insertBefore(n, o || null); if (n.nodeType === 1) { [n, ...n.querySelectorAll('[data-v]')].forEach(setVal); arrive(n, first); } return; }
      same(o, n);
    });
    while (a.childNodes.length > want.length) a.lastChild.remove();
  }
  function setVal(n) { if (n.dataset?.v != null) n.value = n.dataset.v; }
  function same(o, n) {
    if (o.nodeType === 3) { if (o.data !== n.data) o.data = n.data; return; }
    if (o.nodeType !== 1) return;
    for (const { name, value } of [...n.attributes]) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
    for (const { name } of [...o.attributes]) if (!n.hasAttribute(name) && name !== 'style' || (name === 'style' && !n.hasAttribute(name) && !o.dataset.keepstyle)) o.removeAttribute(name);
    if (o.nodeName === 'TEXTAREA' || o.nodeName === 'INPUT') { if (o.dataset.v != null && o.value !== o.dataset.v) o.value = o.dataset.v; if (o.type === 'checkbox') o.checked = n.hasAttribute('checked'); return; }
    kids(o, n);
  }
}

/* Entrances run once, from here, and only for something really new. They are not CSS animations on purpose:
   a CSS animation starts again each time its element is shown, moved, or has its `animation` switched off and on. */
const seen = new Set();
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const token = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const ENTER = { grow: [{ opacity: 0, transform: 'scale(.94)' }, '--move', '--spring'], rise: [{ opacity: 0, transform: 'translateY(10px)' }, '--move', '--glide'], open: [{ opacity: 0, transform: 'translateY(10px)' }, '--fast', '--glide'], quick: [{ opacity: 0, transform: 'scale(.96) translateY(-8px)' }, '--fast', '--spring'] };
function enter(el, kind) {
  if (still()) return;
  const [from, time, ease] = ENTER[kind];
  el.animate([from, {}], { duration: parseFloat(token(time)) * 1000, easing: token(ease) });
}
function arrive(n, first) {
  const key = n.dataset.key, known = key && seen.has(key);
  [n, ...n.querySelectorAll('[data-key]')].forEach(x => x.dataset.key && seen.add(x.dataset.key));
  if (first || known) return;
  const kind = n.matches('.card, .tcard, .pin') ? 'grow' : n.matches('.msg, .say, .hint') ? 'rise' : n.matches('.fold-body') ? 'open' : null;
  if (kind) enter(n, kind);
}

/* ---- Menu ---- */
let menuFrom = null;
function menu(anchor, items, label) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu'; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', label || 'Menu');
  m.innerHTML = items.map((it, i) => it.head ? `<p class="menu-head">${esc(it.head)}</p>` :
    `<button role="${it.on == null ? 'menuitem' : 'menuitemradio'}" ${it.on == null ? '' : `aria-checked="${it.on}"`} data-i="${i}">${it.icon ? ic(it.icon) : it.on == null ? '' : it.on ? ic('check') : '<span class="ic"></span>'}<span>${esc(it.text)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span></button>`).join('');
  document.body.append(m);
  const a = anchor.getBoundingClientRect(), r = { width: m.offsetWidth, height: m.offsetHeight };
  m.style.left = Math.max(8, Math.min(a.left, innerWidth - r.width - 8)) + 'px';
  const below = a.bottom + 6 + r.height < innerHeight - 8;
  m.style.top = Math.max(8, below ? a.bottom + 6 : a.top - r.height - 6) + 'px';
  m.style.transformOrigin = below ? 'top left' : 'bottom left';
  menuFrom = anchor; anchor.setAttribute('aria-expanded', 'true');
  m.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; closeMenu(true); items[b.dataset.i].run(); });
  m.addEventListener('keydown', e => {
    const bs = $$('button', m), i = bs.indexOf(document.activeElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key];
    if (to != null) { e.preventDefault(); bs.at(to % bs.length).focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
  });
  ($('[aria-checked=true]', m) || $('button', m)).focus();
}
function closeMenu(back) {
  const m = $('.menu'); if (!m) return;
  m.remove(); menuFrom?.setAttribute('aria-expanded', 'false');
  if (back) menuFrom?.focus();
}
document.addEventListener('pointerdown', e => { if (!e.target.closest('.menu')) closeMenu(); }, true);

/* ---- Approval dialog. Fixed look on purpose: themes and plugins cannot change it. ---- */
function approve({ title, lead, rows = [], note, yes, no = 'Not now', run }) {
  const d = document.createElement('dialog');
  d.className = 'approve'; d.setAttribute('aria-labelledby', 'ap-t');
  d.innerHTML = `<p class="ap-mark">${ic('shield', true)} ${PRODUCT} asks for your approval</p><h2 id="ap-t">${esc(title)}</h2><p>${esc(lead)}</p>
    ${rows.map(([h, list, kind]) => `<h3>${esc(h)}</h3><ul>${list.map(x => `<li>${ic(kind === 'no' ? 'block' : 'check')}<span>${esc(x)}</span></li>`).join('')}</ul>`).join('')}
    ${note ? `<p class="ap-note">${esc(note)}</p>` : ''}
    <div class="ap-row"><button value="no" autofocus>${esc(no)}</button><button value="yes" class="ap-yes">${esc(yes)}</button></div>`;
  document.body.append(d);
  d.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; d.close(); d.remove(); if (b.value === 'yes') run(); });
  d.addEventListener('close', () => d.remove());
  d.showModal();
}

let snackTimer;
function snack(text, undo) {
  const s = $('#snack');
  s.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>Undo</button>' : ''}`;
  s.classList.add('on');
  if (undo) $('button', s).onclick = () => { s.classList.remove('on'); undo(); };
  clearTimeout(snackTimer); snackTimer = setTimeout(() => s.classList.remove('on'), 7000);
}

/* ---- Theme ---- */
const SEEDS = [['Sea', '#1c7c8c'], ['Beak', '#e8622c'], ['Moss', '#5f8a3a'], ['Heather', '#8a5cc2'], ['Rose', '#c2486b'], ['Slate', '#5b6b7f']];
const THEMES = {
  standard: { name: PRODUCT, icons: 'rounded', about: 'Round, soft and springy' },
  ledger: { name: 'Ledger', icons: 'sharp', about: 'Square, tight and quiet' },
};
const ROLES = ['primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer', 'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer', 'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer', 'error', 'onError', 'errorContainer', 'onErrorContainer', 'surface', 'surfaceDim', 'surfaceBright', 'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest', 'onSurface', 'onSurfaceVariant', 'outline', 'outlineVariant', 'inverseSurface', 'inverseOnSurface', 'inversePrimary'];

function applyTheme({ seed, mode, name }) {
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const contrast = matchMedia('(prefers-contrast: more)').matches ? 1 : 0;
  const argb = MCU.argbFromHex(seed);
  const s = new MCU.SchemeTonalSpot(MCU.Hct.fromInt(argb), dark, contrast, '2021');
  /* A little more colour in the greys than the default scheme, as on a Pixel. */
  s.neutralPalette = MCU.TonalPalette.fromHueAndChroma(s.neutralPalette.hue, 9);
  s.neutralVariantPalette = MCU.TonalPalette.fromHueAndChroma(s.neutralVariantPalette.hue, 12);
  const st = document.documentElement.style, hex = MCU.hexFromArgb;
  for (const r of ROLES) st.setProperty('--' + r.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), hex(MCU.MaterialDynamicColors[r].getArgb(s)));
  const gh = MCU.Hct.fromInt(MCU.Blend.harmonize(0xff2e7d32, argb)).hue;
  const green = MCU.TonalPalette.fromHueAndChroma(gh, 42), softGreen = MCU.TonalPalette.fromHueAndChroma(gh, 20), softRed = MCU.TonalPalette.fromHueAndChroma(25, 20);
  const tone = (p, l, d) => hex(p.tone(dark ? d : l));
  const extra = {
    good: tone(green, 34, 82), 'good-container': tone(softGreen, 92, 22), 'on-good-container': tone(softGreen, 12, 92), 'bad-container': tone(softRed, 92, 24), 'on-bad-container': tone(softRed, 16, 92),
    pane: tone(s.neutralPalette, 100, 7), 'pane-2': tone(s.neutralPalette, 97, 9), card: tone(s.neutralPalette, 95, 14), raised: tone(s.neutralPalette, 99, 17),
    'code-key': tone(s.primaryPalette, 34, 82), 'code-str': tone(green, 32, 82), 'code-num': tone(s.tertiaryPalette, 36, 82), 'code-fn': tone(s.tertiaryPalette, 36, 85), 'code-dim': tone(s.neutralVariantPalette, 40, 72),
  };
  for (const k in extra) st.setProperty('--' + k, extra[k]);
  document.documentElement.dataset.theme = name;
  document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  iconStyle = THEMES[name].icons;
  shapes(name);
}

/* Agent shapes: closed outlines with the same number of points, so one can melt into the next. */
function shapes(name) {
  const N = 72, st = document.documentElement.style;
  const wave = (k, a, turn = 0) => (t) => 1 - a + a * Math.cos(k * t + turn);
  const square = (t) => 1 / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t))) * .82;
  const poly = (k, turn = 0) => (t) => { const w = 2 * Math.PI / k, u = ((t + turn) % w + w) % w - w / 2; return Math.cos(Math.PI / k) / Math.cos(u); };
  const set = name === 'ledger'
    ? { a: square, b: poly(4), c: poly(8, Math.PI / 8), d: poly(3, Math.PI / 6 + Math.PI) }
    : { a: wave(4, .14, Math.PI), b: wave(9, .07), c: wave(5, .12, Math.PI / 2), d: wave(3, .13, Math.PI / 2) };
  for (const k in set) {
    const pts = Array.from({ length: N }, (_, i) => { const t = i / N * 2 * Math.PI, r = Math.min(set[k](t), 1.42) * 50; return `${(50 + r * Math.cos(t)).toFixed(1)}% ${(50 + r * Math.sin(t)).toFixed(1)}%`; });
    st.setProperty('--shape-' + k, `polygon(${pts})`);
  }
}
