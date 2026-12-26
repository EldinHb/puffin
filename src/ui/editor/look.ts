import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

// How CodeMirror looks. All of it are tokens of the theme, so a change of theme reaches an open editor by itself.

export const look = [
  EditorView.theme({
    '&': { height: '100%', color: 'var(--on-surface)', fontSize: 'var(--t-code)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--font-code)', lineHeight: '1.65', scrollbarWidth: 'thin', scrollbarColor: 'var(--outline-variant) transparent' },
    '.cm-content': { padding: '6px 0 40px', caretColor: 'var(--on-surface)' },
    '.cm-line': { padding: '0 24px 0 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--on-surface)', borderLeftWidth: '2px' },
    '.cm-gutters': { background: 'var(--pane-now)', color: 'var(--on-surface-variant)', border: 'none', transition: 'background-color .2s' },
    '.cm-lineNumbers .cm-gutterElement': { minWidth: '50px', padding: '0 14px 0 0' },
    '.cm-activeLine': { background: 'color-mix(in srgb, var(--on-surface) 5%, transparent)' },
    '.cm-activeLineGutter': { background: 'none', color: 'var(--on-surface)', fontWeight: '600' },
    '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'color-mix(in srgb, var(--primary) 26%, transparent)' },
    '.cm-selectionMatch': { background: 'var(--surface-container-highest)' },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { background: 'none', boxShadow: 'inset 0 0 0 1px var(--outline)', borderRadius: '3px' },
    '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': { background: 'none', color: 'var(--error)' },
    '.cm-specialChar': { color: 'var(--error)' },
    '.cm-hit': { background: 'var(--tertiary-container)' },
    '.cm-searchMatch, .cm-hit-word': { background: 'color-mix(in srgb, var(--tertiary) 32%, transparent)', borderRadius: '3px' },
    '.cm-searchMatch-selected': { background: 'var(--tertiary-container)', boxShadow: 'inset 0 0 0 2px var(--tertiary)' },
    '.cm-panels': { background: 'var(--pane-now)', color: 'var(--on-surface)', border: 'none' },
    '.cm-panels.cm-panels-top': { border: 'none' },
    '.cm-line.cm-changedLine': { background: 'var(--good-container)' },
    '.cm-deletedChunk': { background: 'var(--bad-container)', color: 'var(--on-bad-container)', padding: '0 0 0 0' },
    '.cm-changedText, .cm-deletedText': { background: 'none' },
  }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.tagName, tags.bool, tags.null, tags.self, tags.heading], color: 'var(--code-key)', fontWeight: '600' },
      { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.attributeValue, tags.character], color: 'var(--code-str)' },
      { tag: [tags.number, tags.color, tags.unit, tags.escape], color: 'var(--code-num)' },
      { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.function(tags.variableName)), tags.typeName, tags.className, tags.attributeName, tags.propertyName], color: 'var(--code-fn)' },
      { tag: [tags.comment, tags.meta, tags.processingInstruction], color: 'var(--code-dim)' },
      { tag: [tags.link, tags.url], color: 'var(--primary)' },
      { tag: tags.strong, fontWeight: '700' },
      { tag: tags.emphasis, fontStyle: 'italic' },
      { tag: tags.invalid, color: 'var(--error)' },
    ]),
  ),
];
