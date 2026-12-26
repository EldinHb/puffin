/** How long a program has its place, in milliseconds. After that it goes on without one. */
const LONG = 60_000;

/**
 * Lets only so many programs run at the same time; who asks for more waits for a place. One that takes long is
 * not stopped, because it can be busy with something large, but it gives its place away: one that never ends
 * would else keep it for good.
 */
export class Places {
  private taken = 0;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly most: number, private readonly long = LONG) {}

  /** Returns what gives the place back. Fails when the signal stops it, or the time is over, before there is one. */
  async take({ signal, timeout }: { signal?: AbortSignal; timeout?: number } = {}): Promise<() => void> {
    if (this.taken < this.most) this.taken++;
    else await this.wait(signal, timeout); // Who leaves gives its place to the next.
    let isMine = true;
    const leave = () => {
      if (!isMine) return;
      isMine = false;
      clearTimeout(timer);
      const [next] = this.waiting;
      if (next) next();
      else this.taken--;
    };
    const timer = setTimeout(leave, this.long).unref();
    return leave;
  }

  private wait(signal?: AbortSignal, timeout?: number): Promise<void> {
    return new Promise((done, fail) => {
      const end = (then: () => void) => () => {
        this.waiting.delete(go);
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        then();
      };
      const go = end(done);
      const stop = end(() => fail(new Error('stopped while it waited for its turn')));
      const timer = timeout ? setTimeout(end(() => fail(new Error('its time was over while it waited for its turn'))), timeout) : undefined;
      this.waiting.add(go);
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    });
  }
}
