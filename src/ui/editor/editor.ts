import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput, LanguageDescription } from '@codemirror/language';
import { unifiedMergeView } from '@codemirror/merge';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Annotation, Compartment, EditorState, StateEffect, StateField, Text, type Extension } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { look } from './look.ts';

// The editor of a file, without React. FileTab.tsx says what happens to the file.

/** A change that comes from the disk, and not from the user. */
export const fromDisk = Annotation.define<boolean>();

const setHit = StateEffect.define<{ line: number; matches: [number, number][] } | null>();

/** The line that a search found. It is marked until the user types or finds something else. */
const hit = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setHit)) continue;
      if (!effect.value) return Decoration.none;
      const { from, length } = transaction.state.doc.line(effect.value.line);
      const words = effect.value.matches.flatMap(([start, end]) => (start < end && end <= length ? [Decoration.mark({ class: 'cm-hit-word' }).range(from + start, from + end)] : []));
      return Decoration.set([Decoration.line({ class: 'cm-hit' }).range(from), ...words]);
    }
    return transaction.docChanged ? Decoration.none : marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Long lines of prose are easier to read over several lines. Those of code are not. */
const PROSE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;

/** The words of CodeMirror's find bar, as the rest of Puffin says them. */
const WORDS = { next: 'Next', previous: 'Previous', all: 'Select all', 'match case': 'Match case', regexp: 'Pattern', 'by word': 'Whole words', replace: 'Replace', 'replace all': 'Replace all', close: 'Close' };

interface Options {
  doc: Text;
  path: string;
  canWrite: boolean;
  onChange: (doc: Text, isFromDisk: boolean) => void;
  onScroll: () => void;
  onSave: () => void;
  /** The user types, pastes or drops something where that is not possible. */
  onRefused: () => void;
  /** A click on a number. Without it, a number does nothing. */
  onLine?: ((line: number, text: string) => void) | undefined;
}

export class Editor {
  readonly view: EditorView;
  private readonly language = new Compartment();
  private readonly writing = new Compartment();
  private readonly merge = new Compartment();
  private readonly name = new Compartment();
  private path = '';

  constructor(parent: HTMLElement, { doc, path, canWrite, onChange, onScroll, onSave, onRefused, onLine }: Options) {
    const refuse = (_: Event, { state }: EditorView) => {
      if (state.readOnly) onRefused();
    };
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          lineNumbers(
            onLine && {
              domEventHandlers: {
                click: (view, { from }) => {
                  const { number, text } = view.state.doc.lineAt(from);
                  onLine(number, text);
                  return true;
                },
              },
            },
          ),
          highlightActiveLineGutter(), highlightActiveLine(), highlightSpecialChars(), drawSelection(), bracketMatching(), indentOnInput(), history(), highlightSelectionMatches(),
          search({ top: true }),
          EditorState.phrases.of(WORDS),
          hit,
          keymap.of([{ key: 'Mod-s', run: () => (onSave(), true) }, ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ 'data-first': '', tabindex: '0' }),
          this.name.of([]),
          EditorView.updateListener.of(({ docChanged, state, transactions }) => {
            if (docChanged) onChange(state.doc, transactions.every((one) => !one.docChanged || one.annotation(fromDisk)));
          }),
          EditorView.domEventHandlers({ scroll: onScroll, beforeinput: refuse, paste: refuse, cut: refuse, drop: refuse }),
          PROSE.test(path) ? EditorView.lineWrapping : [],
          this.writing.of(writes(canWrite)),
          this.language.of([]),
          this.merge.of([]),
          look,
        ],
      }),
    });
    this.setPath(path);
  }

  /** The language follows the name of the file, and so does what a screen reader says. */
  setPath(path: string) {
    if (path === this.path) return;
    this.path = path;
    this.view.dispatch({ effects: this.name.reconfigure(EditorView.contentAttributes.of({ 'aria-label': path })) });
    void languageOf(path).then((language) => {
      if (this.path === path) this.view.dispatch({ effects: this.language.reconfigure(language) });
    });
  }

  setCanWrite(canWrite: boolean) {
    this.view.dispatch({ effects: this.writing.reconfigure(writes(canWrite)) });
  }

  /** Changes only what is different, so that the place and the cursor stay. */
  replace(text: Text, { canUndo }: { canUndo: boolean }) {
    const { doc } = this.view.state;
    if (doc.eq(text)) return;
    const [old, next] = [doc.toString(), text.toString()];
    const least = Math.min(old.length, next.length);
    let start = 0;
    while (start < least && old[start] === next[start]) start++;
    let end = 0;
    while (end < least - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
    this.view.dispatch({
      changes: { from: start, to: old.length - end, insert: next.slice(start, next.length - end) },
      annotations: canUndo ? [] : [fromDisk.of(true)],
    });
  }

  /** Shows what differs from this text, in the editor itself. Null shows only the file again. */
  compareWith(original: Text | null) {
    this.view.dispatch({ effects: this.merge.reconfigure(original ? unifiedMergeView({ original, mergeControls: false, highlightChanges: false, gutter: false }) : []) });
  }

  goTo(line: number, matches: [number, number][] = []) {
    const { doc } = this.view.state;
    const number = Math.min(Math.max(1, line), doc.lines);
    const { from } = doc.line(number);
    this.view.dispatch({ selection: { anchor: from + (matches[0]?.[0] ?? 0) }, effects: [setHit.of({ line: number, matches }), EditorView.scrollIntoView(from, { y: 'center' })] });
  }

  /** The first line that can be seen. */
  get top(): number {
    const { view } = this;
    return view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number;
  }

  set top(line: number) {
    const { doc } = this.view.state;
    if (line > 1) this.view.dispatch({ effects: EditorView.scrollIntoView(doc.line(Math.min(line, doc.lines)).from, { y: 'start', yMargin: 0 }) });
  }

  get line() {
    const { state } = this.view;
    return state.doc.lineAt(state.selection.main.head);
  }
}

/** One that is only to read can still be walked through with the keys. Tab then leaves it. */
const writes = (canWrite: boolean): Extension => [EditorState.readOnly.of(!canWrite), EditorView.contentAttributes.of(canWrite ? { 'data-own-keys': 'tab' } : {})];

/** Loaded the first time that a file of this kind is opened. */
async function languageOf(path: string): Promise<Extension> {
  try {
    const { languages } = await import('@codemirror/language-data');
    return (await LanguageDescription.matchFilename(languages, path.slice(path.lastIndexOf('/') + 1))?.load()) ?? [];
  } catch {
    return []; // Without colours it can still be read.
  }
}
