/**
 * Plan v2, step 7: the parking overlay's counts, TAKEN/TOTAL, as small interface chips over the 3D
 * canvas at each garage and lot (roadside spaces are too many to count one by one). Every frame
 * they follow their facilities; where two would overlap, the larger facility keeps its chip, and
 * none shows once a facility is too far off to tell apart.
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
  padPx: 10,
  heightPx: 16,
  gapPx: 4,
};

type ToScreen = (spot: { x: number; y: number; h: number }) => { x: number; y: number } | null;

/** Each facility's chip this frame: its text, and where it shows, or null where it is too far off
 * or a larger facility's chip already stands there. */
export function parkingChipsAt(
  spots: readonly ParkingSpot[],
  counts: ArrayLike<number> | null,
  toScreen: ToScreen,
): { text: string; at: { x: number; y: number } | null }[] {
  const { charPx, padPx, heightPx, gapPx, maxMpp, minMpp, fullSpaces } = parkingChipRules;
  const taken: [number, number, number, number][] = [];
  return spots.map((spot) => {
    const text = `${Math.min(counts?.[spot.idx] ?? 0, spot.capacity)}/${spot.capacity}`;
    const at = toScreen(spot);
    const east = at && toScreen({ ...spot, x: spot.x + 10 });
    const mpp =
      at && east ? 10 / Math.max(1e-6, Math.hypot(east.x - at.x, east.y - at.y)) : Infinity;
    const reach = minMpp + (maxMpp - minMpp) * Math.min(1, spot.capacity / fullSpaces);
    if (!at || mpp > reach) return { text, at: null };
    const half = (text.length * charPx + padPx) / 2;
    const box: [number, number, number, number] = [
      at.x - half,
      at.y - heightPx / 2,
      at.x + half,
      at.y + heightPx / 2,
    ];
    const clash = taken.some(
      (b) =>
        box[0] < b[2] + gapPx &&
        b[0] < box[2] + gapPx &&
        box[1] < b[3] + gapPx &&
        b[1] < box[3] + gapPx,
    );
    if (clash) return { text, at: null };
    taken.push(box);
    return { text, at };
  });
}

export class ParkingChips {
  private spots: readonly ParkingSpot[] = [];
  private elements: HTMLElement[] = [];
  private texts: string[] = [];

  constructor(private readonly root: HTMLElement) {}

  /** Shows the counts for this frame; `spots` the facilities, largest first. */
  update(spots: readonly ParkingSpot[], counts: ArrayLike<number> | null, toScreen: ToScreen) {
    if (spots !== this.spots) this.build(spots);
    let shown = 0;
    parkingChipsAt(spots, counts, toScreen).forEach(({ text, at }, i) => {
      const element = this.elements[i]!;
      if (text !== this.texts[i]) element.textContent = this.texts[i] = text;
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
    this.elements = spots.map(() => {
      const element = document.createElement('span');
      element.className = 'map-parking-chip';
      element.hidden = true;
      this.root.append(element);
      return element;
    });
  }
}
