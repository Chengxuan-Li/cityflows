/** How long the first building of a town may take before the page says that it takes long, ms. */
const LONG_MS = 15_000;
/** How long nothing may be on its way before the wait counts as over, ms: between the map's opening and
 * the asking for its first buildings there is such a pause, and the wait goes on through it. */
const PAUSE_MS = 3000;

/** Tells when buildings have been waited for so long: `onChange` is called then, once a wait, and again
 * when a pause ends a wait that was long. */
export class LongWait {
  isLong = false;
  private timer?: ReturnType<typeof setTimeout>;
  private ending?: ReturnType<typeof setTimeout>;

  /** `waitedMs`: what the visitor has waited already when the first wait begins, for the page itself. */
  constructor(
    private readonly onChange: () => void,
    private waitedMs = 0,
  ) {}

  /** Whether buildings are on their way and none stands yet. */
  set waiting(on: boolean) {
    if (on) {
      clearTimeout(this.ending);
      this.ending = undefined;
      this.timer ??= setTimeout(
        () => {
          this.isLong = true;
          this.onChange();
        },
        Math.max(0, LONG_MS - this.waitedMs),
      );
    } else if (this.timer !== undefined)
      this.ending ??= setTimeout(() => {
        const wasLong = this.isLong;
        this.end();
        if (wasLong) this.onChange();
      }, PAUSE_MS);
  }

  /** The wait is over: a building stands, or another place begins a wait of its own. */
  end() {
    clearTimeout(this.timer);
    clearTimeout(this.ending);
    this.timer = this.ending = undefined;
    this.isLong = false;
    this.waitedMs = 0;
  }
}
