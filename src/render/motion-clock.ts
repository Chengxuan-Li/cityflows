/** TASK-523: the moment of the run the moving vehicles and trains are shown at while it plays.
 *
 * Snapshots come about twelve times a wall second, at uneven moments of the run (the worker
 * answers between steps, and steps take uneven times). Carried on from the newest snapshot, a car
 * ran past where the next one put it, or stopped short, and the correction showed: at x10,
 * thousands a minute (`docs/findings/2026-12-13-smooth-motion`). So the shown moment runs a
 * little behind the newest snapshot (one and a half snapshot intervals of the run: a tenth of a
 * second at x1, about a second at x10), where each car's place is known on both sides
 * (`VehiclePoses`), and it moves on smoothly: at the speed the snapshots show, a little faster or
 * slower to hold that lag, never backwards. */
export class MotionClock {
  /** The moment shown (simulated seconds). */
  shownS = NaN;
  private newestS = NaN;
  /** The run's seconds between snapshots, as they arrive (a moving average). */
  private intervalS = 0;
  /** The share of the rate the shown moment moves at (1: the rate). */
  private pace = 1;
  /** How soon (wall seconds) a lag off its aim is made up. */
  static settleS = 0.5;
  /** How fast (a wall second) the pace may change: a snapshot early or late changes the
   * vehicles' speed gradually, not at once. */
  static paceSlew = 1.5;

  /** A snapshot of moment `timeS` arrived; `playing`: the run plays. */
  arrive(timeS: number, playing: boolean) {
    // The first snapshot, or the run taken back (a reset): shown there.
    const back = !(timeS >= this.newestS);
    if (playing && !back && timeS > this.newestS) {
      const gapS = timeS - this.newestS;
      this.intervalS = this.intervalS > 0 ? this.intervalS + 0.3 * (gapS - this.intervalS) : gapS;
    }
    this.newestS = timeS;
    if (!playing || back || !Number.isFinite(this.shownS)) this.shownS = timeS;
  }

  /** A new run, view or geometry: nothing known. */
  reset() {
    this.shownS = this.newestS = NaN;
    this.intervalS = 0;
    this.pace = 1;
  }

  /** Stopped (paused): shown at the newest snapshot, the lag measured afresh. */
  stop() {
    this.shownS = this.newestS;
    this.intervalS = 0;
    this.pace = 1;
  }

  /** The lag aimed at. */
  get lagS() {
    return 1.5 * this.intervalS;
  }

  /** On by a frame of `elapsedS` wall seconds at `rate` simulated seconds a wall second. */
  advance(elapsedS: number, rate: number) {
    if (!Number.isFinite(this.newestS)) return this.shownS;
    if (!Number.isFinite(this.shownS)) this.shownS = this.newestS;
    const aimS = this.newestS - this.lagS;
    const behindS = aimS - this.shownS;
    // Far behind (a jump of the run): there at once.
    if (behindS > Math.max(2, 4 * this.lagS)) return (this.shownS = aimS);
    const aim = rate > 0 ? Math.max(0, Math.min(2, 1 + behindS / (rate * MotionClock.settleS))) : 0;
    const slew = MotionClock.paceSlew * elapsedS;
    const pace = (this.pace += Math.max(-slew, Math.min(slew, aim - this.pace)));
    // No further than about a second of the run past the newest snapshot (a worker stalled for
    // a moment holds them there).
    this.shownS = Math.max(
      this.shownS,
      Math.min(this.shownS + elapsedS * rate * pace, this.newestS + this.aheadS(rate)),
    );
    return this.shownS;
  }

  private aheadS(rate: number) {
    return Math.max(1, 1.5 * rate);
  }
}
