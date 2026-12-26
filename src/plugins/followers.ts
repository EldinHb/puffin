/** Who follows a topic of which each value is complete, so that a new one takes the place of the last. */
export class Followers<P, V> {
  private readonly all = new Map<object, () => void>();

  constructor(private readonly value: (params: P) => V) {}

  /** For the `topics` of a plugin. */
  readonly topic = (params: P, send: (value: V) => void) => {
    const key = {};
    const tell = () => send(this.value(params));
    this.all.set(key, tell);
    tell();
    return () => void this.all.delete(key);
  };

  /** Something is different: everybody gets it again. */
  changed() {
    for (const tell of this.all.values()) tell();
  }
}
