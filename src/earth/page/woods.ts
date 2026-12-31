/** When the trees of the woods grow. A tile's wood is flat until then, as the map has it round the tiles
 * that stand: with trees on some of them alone it would end in a straight line. Pure numbers. */

/** They wait so long for the last tiles, ms: on a slow link trees here and there are better than none. */
const PATIENCE_MS = 4000;
/** So far above where a flight ends its tiles fill the view. */
const FILLED = 0.5;

export interface Coming {
  /** Tiles with buildings that are on their way. */
  pending: number;
  /** Where a flight ends, if there is one. */
  endZoom?: number | undefined;
}

export class Woods {
  private since: number | undefined;
  private grow = false;

  /** Whether they stand in this frame; `near`: the buildings do. Once they stand they stay, and those of
   * further tiles come with them. */
  stand(now: number, near: boolean, zoom: number, { pending, endZoom }: Coming): boolean {
    if (!near) {
      this.since = undefined;
      return (this.grow = false);
    }
    this.since ??= now;
    const filled = endZoom === undefined || zoom >= endZoom - FILLED;
    return (this.grow ||= (!pending && filled) || now - this.since > PATIENCE_MS);
  }
}
