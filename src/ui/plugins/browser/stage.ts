import { drag } from '../../panes/drag.ts';
import { area, moving, workspace } from '../../panes/workspace.ts';
import { side } from '../../shell/state.ts';
import { zoom } from '../../shell/zoom.ts';
import { appearance } from '../../theme/theme.ts';
import { browse, tell } from './pages.ts';

// A page is a native view that lies on top of everything in the window. So it is only there while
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

export interface Showing {
  isInView: boolean;
  /** There is something to see, and it is not frozen. */
  isThere: boolean;
  /** An agent uses it. */
  isBusy: boolean;
}

export class Stage {
  private showing: Showing = { isInView: false, isThere: false, isBusy: false };
  private isShown = false;
  private isAtRest = false;
  private last = '';
  private round = 0;
  private rest?: ReturnType<typeof setTimeout>;
  private soon?: ReturnType<typeof setTimeout>;
  private readonly pace: ReturnType<typeof setInterval>;
  private readonly over = document.getElementById('over')!;
  private readonly stops: (() => void)[];

  constructor(
    private readonly pageId: string,
    private readonly element: HTMLElement,
    private readonly picture: HTMLImageElement,
  ) {
    const sizes = new ResizeObserver(this.look);
    sizes.observe(element);
    const floats = new MutationObserver(this.look);
    floats.observe(this.over, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    this.stops = [() => sizes.disconnect(), () => floats.disconnect(), ...[workspace, area, moving, drag, side, zoom, appearance].map((store) => store.subscribe(this.look))];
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
    this.round++;
    clearTimeout(this.rest);
    clearTimeout(this.soon);
    clearInterval(this.pace);
    this.stops.forEach((stop) => stop());
    if (this.isShown) tell('place', { pageId: this.pageId, at: null });
  }

  /** Puts it where it has to be now. */
  private readonly look = () => {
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
    const { isInView, isThere } = this.showing;
    const isWanted = isInView && isThere && this.isAtRest && width > 0 && height > 0 && !moving.get() && !drag.get() && !this.isCovered(x, y, width, height);
    if (isWanted === this.isShown) return;
    this.isShown = isWanted;
    const round = ++this.round;
    if (isWanted) tell('place', { pageId: this.pageId, at: { x, y, width, height, radius } });
    else void this.leave(round);
  };

  /** By where it will be, not by where its entrance is now. */
  private isCovered(x: number, y: number, width: number, height: number) {
    // In a narrow window the open sidebar lies over the working area. A closed one keeps its size there. At the start
    // the working area is drawn first, so the sidebar is looked up each time.
    return [side.get().isOpen && document.getElementById('side'), ...this.over.children].some((one) => {
      if (!(one instanceof HTMLElement) || one.matches('.sr, .snack:not(.on)')) return false;
      const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = one;
      return left < x + width && left + offsetWidth > x && top < y + height && top + offsetHeight > y;
    });
  }

  private async leave(round: number) {
    // Behind another tab nobody sees the difference, but a page that stays a moment longer they would.
    if (this.showing.isInView && this.showing.isThere) await Promise.race([this.draw(), wait(PATIENCE)]);
    if (this.round === round) tell('place', { pageId: this.pageId, at: null });
  }

  private async draw() {
    const { picture } = await browse('still', { pageId: this.pageId }).catch(() => ({ picture: null }));
    if (!picture) return;
    this.picture.src = picture;
    await this.picture.decode().catch(() => {}); // Another one came after it.
  }
}
