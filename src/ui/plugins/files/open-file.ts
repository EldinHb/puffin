import { Text } from '@codemirror/state';
import type { FileText } from '../../../plugins/files/contract.ts';
import { toProblem, visible, type Place, type Problem } from '../../../protocol/index.ts';
import { talkAbout } from '../../changes/open.ts';
import { engineState } from '../../client.ts';
import { Editor } from '../../editor/editor.ts';
import { drawNow } from '../../lib/focus.ts';
import { createStore } from '../../lib/store.ts';
import { activeTab } from '../../panes/workspace.ts';
import { say } from '../../shell/state.ts';
import { readDraft, type FileDraft } from './draft.ts';
import { link, nameOf, readFile, type Goal } from './files.ts';

/** Many programs save by putting another file in its place, and a new name reaches the tab a moment later. */
const GONE_AFTER = 400;

const textOf = (file: FileText) => Text.of(file.text!.split('\n'));

export interface FileState {
  seen: 'nothing' | 'text' | 'binary' | 'too-large' | 'gone';
  canWrite: boolean;
  /** The user tried to type in it while that is not possible. */
  hasTried: boolean;
  isUnsaved: boolean;
  isSaving: boolean;
  /** The disk has something else than what the user began from. */
  hasClash: boolean;
  isComparing: boolean;
  /** Why it could not be saved. */
  problem: Problem | null;
  /** Why it cannot be shown. */
  refusal: Problem | null;
}

/**
 * One file in the editor. What is not saved is kept through a restart. A file without such changes
 * follows the disk; with them, the user chooses which of the two stays.
 */
export class OpenFile {
  readonly state = createStore<FileState>({ seen: 'nothing', canWrite: false, hasTried: false, isUnsaved: false, isSaving: false, hasClash: false, isComparing: false, problem: null, refusal: null });
  private readonly draft: FileDraft;
  private keep: (draft: FileDraft) => void = () => {};
  private parent!: HTMLElement;
  private editor: Editor | null = null;
  private disk: FileText | null = null;
  /** The text that `base` is of. Null while that is not known, after a restart. */
  private saved: Text | null = null;
  /** The version on the disk that the user began from. */
  private base = '';
  private saving: Text | null = null;

  constructor(private about: string, kept: unknown) {
    this.draft = readDraft(kept);
  }

  private set(change: Partial<FileState>) {
    this.state.set((now) => ({ ...now, ...change }));
  }

  private get at() {
    return readFile(this.about)!;
  }

  /** Draws in here, until the function that it returns is called. */
  drawIn(parent: HTMLElement): () => void {
    this.parent = parent;
    return () => {
      this.editor?.view.destroy();
      this.editor = null;
    };
  }

  /** Follows the disk. Again with another name after it was renamed. */
  follow(about: string, keep: (draft: FileDraft) => void): () => void {
    this.about = about;
    this.keep = keep;
    this.editor?.setPath(this.at.path);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = link.watch('file', this.at, {
      value: (value) => {
        clearTimeout(timer);
        if (value) this.take(value);
        else timer = setTimeout(() => this.lose(), GONE_AFTER);
      },
      state: (state) => state.is === 'refused' && this.set({ refusal: state.problem }),
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }

  private lose() {
    // What was not saved is all that is left of it.
    if (!this.editor && this.draft.unsaved) this.start(this.draft.unsaved.doc, true);
    this.disk = null;
    this.set({ seen: 'gone', refusal: null, hasClash: false, isUnsaved: this.draft.unsaved !== undefined });
  }

  private take(file: FileText) {
    this.disk = file;
    const { canWrite } = file;
    if (file.text === null) return this.set({ seen: file.omitted ?? 'binary', canWrite, refusal: null });
    this.set({ seen: 'text', canWrite, refusal: null, ...(canWrite && { hasTried: false }) });
    const text = textOf(file);
    if (!this.editor) {
      const { unsaved } = this.draft;
      const isSame = !unsaved || unsaved.doc.eq(text);
      const isStale = !isSame && unsaved.base !== file.version;
      this.base = isStale ? unsaved.base : file.version;
      this.saved = isStale ? null : text;
      this.start(isSame ? text : unsaved.doc, canWrite);
      this.keepDraft(isSame ? null : unsaved.doc);
      return this.set({ hasClash: isStale });
    }
    this.editor.setCanWrite(canWrite);
    const { doc } = this.editor.view.state;
    if (!this.state.get().isUnsaved) {
      this.settle(file.version, text);
      this.editor.replace(text, { canUndo: false });
    } else if (doc.eq(text) || this.saving?.eq(text)) {
      this.settle(file.version, text); // What was just written comes back before the answer does.
      this.keepDraft(doc);
    } else if (file.version !== this.base && !this.saving) this.set({ hasClash: true });
    if (this.state.get().isComparing) this.editor.compareWith(text);
  }

  private settle(version: string, text: Text) {
    this.base = version;
    this.saved = text;
    if (this.state.get().isComparing) this.compare(false);
    this.set({ hasClash: false, problem: null });
  }

  private start(doc: Text, canWrite: boolean) {
    const { place, path } = this.at;
    const editor = new Editor(this.parent, {
      doc,
      path,
      canWrite,
      onChange: (now, isFromDisk) => isFromDisk || this.keepDraft(now),
      onScroll: () => {
        this.draft.top = editor.top;
        this.keep({ ...this.draft });
      },
      onSave: () => this.save(),
      onRefused: () => this.set({ hasTried: true }),
      onLine: place.kind === 'copy' ? (line, text) => this.talkAbout(line, text) : undefined,
    });
    this.editor = editor;
    editor.top = this.draft.top;
    const tab = activeTab();
    drawNow(); // It has to be shown before it can have the focus.
    if (tab.about === this.about && document.activeElement?.id === `tab-${tab.id}`) editor.view.contentDOM.focus({ preventScroll: true });
  }

  /** What the user has now, or null when that is what the disk has. */
  private keepDraft(doc: Text | null) {
    const isUnsaved = doc !== null && (this.saved === null || !doc.eq(this.saved));
    if (isUnsaved) this.draft.unsaved = { doc, base: this.base };
    else delete this.draft.unsaved;
    // With nothing to save there is nothing that could not be saved either.
    if (isUnsaved !== this.state.get().isUnsaved) this.set(isUnsaved ? { isUnsaved } : { isUnsaved, problem: null });
    this.keep({ ...this.draft });
  }

  get canSave() {
    const { isUnsaved, canWrite, hasClash, isSaving, seen } = this.state.get();
    return isUnsaved && !hasClash && !isSaving && (canWrite || seen === 'gone');
  }

  /** Not while the disk has something else. The user chooses first. */
  save() {
    if (this.canSave) void this.write(this.state.get().seen === 'gone' ? null : this.base);
  }

  private async write(version: string | null) {
    const { place, path } = this.at;
    const { doc } = this.editor!.view.state;
    this.saving = doc;
    this.set({ isSaving: true, problem: null });
    try {
      const saved = await link.call('write', { place, path, text: doc.toString(), version });
      this.settle(saved.version, doc);
      this.set({ seen: 'text' });
      this.keepDraft(this.editor?.view.state.doc ?? doc);
      say(`${visible(nameOf(path))} is saved`);
    } catch (error) {
      const problem = toProblem(error);
      this.set(problem.code === 'file-changed' ? { hasClash: true } : { problem });
    } finally {
      this.saving = null;
      this.set({ isSaving: false });
    }
  }

  /** Shows in the editor what differs from the disk. */
  compare(isComparing: boolean) {
    this.set({ isComparing });
    this.editor?.compareWith(isComparing && this.disk?.text != null ? textOf(this.disk) : null);
  }

  /** Can be undone in the editor. */
  takeDisk() {
    if (this.disk?.text == null || !this.editor) return;
    const text = textOf(this.disk);
    this.settle(this.disk.version, text);
    this.editor.replace(text, { canUndo: true });
    this.keepDraft(this.editor.view.state.doc);
    this.editor.view.focus();
  }

  saveMine() {
    if (!this.disk || !this.editor) return;
    this.compare(false);
    this.base = this.disk.version;
    this.set({ hasClash: false });
    void this.write(this.base);
    this.editor.view.focus();
  }

  goTo({ line, matches }: Goal) {
    this.editor?.goTo(line, matches);
  }

  /** Puts a line in the message to the agent of this copy. Without one, the line of the cursor. */
  talkAbout(line = this.editor!.line.number, text = this.editor!.line.text) {
    const { place, path } = this.at;
    if (place.kind === 'copy') talkAbout(place.chatId, quote(place, path, line, text));
  }
}

function quote(place: Extract<Place, { kind: 'copy' }>, path: string, line: number, text: string) {
  const words = text.trim().length > 80 ? `${text.trim().slice(0, 79)}…` : text.trim();
  const { repositories, chats } = engineState();
  const hasMore = (chats.get(place.chatId)?.chat.repositories.length ?? 1) > 1;
  const name = hasMore && repositories.find(({ id }) => id === place.repositoryId)?.name;
  return `In ${path}${name ? ` of ${name}` : ''}, line ${line}${words && ` “${words}”`}`;
}
