import type { Occupancy } from './labels';
import type { LayerVisibility } from './types';
import { vehicleLabelKinds, type VehicleLabelKind } from './vehicle-describe';

/**
 * TASK-594: labels on moving vehicles (trains, S-Bahn, metro, trams and aircraft), laid out on
 * screen every frame. A label is a chip held above its vehicle on a short leader, in the
 * callouts' manner (`callout-layout.ts`), and takes part in the map's overlap rule: it keeps
 * clear of what was placed before it in `occupied` (the icons, the callouts and the names above
 * it in rank) and of the other vehicle labels; the names below it (minor streets, landforms) are
 * not in `occupied` and it may cover them.
 *
 * A label holds still in its place on screen relative to its vehicle: a label shown keeps its
 * slot while that stays free, and is laid out before any new one. A new label shows once its
 * vehicle has had a free slot for `showMs`; a label that loses every slot hides at once and waits
 * `holdMs` before it may show again, so two vehicles passing do not make their labels blink.
 * Nearer vehicles (fewer metres to a pixel) come first. The count is capped by the view's area,
 * and a vehicle shows a label up to `maxMpp` metres a pixel, keeping it up to `hideFactor` times
 * that.
 */

/** Each kind's label layer: its switch in Show, Labels. */
export const vehicleLabelLayers = {
  train: 'trainLabels',
  sbahn: 'sbahnLabels',
  metro: 'metroLabels',
  tram: 'tramLabels',
  aircraft: 'aircraftLabels',
} as const satisfies Record<VehicleLabelKind, keyof LayerVisibility>;

/** The kinds whose labels `layers` shows. */
export const shownVehicleLabels = (layers: LayerVisibility) =>
  new Set(vehicleLabelKinds.filter((kind) => layers[vehicleLabelLayers[kind]]));

export interface VehicleAnchor {
  key: string;
  kind: VehicleLabelKind;
  text: string;
  /** The vehicle's point on screen, in pixels. */
  x: number;
  y: number;
  /** Metres per pixel at the vehicle: its distance in 3D, the map scale in 2D. */
  mpp: number;
}

export interface VehicleSlot {
  leaderPx: number;
  side: 'centre' | 'right' | 'left';
}

export interface PlacedVehicleLabel {
  key: string;
  kind: VehicleLabelKind;
  text: string;
  /** The vehicle's point on screen this frame. */
  x: number;
  y: number;
  slot: VehicleSlot;
  width: number;
  height: number;
  /** The chip's top-left corner from the vehicle's point, in pixels. */
  dx: number;
  dy: number;
  /** When it showed, in the layout's clock (ms). */
  shownAt: number;
}

export const vehicleLabelRules = {
  heightPx: 18,
  /** Geist Mono at 10 px, 0.02 em apart: 6.2 px a character; a 4 px bar of the kind's colour,
   * and 5 px either side of the text and a 1 px border. */
  charPx: 6.2,
  padPx: 6,
  barPx: 4,
  maxChars: 30,
  leaders: [12, 26, 40],
  sides: ['centre', 'right', 'left'] as const,
  /** The leader reaches a chip off to one side this far in from its end. */
  insetPx: 8,
  paddingPx: 2,
  showMs: 250,
  holdMs: 700,
  /** At most one label for this many square pixels of the view, and this many in all. */
  areaPx: 240 * 140,
  maxCount: 40,
  maxMpp: { train: 2.5, sbahn: 2.5, metro: 2.5, tram: 1.6, aircraft: 6 } as Record<
    VehicleLabelKind,
    number
  >,
  hideFactor: 1.25,
  /** A label shown keeps its slot this far outside the view, so it does not blink at the edge. */
  marginPx: 40,
};

const r = vehicleLabelRules;
const slots: VehicleSlot[] = r.leaders.flatMap((leaderPx) =>
  r.sides.map((side) => ({ leaderPx, side })),
);
const sameSlot = (a: VehicleSlot, b: VehicleSlot) => a.leaderPx === b.leaderPx && a.side === b.side;
const kindRank = new Map(vehicleLabelKinds.map((k, i) => [k, i]));

/** The text as the chip shows it: shortened to `maxChars` with an ellipsis. */
export function vehicleLabelText(text: string) {
  const chars = Array.from(text.trim());
  return chars.length > r.maxChars ? `${chars.slice(0, r.maxChars - 1).join('')}…` : chars.join('');
}

export const vehicleLabelWidth = (text: string) =>
  Math.ceil(2 * r.padPx + r.barPx + Array.from(text).length * r.charPx);

/** The chip's box for a vehicle at (x, y) and a slot: [minX, minY, maxX, maxY] on screen. */
export function vehicleSlotBox(x: number, y: number, width: number, slot: VehicleSlot) {
  const left =
    slot.side === 'centre'
      ? x - width / 2
      : slot.side === 'right'
        ? x - r.insetPx
        : x - width + r.insetPx;
  const bottom = y - slot.leaderPx;
  return [left, bottom - r.heightPx, left + width, bottom];
}

interface Tracked {
  slot: VehicleSlot | null;
  shownAt: number | null;
  /** Since when it has had a free slot without showing; null while it has none. */
  freeSince: number | null;
  /** It may not show again before this. */
  blockedUntil: number;
  seenAt: number;
}

/** The vehicle labels' layout from frame to frame (the state of the rules above). */
export class VehicleLabelLayout {
  private readonly tracked = new Map<string, Tracked>();
  /** Whether a label waits to show: frames must go on for it. */
  pending = false;

  /** Lays out the labels of `anchors` for one frame on `occupied`, adding each chip and its
   * leader to it. While `held` (the user holds the camera) no new label shows. */
  place(
    anchors: readonly VehicleAnchor[],
    occupied: Occupancy,
    view: { width: number; height: number },
    nowMs: number,
    held = false,
  ): PlacedVehicleLabel[] {
    const cap = Math.min(r.maxCount, Math.floor((view.width * view.height) / r.areaPx));
    const list: { anchor: VehicleAnchor; state: Tracked }[] = [];
    for (const anchor of anchors) {
      let state = this.tracked.get(anchor.key);
      const shown = state?.shownAt != null;
      const margin = shown ? r.marginPx : 0;
      if (
        anchor.mpp > r.maxMpp[anchor.kind] * (shown ? r.hideFactor : 1) ||
        anchor.x < -margin ||
        anchor.y < -margin ||
        anchor.x > view.width + margin ||
        anchor.y > view.height + margin
      )
        continue;
      if (!state) {
        state = { slot: null, shownAt: null, freeSince: null, blockedUntil: -Infinity, seenAt: 0 };
        this.tracked.set(anchor.key, state);
      }
      state.seenAt = nowMs;
      list.push({ anchor, state });
    }
    list.sort(
      (a, b) =>
        Number(b.state.shownAt !== null) - Number(a.state.shownAt !== null) ||
        a.anchor.mpp - b.anchor.mpp ||
        kindRank.get(a.anchor.kind)! - kindRank.get(b.anchor.kind)! ||
        (a.anchor.key < b.anchor.key ? -1 : a.anchor.key > b.anchor.key ? 1 : 0),
    );
    const placed: PlacedVehicleLabel[] = [];
    this.pending = false;
    const hide = (state: Tracked) => {
      if (state.shownAt !== null) state.blockedUntil = nowMs + r.holdMs;
      state.shownAt = null;
      state.freeSince = null;
    };
    for (const { anchor, state } of list) {
      const shown = state.shownAt !== null;
      if (placed.length >= cap || (!shown && (held || nowMs < state.blockedUntil))) {
        if (shown) hide(state);
        else state.freeSince = null;
        if (!held && placed.length < cap) this.pending = true;
        continue;
      }
      const text = vehicleLabelText(anchor.text);
      const width = vehicleLabelWidth(text);
      const order = state.slot
        ? [state.slot, ...slots.filter((s) => !sameSlot(s, state.slot!))]
        : slots;
      let free: { slot: VehicleSlot; box: number[]; leader: number[] } | null = null;
      for (const slot of order) {
        const box = vehicleSlotBox(anchor.x, anchor.y, width, slot);
        const chip = [
          box[0]! - r.paddingPx,
          box[1]! - r.paddingPx,
          box[2]! + r.paddingPx,
          box[3]! + r.paddingPx,
        ];
        const leader = [anchor.x - 1, box[3]!, anchor.x + 1, anchor.y];
        if (occupied.free(chip) && occupied.free(leader)) {
          free = { slot, box: chip, leader };
          break;
        }
      }
      if (!free) {
        hide(state);
        continue;
      }
      if (!shown) {
        state.freeSince ??= nowMs;
        if (nowMs - state.freeSince < r.showMs) {
          this.pending = true;
          continue;
        }
        state.shownAt = nowMs;
      }
      state.slot = free.slot;
      occupied.add(free.box);
      occupied.add(free.leader);
      const box = vehicleSlotBox(anchor.x, anchor.y, width, free.slot);
      placed.push({
        key: anchor.key,
        kind: anchor.kind,
        text,
        x: anchor.x,
        y: anchor.y,
        slot: free.slot,
        width,
        height: r.heightPx,
        dx: box[0]! - anchor.x,
        dy: box[1]! - anchor.y,
        shownAt: state.shownAt!,
      });
    }
    // A vehicle out of view, too far or gone loses its label; one long gone is forgotten.
    for (const [key, state] of this.tracked) {
      if (state.seenAt === nowMs) continue;
      hide(state);
      if (nowMs - state.seenAt > 10_000) this.tracked.delete(key);
    }
    return placed;
  }

  /** Forgets every label (a new city, or all vehicle labels switched off). */
  clear() {
    this.tracked.clear();
    this.pending = false;
  }
}
