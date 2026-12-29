import { drag } from '../panes/drag.ts';
import { area, moving, workspace } from '../panes/workspace.ts';
import { side } from '../shell/state.ts';
import { zoom } from '../shell/zoom.ts';
import { lookNow } from '../theme/theme.ts';

// A page of the browser and a panel of a plugin are native views. Such a view lies on top of everything in the window. So it is only there while
// nothing moves and nothing of Puffin lies over it. At all other times a picture of it is in its place.

/** Without a change of place, size or corners for this long, it stands still. */
const REST = 120;
/** A page that is busy can be slow with its picture. A menu does not wait longer for it. */
const PATIENCE = 150;
/** While an agent works in a page that is covered. */
const PACE = 500;
/** After the page said that something is different, it still has to draw it. */
const DRAWN = 100;

const wait = (time: number) => new Promise<null>((resolve) => setTimeout(resolve, time, null));

export interface View {
  /** In the pixels of the window, or null to take it away. */
  place(at: { x: number; y: number; width: number; height: number; radius: number } | null): void;
  /** A picture of what it shows now. Null when there is none. */
  still(): Promise<string | null>;
}

export interface Showing {
  isInView: boolean;
  /** There is something to see, and it is not frozen. */
  isThere: boolean;
  /** An agent uses it. */
  isBusy: boolean;
  /** Puffin draws something of its own in its place. */
  isUnder?: boolean;
}

export class Stage {
  private showing: Showing = { isInView: false, isThere: false, isBusy: false };
  private isShown = false;
  /** Longer than `isShown`: until its picture is there. */
  private isPlaced = false;
  private isOver = false;
  private isAtRest = false;
  private last = '';
  private round = 0;
  private rest?: ReturnType<typeof setTimeout>;
  private soon?: ReturnType<typeof setTimeout>;
  private readonly pace: ReturnType<typeof setInterval>;
  private readonly over = document.getElementById('over')!;
  private readonly isInSidebar: boolean;
  private readonly stops: (() => void)[];

  constructor(
    private readonly view: View,
    private readonly element: HTMLElement,
    private readonly picture: HTMLImageElement,
  ) {
    const sidebar = element.closest('#side');
    this.isInSidebar = sidebar !== null;
    const sizes = new ResizeObserver(this.look);
    sizes.observe(element);
    if (sidebar) sizes.observe(sidebar);
    const floats = new MutationObserver(this.look);
    floats.observe(this.over, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    // A question in a tab, such as the window with rights, floats over all panes.
    const dialogs = new MutationObserver(this.look);
    dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    this.stops = [() => sizes.disconnect(), () => floats.disconnect(), () => dialogs.disconnect(), ...[workspace, area, moving, drag, side, zoom, lookNow].map((store) => store.subscribe(this.look))];
    this.pace = setInterval(() => !this.isShown && this.showing.isBusy && this.showing.isInView && void this.draw(), PACE);
  }

  set(showing: Showing) {
    this.showing = showing;
    this.look();
  }

  /** Something in the page is different. */
  changed() {
    clearTimeout(this.soon);
    if (this.showing.isThere) this.soon = setTimeout(() => void this.draw(), DRAWN);
  }

  end() {
    this.isOver = true;
    this.round++;
    clearTimeout(this.rest);
    clearTimeout(this.soon);
    clearInterval(this.pace);
    this.stops.forEach((stop) => stop());
    this.takeAway(); // Also while it was leaving, because nobody does that any more.
  }

  private takeAway() {
    if (this.isPlaced) this.view.place(null);
    this.isPlaced = false;
  }

  /** Puts it where it has to be now. */
  private readonly look = () => {
    if (this.isOver) return; // What it follows can still be telling everybody.
    const { x, y, width, height } = this.element.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(this.element).borderTopLeftRadius);
    const key = [x, y, width, height, radius, zoom.get()].join();
    if (key !== this.last) {
      this.last = key;
      this.isAtRest = false;
      clearTimeout(this.rest);
      this.rest = setTimeout(() => {
        this.isAtRest = true;
        this.look();
      }, REST);
    }
    const { isInView, isThere, isUnder } = this.showing;
    const isWanted = isInView && isThere && !isUnder && this.isAtRest && width > 0 && height > 0 && !moving.get() && !drag.get() && !this.isCovered(x, y, width, height) && !this.isCutOff(x + width);
    if (isWanted === this.isShown) return;
    this.isShown = isWanted;
    const round = ++this.round;
    if (isWanted) {
      this.isPlaced = true;
      this.view.place({ x, y, width, height, radius });
    } else void this.leave(round);
  };

  /** In a narrow window it lies over the working area. At the start that is drawn first, so this is not there yet. */
  private get sidebar() {
    return document.getElementById('side');
  }

  /** By where it will be, not by where its entrance is now. */
  private isCovered(x: number, y: number, width: number, height: number) {
    // In a narrow window a closed sidebar keeps its size, so its size says nothing.
    return [!this.isInSidebar && side.get().isOpen && this.sidebar, ...this.over.children, ...document.querySelectorAll('dialog[open]')].some((one) => {
      if (!(one instanceof HTMLElement) || one.matches('.sr, .snack:not(.on)')) return false;
      const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = one;
      return left < x + width && left + offsetWidth > x && top < y + height && top + offsetHeight > y;
    });
  }

  /** While the sidebar slides open it shows a part of what is in it. */
  private readonly isCutOff = (right: number) => this.isInSidebar && right > (this.sidebar?.getBoundingClientRect().right ?? 0) + 1;

  private async leave(round: number) {
    // Behind another tab nobody sees the difference, but a page that stays a moment longer they would.
    if (this.showing.isInView && this.showing.isThere) await Promise.race([this.draw(), wait(PATIENCE)]);
    if (this.round === round) this.takeAway();
  }

  private async draw() {
    const picture = await this.view.still().catch(() => null);
    if (!picture) return;
    this.picture.src = picture;
    await this.picture.decode().catch(() => {}); // Another one came after it.
  }
}
