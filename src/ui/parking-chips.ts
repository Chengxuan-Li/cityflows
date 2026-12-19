import { parkingColor } from '../render/parking';

/**
 * Plan v2, step 7: the parking overlay, one interface chip over the 3D canvas at each garage and
 * lot (roadside spaces are too many to count one by one): a P icon whose ground is how full it is
 * (render/parking.ts `parkingColor`, green to red), then TAKEN/TOTAL, in one box (owner,
 * 2026-12-19). Every frame they follow their facilities; where two would overlap, the larger
 * facility keeps its chip, and none shows once a facility is too far off to tell apart.
 */

export interface ParkingSpot {
  idx: number;
  x: number;
  y: number;
  h: number;
  capacity: number;
}

export const parkingChipRules = {
  /** Metres a chip's pixel may stand for at most: a facility of `fullSpaces` or more shows from
   * `maxMpp`, a smaller one only nearer, down to `minMpp`. */
  maxMpp: 3,
  minMpp: 0.6,
  fullSpaces: 1000,
  charPx: 6.2,
  /** The P icon's square, and the text's padding beside it. */
  iconPx: 16,
  padPx: 10,
  heightPx: 18,
  gapPx: 4,
};

type ToScreen = (spot: { x: number; y: number; h: number }) => { x: number; y: number } | null;

/** Each facility's chip this frame: its text, and where it shows, or null where it is too far off
 * or a larger facility's chip already stands there. */
export function parkingChipsAt(
  spots: readonly ParkingSpot[],
  counts: ArrayLike<number> | null,
  toScreen: ToScreen,
): { text: string; fill: string; at: { x: number; y: number } | null }[] {
  const { charPx, iconPx, padPx, heightPx, gapPx, maxMpp, minMpp, fullSpaces } = parkingChipRules;
  const placed: [number, number, number, number][] = [];
  return spots.map((spot) => {
    const taken = Math.min(counts?.[spot.idx] ?? 0, spot.capacity);
    const text = `${taken}/${spot.capacity}`;
    const fill = `#${parkingColor(taken, spot.capacity).toString(16).padStart(6, '0')}`;
    const at = toScreen(spot);
    const east = at && toScreen({ ...spot, x: spot.x + 10 });
    const mpp =
      at && east ? 10 / Math.max(1e-6, Math.hypot(east.x - at.x, east.y - at.y)) : Infinity;
    const reach = minMpp + (maxMpp - minMpp) * Math.min(1, spot.capacity / fullSpaces);
    if (!at || mpp > reach) return { text, fill, at: null };
    const half = (iconPx + text.length * charPx + padPx) / 2;
    const box: [number, number, number, number] = [
      at.x - half,
      at.y - heightPx / 2,
      at.x + half,
      at.y + heightPx / 2,
    ];
    const clash = placed.some(
      (b) =>
        box[0] < b[2] + gapPx &&
        b[0] < box[2] + gapPx &&
        box[1] < b[3] + gapPx &&
        b[1] < box[3] + gapPx,
    );
    if (clash) return { text, fill, at: null };
    placed.push(box);
    return { text, fill, at };
  });
}

export class ParkingChips {
  private spots: readonly ParkingSpot[] = [];
  private items: { element: HTMLElement; icon: HTMLElement; count: HTMLElement }[] = [];
  private texts: string[] = [];
  private fills: string[] = [];

  constructor(private readonly root: HTMLElement) {}

  /** Shows the counts for this frame; `spots` the facilities, largest first. */
  update(spots: readonly ParkingSpot[], counts: ArrayLike<number> | null, toScreen: ToScreen) {
    if (spots !== this.spots) this.build(spots);
    let shown = 0;
    parkingChipsAt(spots, counts, toScreen).forEach(({ text, fill, at }, i) => {
      const { element, icon, count } = this.items[i]!;
      if (text !== this.texts[i]) count.textContent = this.texts[i] = text;
      if (fill !== this.fills[i]) icon.style.background = this.fills[i] = fill;
      element.hidden = !at;
      if (at) {
        shown++;
        element.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
      }
    });
    this.root.dataset.parkingChips = String(shown);
  }

  clear() {
    if (!this.spots.length) return;
    this.build([]);
    this.root.dataset.parkingChips = '0';
  }

  private build(spots: readonly ParkingSpot[]) {
    this.spots = spots;
    this.root.replaceChildren();
    this.texts = spots.map(() => '');
    this.fills = spots.map(() => '');
    this.items = spots.map(() => {
      const element = document.createElement('span');
      element.className = 'map-parking-chip';
      element.hidden = true;
      const icon = document.createElement('span');
      icon.className = 'map-parking-icon';
      icon.textContent = 'P';
      icon.setAttribute('aria-hidden', 'true');
      const count = document.createElement('span');
      count.className = 'map-parking-count';
      element.append(icon, count);
      this.root.append(element);
      return { element, icon, count };
    });
  }
}
