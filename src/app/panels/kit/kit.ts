// The elements of the kit that need code. It runs in a panel, as a part of the page of the plugin: it has no more
// rights than that, and a plugin can do without it. The rest is in kit.css.

declare const puffin: { icon: (name: string, isFilled?: boolean) => string | null };

const SVG = 'http://www.w3.org/2000/svg';
const drawn = (tag: string, about: Record<string, string | number>, text?: string) => {
  const one = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(about)) one.setAttribute(name, String(value));
  if (text !== undefined) one.textContent = text;
  return one;
};
const made = (tag: string, className: string, text?: string) => {
  const one = document.createElement(tag);
  if (className) one.className = className;
  if (text !== undefined) one.textContent = text;
  return one;
};

/** Arrow keys go from one to the next. */
function byArrows(event: KeyboardEvent, all: HTMLElement[], back: string, on: string): HTMLElement | null {
  const by = { [on]: 1, [back]: -1 }[event.key];
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (!by || at === -1) return null;
  event.preventDefault();
  const next = all[(at + by + all.length) % all.length]!;
  next.focus();
  return next;
}

/** `<p-icon name="add"></p-icon>`: one of Puffin's icons, as the theme has it. With `filled` the filled one. */
class PuffinIcon extends HTMLElement {
  static readonly observedAttributes = ['name', 'filled'];
  private readonly draw = () => {
    const path = puffin.icon(this.getAttribute('name') ?? '', this.hasAttribute('filled'));
    const svg = drawn('svg', { 'viewBox': '0 -960 960 960', 'aria-hidden': 'true' });
    if (path) svg.append(drawn('path', { d: path }));
    this.replaceChildren(svg);
  };
  connectedCallback() {
    document.addEventListener('puffin-look', this.draw);
    this.draw();
  }
  disconnectedCallback() {
    document.removeEventListener('puffin-look', this.draw);
  }
  attributeChangedCallback() {
    if (this.isConnected) this.draw();
  }
}

/** `<p-list>` with buttons or links in it. */
class PuffinList extends HTMLElement {
  connectedCallback() {
    this.addEventListener('keydown', (event) => byArrows(event, [...this.querySelectorAll<HTMLElement>('button, a')], 'ArrowUp', 'ArrowDown'));
  }
}

/** `<p-tabs value="a">` with buttons that have a value too. It says `change`, and then `value` is the new one. */
class PuffinTabs extends HTMLElement {
  static readonly observedAttributes = ['value'];
  get value() {
    return this.getAttribute('value') ?? '';
  }
  set value(value: string) {
    this.setAttribute('value', value);
  }
  private readonly all = () => [...this.querySelectorAll('button')];
  private readonly show = () => {
    this.setAttribute('role', 'tablist');
    for (const one of this.all()) {
      const isChosen = one.value === this.value;
      one.type = 'button';
      one.setAttribute('role', 'tab');
      one.setAttribute('aria-selected', String(isChosen));
      one.tabIndex = isChosen ? 0 : -1;
    }
  };
  private choose(one: HTMLElement | null) {
    if (!(one instanceof HTMLButtonElement) || one.value === this.value) return;
    this.value = one.value;
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }
  connectedCallback() {
    this.show();
    new MutationObserver(this.show).observe(this, { childList: true });
    this.addEventListener('click', (event) => this.choose((event.target as Element).closest('button')));
    this.addEventListener('keydown', (event) => this.choose(byArrows(event, this.all(), 'ArrowLeft', 'ArrowRight')));
  }
  attributeChangedCallback() {
    this.show();
  }
}

interface Point {
  name: string;
  value: number;
}
const HEIGHT = 180;
/** For the numbers at the left, and the names below. */
const LEFT = 52;
const BELOW = 22;

/** Round numbers that hold all values. */
function scale(values: number[]): { low: number; high: number; steps: number[] } {
  const [least, most] = [Math.min(0, ...values), Math.max(0, ...values)];
  const rough = (most - least || 1) / 3;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((one) => one * size).find((one) => one >= rough)!;
  const [low, high] = [Math.floor(least / step) * step, Math.ceil((most || (least ? 0 : 1)) / step) * step];
  return { low, high, steps: Array.from({ length: Math.round((high - low) / step) + 1 }, (_, index) => low + index * step) };
}

/**
 * `<p-chart label="Size of each file" unit="kB">`, with `data = [{ name, value }]`, also as JSON in the attribute. Bars
 * compare things, and `kind="line"` shows one number through time. It draws one series, so it needs no colours of its own.
 * With `chooses` each bar can be clicked: it says `choose`, with the place of that one in `data` as `detail`.
 */
class PuffinChart extends HTMLElement {
  static readonly observedAttributes = ['data', 'kind', 'unit', 'label', 'chooses'];
  private points: Point[] = [];
  /** The one that was clicked. */
  private chosen: number | null = null;
  private width = 0;
  private readonly sizes = new ResizeObserver(() => {
    if (this.getAttribute('kind') === 'line' && this.clientWidth !== this.width) this.draw();
  });

  get data(): Point[] {
    return this.points;
  }
  set data(data: Point[]) {
    this.points = Array.isArray(data) ? data.flatMap((one) => (Number.isFinite(one?.value) ? [{ name: String(one.name), value: one.value }] : [])) : [];
    this.chosen = null;
    if (this.isConnected) this.draw();
  }
  connectedCallback() {
    this.sizes.observe(this);
    this.draw();
  }
  disconnectedCallback() {
    this.sizes.disconnect();
  }
  attributeChangedCallback(name: string, _: string | null, value: string | null) {
    if (name === 'data') {
      try {
        this.data = JSON.parse(value ?? '[]') as Point[];
      } catch {
        this.data = [];
      }
    } else if (this.isConnected) this.draw();
  }

  private readonly said = (value: number) => [value.toLocaleString(undefined, { maximumFractionDigits: 2 }), this.getAttribute('unit')].filter(Boolean).join(' ');

  private draw() {
    const label = this.getAttribute('label') ?? '';
    if (label) this.setAttribute('aria-label', label);
    this.setAttribute('role', 'group');
    if (!this.points.length) this.replaceChildren(made('small', '', 'Nothing to show yet.'));
    else if (this.getAttribute('kind') === 'line') this.line();
    else this.bars();
  }

  /** Each has its name and number beside it, so it can be read without the bar. */
  private bars() {
    const most = Math.max(...this.points.map(({ value }) => value), 0) || 1;
    const all = made('dl', 'bars');
    for (const [at, { name, value }] of this.points.entries()) {
      const [dt, dd, room, bar] = [this.hasAttribute('chooses') ? this.named(name, at) : made('dt', '', name), made('dd', '', this.said(value)), made('div', ''), made('i', '')];
      dt.title = name;
      bar.style.width = `${(Math.max(0, value) / most) * 100}%`;
      room.setAttribute('role', 'presentation');
      room.append(bar);
      all.append(dt, room, dd);
    }
    this.replaceChildren(all);
  }

  private named(name: string, at: number) {
    const [dt, button] = [made('dt', ''), made('button', '', name) as HTMLButtonElement];
    button.type = 'button';
    button.setAttribute('aria-pressed', String(at === this.chosen));
    button.addEventListener('click', () => {
      this.chosen = at;
      this.querySelectorAll('.bars button').forEach((one, index) => one.setAttribute('aria-pressed', String(index === at)));
      this.dispatchEvent(new CustomEvent('choose', { detail: at, bubbles: true }));
    });
    dt.append(button);
    return dt;
  }

  private line() {
    this.width = this.clientWidth;
    const { points } = this;
    const { low, high, steps } = scale(points.map(({ value }) => value));
    const x = (at: number) => LEFT + (points.length === 1 ? 0.5 : at / (points.length - 1)) * Math.max(1, this.width - LEFT - 8);
    const y = (value: number) => 8 + (1 - (value - low) / (high - low)) * (HEIGHT - BELOW - 8);
    const svg = drawn('svg', { 'aria-hidden': 'true' });
    for (const step of steps) svg.append(drawn('line', { class: 'grid', x1: LEFT, x2: this.width, y1: y(step), y2: y(step) }), drawn('text', { 'x': LEFT - 8, 'y': y(step) + 4, 'text-anchor': 'end' }, step.toLocaleString(undefined, { maximumFractionDigits: 6 })));
    svg.append(drawn('path', { class: 'line', d: points.map(({ value }, at) => `${at ? 'L' : 'M'}${x(at)} ${y(value)}`).join('') }));
    svg.append(drawn('text', { x: LEFT, y: HEIGHT - 4 }, points[0]!.name));
    if (points.length > 1) svg.append(drawn('text', { 'x': this.width, 'y': HEIGHT - 4, 'text-anchor': 'end' }, points.at(-1)!.name));

    const cross = drawn('line', { class: 'cross', y1: 8, y2: HEIGHT - BELOW });
    const dot = drawn('circle', { class: 'dot', r: 5 });
    const tip = made('div', 'tip');
    const show = (at: number | null) => {
      for (const one of [cross, dot]) one.setAttribute('visibility', at === null ? 'hidden' : 'visible');
      tip.hidden = at === null;
      if (at === null) return;
      const { name, value } = points[at]!;
      cross.setAttribute('x1', String(x(at)));
      cross.setAttribute('x2', String(x(at)));
      dot.setAttribute('cx', String(x(at)));
      dot.setAttribute('cy', String(y(value)));
      tip.textContent = `${name}: ${this.said(value)}`;
      tip.style.left = `${Math.max(0, Math.min(x(at) + 10, this.width - tip.offsetWidth))}px`;
    };
    svg.append(cross, dot);
    // Of one point there is no line to see.
    const rest = points.length === 1 ? 0 : null;
    svg.addEventListener('pointermove', (event) => {
      const at = ((event).clientX - svg.getBoundingClientRect().left - LEFT) / Math.max(1, this.width - LEFT - 8);
      show(Math.max(0, Math.min(points.length - 1, Math.round(at * (points.length - 1)))));
    });
    svg.addEventListener('pointerleave', () => show(rest));

    const table = made('table', 'sr');
    for (const { name, value } of points) {
      const row = document.createElement('tr');
      row.append(made('th', '', name), made('td', '', this.said(value)));
      table.append(row);
    }
    this.replaceChildren(svg, tip, table);
    show(rest);
  }
}

for (const [name, one] of Object.entries({ 'p-icon': PuffinIcon, 'p-list': PuffinList, 'p-tabs': PuffinTabs, 'p-chart': PuffinChart })) if (!customElements.get(name)) customElements.define(name, one);
