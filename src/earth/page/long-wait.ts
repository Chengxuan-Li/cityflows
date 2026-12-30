/** How long the first building of a town may take before the page says that it takes long, ms. */
const LONG_MS = 15_000;

/** Tells when buildings have been waited for so long: `onLong` is called then, once a wait. */
export class LongWait {
  isLong = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly onLong: () => void) {}

  /** Whether buildings are on their way and none stands yet. */
  set waiting(on: boolean) {
    if (!on) this.end();
    else
      this.timer ??= setTimeout(() => {
        this.isLong = true;
        this.onLong();
      }, LONG_MS);
  }

  /** The wait is over, or begins anew for another place. */
  end() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.isLong = false;
  }
}
