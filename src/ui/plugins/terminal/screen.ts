import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type ITheme } from '@xterm/xterm';
import { savedStore } from '../../lib/saved.ts';
import type { ColourToken, OtherToken } from '../../theme/tokens.ts';

// The screen of a terminal, without React. The engine has the shell and all that it said.

/** The size of the text as this device chose it, or null for that of the theme. */
export const textSize = savedStore<number | null>('terminal-size', null, (saved) => (saved === null || (typeof saved === 'number' && saved >= 9 && saved <= 20) ? saved : null));
/** How many lines can be had as plain text. */
const COPIED = 1000;

const token = (name: ColourToken | OtherToken) => document.documentElement.style.getPropertyValue(`--${name}`).trim();

/** The sixteen colours of a terminal, from the theme. xterm.js makes each readable on what is behind it. */
function coloursOf(isFocused: boolean): ITheme {
  const [text, quiet, red, green, yellow, blue, magenta, cyan] = [
    token('on-surface'), token('on-surface-variant'), token('error'), token('good'), token('tertiary'), token('primary'), token('code-num'), token('code-fn'),
  ];
  return {
    background: token(isFocused ? 'pane' : 'pane-2'), foreground: text, cursor: text, cursorAccent: token('pane'),
    selectionBackground: token('primary-container'), selectionForeground: token('on-primary-container'),
    scrollbarSliderBackground: token('outline-variant'), scrollbarSliderHoverBackground: token('outline'), scrollbarSliderActiveBackground: token('outline'),
    black: token('surface-container-highest'), brightBlack: quiet, white: quiet, brightWhite: text,
    red, brightRed: red, green, brightGreen: green, yellow, brightYellow: yellow, blue, brightBlue: blue, magenta, brightMagenta: magenta, cyan, brightCyan: cyan,
  };
}

interface Options {
  onType: (text: string) => void;
  onSize: (size: { columns: number; rows: number }) => void;
  onLink: (address: string, event: MouseEvent) => void;
  /** The other button of the mouse on a link. */
  onLinkMenu: (address: string, at: { x: number; y: number }) => void;
}

export class Screen {
  private readonly terminal: Terminal;
  private readonly fitting = new FitAddon();
  private webgl: WebglAddon | null = null;
  private isFocused = false;

  constructor(private readonly parent: HTMLElement, { onType, onSize, onLink, onLinkMenu }: Options) {
    this.terminal = new Terminal({ scrollback: 5000, minimumContrastRatio: 4.5, cursorBlink: false, cursorInactiveStyle: 'outline', macOptionIsMeta: false, screenReaderMode: true });
    this.terminal.loadAddon(this.fitting);
    let pointed: string | null = null;
    this.terminal.loadAddon(new WebLinksAddon((event, address) => onLink(address, event), { hover: (_, address) => (pointed = address), leave: () => (pointed = null) }));
    // Before the terminal itself, which selects the word there.
    parent.addEventListener('contextmenu', (event) => {
      if (pointed === null) return;
      event.preventDefault();
      event.stopPropagation();
      onLinkMenu(pointed, { x: event.clientX, y: event.clientY });
    }, { capture: true });
    this.look(false);
    this.terminal.open(parent);
    this.terminal.textarea!.dataset.first = '';
    this.terminal.textarea!.setAttribute('aria-label', 'Terminal');
    this.terminal.onData(onType);
    this.terminal.onResize(({ cols, rows }) => onSize({ columns: cols, rows }));
  }

  /** Again after every change of theme. */
  look(isFocused = this.isFocused) {
    this.isFocused = isFocused;
    this.terminal.options = { theme: coloursOf(isFocused), fontFamily: token('own-font-code'), fontSize: textSize.get() ?? parseFloat(token('t-code')), lineHeight: 1.35 };
  }

  /** The graphics card draws only what is in view: a page can have few of these at once. */
  setInView(isInView: boolean) {
    if (!isInView) {
      this.webgl?.dispose();
      this.webgl = null;
    } else if (!this.webgl) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          if (this.webgl === webgl) this.webgl = null;
        });
        this.terminal.loadAddon(webgl);
        this.webgl = webgl;
      } catch {
        // Without a graphics card the page draws it itself.
      }
    }
  }

  fit() {
    if (this.parent.clientWidth > 0 && this.parent.clientHeight > 0) this.fitting.fit();
  }

  /** Whether what is shown has another size than there is room for, because somebody else types at that size. */
  get isForeign() {
    const fits = this.fitting.proposeDimensions();
    return !!fits && Number.isFinite(fits.cols) && (fits.cols !== this.terminal.cols || fits.rows !== this.terminal.rows);
  }

  /** As somebody else sized it. */
  take({ columns, rows }: { columns: number; rows: number }) {
    this.terminal.resize(columns, rows);
  }

  setTextSize(size: number) {
    textSize.set(Math.min(20, Math.max(9, size)));
    this.look();
  }

  get textSize() {
    return this.terminal.options.fontSize!;
  }

  /** The last lines as plain text, which a finger can select, unlike the screen itself. */
  get text() {
    const buffer = this.terminal.buffer.active;
    const lines: string[] = [];
    for (let at = Math.max(0, buffer.length - COPIED); at < buffer.length; at++) {
      const line = buffer.getLine(at)!;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join('\n').replace(/\n+$/, '');
  }

  paste(text: string) {
    this.terminal.paste(text);
  }

  /** What an arrow sends, which a program can ask to be another. */
  arrow(letter: 'A' | 'B' | 'C' | 'D', control: boolean) {
    if (control) return `\x1b[1;5${letter}`;
    return this.terminal.modes.applicationCursorKeysMode ? `\x1bO${letter}` : `\x1b[${letter}`;
  }

  get size() {
    return { columns: this.terminal.cols, rows: this.terminal.rows };
  }

  /** What was there already, as it was drawn at that size. */
  show(text: string, { columns, rows }: { columns: number; rows: number }, onDrawn: () => void) {
    this.terminal.reset();
    this.terminal.resize(columns, rows);
    this.terminal.write(text, onDrawn);
  }

  write(text: string, onDrawn: () => void) {
    this.terminal.write(text, onDrawn);
  }

  /** Typing does nothing any more, but the text can still be read and copied. */
  end() {
    this.terminal.options.disableStdin = true;
    this.terminal.write('\x1b[?25l');
  }

  focus() {
    this.terminal.focus();
  }

  dispose() {
    this.terminal.dispose();
  }
}
