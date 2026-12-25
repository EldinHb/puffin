import type { SourceMap } from 'node:module';
import { visible, withoutKeys } from '../../protocol/index.ts';
import { mapNamed, within, writtenAt, type Ask } from './point.ts';

// Why an element looks as it does: its box, what the browser worked out, and each rule with what of it counts
// and what loses. As Chromium knows it. The files come from the page's own source maps.

const LONGEST = 15_000;
const LONGEST_VALUE = 200;
const MOST_RULES = 60;
const MOST_ABOVE = 12;

interface Property {
  name: string;
  value: string;
  important?: boolean;
  implicit?: boolean;
  disabled?: boolean;
  parsedOk?: boolean;
  range?: object;
  longhandProperties?: { name: string; value: string }[];
}
interface Style {
  styleSheetId?: string;
  cssProperties: Property[];
  range?: { startLine: number; startColumn: number };
}
interface Rule {
  origin: string;
  styleSheetId?: string;
  selectorList: { text: string; selectors: { range?: { startLine: number; startColumn: number } }[] };
  style: Style;
  media?: { text: string }[];
  layers?: { text: string }[];
}
interface Matched {
  inlineStyle?: Style;
  attributesStyle?: Style;
  matchedCSSRules?: { rule: Rule }[];
  inherited?: { inlineStyle?: Style; matchedCSSRules: { rule: Rule }[] }[];
}
export interface Sheet {
  styleSheetId: string;
  sourceURL: string;
  sourceMapURL?: string;
  startLine: number;
  startColumn: number;
  isInline: boolean;
  ownerNode?: number;
}

interface Declared {
  property: Property;
  /** What it sets, with a short form written out. */
  sets: string[];
  counts: boolean;
}
interface Block {
  title: string;
  rule: Rule | null;
  all: Declared[];
}

/** From an element above, only these reach it. */
const INHERITED = /^(color|cursor|direction|font.*|letter-spacing|line-height|list-style.*|quotes|tab-size|text-(align.*|indent|transform|wrap.*)|visibility|white-space.*|word-.*|overflow-wrap|hyphens|pointer-events|user-select|accent-color|caret-color|color-scheme)$/;

const isSet = ({ disabled, parsedOk, implicit, range }: Property, isAttribute: boolean) => !disabled && parsedOk !== false && !implicit && (range !== undefined || isAttribute);

/** The strongest first. What an important one of a weaker rule does is in the order in which they are looked at. */
export function blocksOf({ inlineStyle, attributesStyle, matchedCSSRules = [], inherited = [] }: Matched): { own: Block[]; above: Block[] } {
  const block = (title: string, style: Style | undefined, rule: Rule | null = null, isAttribute = false, only?: RegExp): Block => ({
    title, rule,
    all: (style?.cssProperties ?? []).filter((one) => isSet(one, isAttribute) && (!only || only.test(one.name))).map((property) => ({ property, sets: property.longhandProperties?.length ? property.longhandProperties.map(({ name }) => name) : [property.name], counts: false })),
  });
  const rulesOf = (all: { rule: Rule }[], only?: RegExp) => all.toReversed().filter(({ rule }) => rule.origin !== 'user-agent').map(({ rule }) => block(rule.selectorList.text, rule.style, rule, false, only));
  const own = [block('style of the element itself', inlineStyle), ...rulesOf(matchedCSSRules), block('attributes of the element', attributesStyle, null, true)].filter(({ all }) => all.length);
  const above = inherited.slice(0, MOST_ABOVE).map((one) => [block('style of an element around it', one.inlineStyle, null, false, INHERITED), ...rulesOf(one.matchedCSSRules, INHERITED)].filter(({ all }) => all.length));

  const taken = new Set<string>();
  const settle = (blocks: Block[]) => {
    for (const isImportant of [true, false]) {
      for (const { all } of blocks) {
        // In one rule the last one counts.
        for (const one of all.toReversed()) {
          if ((one.property.important === true) !== isImportant) continue;
          const free = one.sets.filter((name) => !taken.has(name));
          one.counts = free.length > 0;
          for (const name of free) taken.add(name);
        }
      }
    }
  };
  settle(own);
  for (const blocks of above) settle(blocks); // The nearest first: what it says reaches further than what is around it.
  return { own, above: above.flat() };
}

/** `sheets` are those that Chromium told of. */
export async function stylesOf(asks: Ask, objectId: string, about: string, sheets: Map<string, Sheet>, read: (address: string) => Promise<string>, address: string): Promise<string> {
  const ask = (name: string, params?: object) => within(asks(name, params));
  await ask('DOM.getDocument', { depth: 0 });
  const { nodeId } = (await ask('DOM.requestNode', { objectId })) as { nodeId: number };
  if (!nodeId) throw new Error('the element is gone');
  const matched = (await ask('CSS.getMatchedStylesForNode', { nodeId })) as Matched;
  const { result } = (await ask('Runtime.callFunctionOn', { objectId, functionDeclaration: ABOUT, returnByValue: true })) as { result: { value: { box: string[]; computed: [string, string][] } } };
  const { box, computed } = result.value;
  const { own, above } = blocksOf(matched);

  const maps = new Map<string, Promise<SourceMap | null>>();
  const where = async ({ styleSheetId, selectorList, style }: Rule): Promise<string> => {
    const sheet = styleSheetId ? sheets.get(styleSheetId) : undefined;
    const range = selectorList.selectors[0]?.range ?? style.range;
    if (!sheet || !range) return '';
    const inSheet = { line: range.startLine, column: range.startColumn };
    if (sheet.sourceMapURL) {
      const base = sheet.sourceURL || address;
      const map = maps.get(sheet.styleSheetId) ?? mapNamed(sheet.sourceMapURL, base, read).catch(() => null);
      maps.set(sheet.styleSheetId, map);
      const found = await map;
      // A map counts from the first character of the sheet, and not from that of the page around it.
      const written = found && writtenAt(found, inSheet.line - (sheet.isInline ? sheet.startLine : 0), inSheet.column, base);
      if (written) return `${written.file}:${written.line}`;
    }
    // Vite and others put a file in the page as it is, with its name.
    const named = sheet.ownerNode === undefined ? '' : await nameOf(ask, sheet.ownerNode).catch(() => '');
    if (named) return `${named}:${inSheet.line - (sheet.isInline ? sheet.startLine : 0) + 1}`;
    return `${sheet.isInline ? `<style> in ${withoutQuery(address)}` : withoutQuery(sheet.sourceURL)}:${inSheet.line + 1}`;
  };
  const lines = async ({ title, rule, all }: Block) => {
    const place = rule ? await where(rule).catch(() => '') : '';
    const around = [...(rule?.layers ?? []).map(({ text }) => `@layer ${text}`), ...(rule?.media ?? []).map(({ text }) => `@media ${text}`)].filter((one) => !/^@\w+ $/.test(one));
    return [`${around.length ? `${around.join(' ')} ` : ''}${title}${place && `  (${place})`}`, ...all.map(({ property: { name, value, important }, counts }) => `  ${counts ? '' : 'loses: '}${name}: ${value.slice(0, LONGEST_VALUE)}${important && !/!\s*important$/i.test(value) ? ' !important' : ''}`)];
  };
  const shown = async (blocks: Block[]) => {
    const all = (await Promise.all(blocks.slice(0, MOST_RULES).map(lines))).flat();
    return all.length ? all.join('\n') : '(none)';
  };
  const text = [
    `Element: ${about}`, ...box, '', 'Computed, where it is not the usual:', ...computed.map(([name, value]) => `  ${name}: ${value.slice(0, LONGEST_VALUE)}`),
    '', 'Rules for this element, the strongest first:', await shown(own),
    ...(above.length ? ['', 'Rules of elements around it, for what is inherited:', await shown(above)] : []),
  ].join('\n');
  const plain = visible(withoutKeys(text));
  return plain.length > LONGEST ? `${plain.slice(0, LONGEST)}\n(cut off)` : plain;
}

async function nameOf(ask: Ask, backendNodeId: number): Promise<string> {
  const { node } = (await ask('DOM.describeNode', { backendNodeId })) as { node: { attributes?: string[] } };
  const all = node.attributes ?? [];
  const at = all.findIndex((name, index) => index % 2 === 0 && ['data-vite-dev-id', 'data-source', 'data-file'].includes(name));
  return at === -1 ? '' : all[at + 1]!.split('?')[0]!.slice(0, 500);
}

const withoutQuery = (address: string) => address.split(/[?#]/)[0]!;

/** In a world of our own. */
const ABOUT = `function () {
  const style = getComputedStyle(this);
  const round = (one) => Math.round(one * 10) / 10;
  const box = this.getBoundingClientRect();
  const sides = (name, end) => ['top', 'right', 'bottom', 'left'].map((side) => parseFloat(style[name + side[0].toUpperCase() + side.slice(1) + (end || '')]) || 0).map(round).join(' ');
  const said = (one) => one ? '<' + one.tagName.toLowerCase() + (one.id ? '#' + one.id : '') + [...one.classList].slice(0, 3).map((name) => '.' + name).join('') + '>' : 'none';
  const parent = this.parentElement;
  const around = parent && getComputedStyle(parent);
  const lines = [
    'Tag: ' + said(this),
    'Box: ' + round(box.width) + ' x ' + round(box.height) + ' at ' + round(box.x) + ', ' + round(box.y) + ' in the view of ' + innerWidth + ' x ' + innerHeight + ' (page scrolled ' + round(scrollX) + ', ' + round(scrollY) + ')',
    'Around it, top right bottom left: margin ' + sides('margin') + '; border ' + sides('border', 'Width') + '; padding ' + sides('padding'),
    'Position: ' + style.position + ', placed from ' + said(this.offsetParent),
    'In: ' + said(parent) + (around ? ', display ' + around.display + (/flex/.test(around.display) ? ' ' + around.flexDirection : '') + ', overflow ' + around.overflow : ''),
  ];
  if (this.scrollWidth > this.clientWidth + 1 || this.scrollHeight > this.clientHeight + 1) lines.push('Its content is larger: ' + this.scrollWidth + ' x ' + this.scrollHeight + ' in ' + this.clientWidth + ' x ' + this.clientHeight);
  const names = ['display', 'visibility', 'opacity', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'float', 'clear', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'aspect-ratio',
    'overflow-x', 'overflow-y', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-items', 'align-self', 'align-content', 'justify-content', 'justify-items', 'justify-self', 'order', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row', 'color', 'background-color', 'background-image', 'border-top-color', 'border-top-style', 'border-top-left-radius', 'outline-style', 'box-shadow', 'filter', 'backdrop-filter', 'mix-blend-mode',
    'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-decoration-line', 'text-transform', 'text-overflow', 'text-shadow', 'white-space-collapse', 'text-wrap-mode', 'vertical-align', 'object-fit',
    'transform', 'translate', 'rotate', 'scale', 'transition-property', 'transition-duration', 'animation-name', 'cursor', 'pointer-events', 'user-select', 'content-visibility', 'clip-path', 'will-change'];
  const always = new Set(['display', 'position', 'width', 'height', 'color', 'font-size', 'font-family', 'line-height']);
  const usual = { visibility: 'visible', opacity: '1', 'flex-direction': 'row', 'flex-wrap': 'nowrap', 'flex-grow': '0', 'flex-shrink': '1', order: '0', 'overflow-x': 'visible', 'overflow-y': 'visible', 'font-weight': '400', 'text-align': 'start', 'background-color': 'rgba(0, 0, 0, 0)',
    'border-top-color': style.color, 'text-overflow': 'clip', 'white-space-collapse': 'collapse', 'text-wrap-mode': 'wrap', 'vertical-align': 'baseline', 'object-fit': 'fill', 'transition-property': 'all', 'transition-duration': '0s', 'box-sizing': 'content-box', 'background-image': 'none', 'content-visibility': 'visible' };
  const isUsual = (name, value) => !value || value === usual[name] || (!(name in usual) && ['none', 'auto', 'normal', '0px', 'static', '0s'].includes(value));
  return { box: lines, computed: names.map((name) => [name, style.getPropertyValue(name)]).filter(([name, value]) => always.has(name) || !isUsual(name, value)) };
}`;
