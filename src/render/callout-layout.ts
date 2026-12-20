import type { Occupancy } from './labels';

/**
 * Plan v2, step 5 (owner, 2026-12-19): a callout names a landmark or key place with a chip in the
 * interface's map-chip style, held above its point on a thin vertical leader. Each anchor tries
 * leader heights and sides in order and takes the first slot clear of the chips, icons and names
 * placed before it; the slot it had at the last placement is tried first, so chips do not jump
 * about as the camera settles in new places.
 */

export interface CalloutAnchor {
  key: string;
  text: string;
  /** The anchor's point on screen, in pixels. */
  x: number;
  y: number;
  /** The leader starts this far above the point (over an icon drawn there). */
  baseLiftPx: number;
}

/** Where a chip sits from its anchor: its leader's height, and which way it runs from it. */
export interface CalloutSlot {
  leaderPx: number;
  side: 'centre' | 'right' | 'left';
}

export interface PlacedCallout {
  key: string;
  text: string;
  slot: CalloutSlot;
  width: number;
  height: number;
  /** The chip's top-left corner from the anchor's point, in pixels. */
  dx: number;
  dy: number;
}

export const calloutRules = {
  heightPx: 20,
  /** Geist Mono at 10 px, uppercase, 0.1 em apart: 7 px a character, and 8 px either side. */
  charPx: 7,
  padPx: 8,
  maxChars: 28,
  /** The leader reaches the chip this far in from its side, for a chip off to one side. */
  insetPx: 10,
  leaders: [24, 40, 60],
  sides: ['centre', 'right', 'left'] as const,
  paddingPx: 3,
};

/** The text as the chip shows it: shortened to `maxChars` with an ellipsis. */
export function calloutText(text: string) {
  const chars = Array.from(text.trim());
  return chars.length > calloutRules.maxChars
    ? `${chars.slice(0, calloutRules.maxChars - 1).join('')}…`
    : chars.join('');
}

export const calloutWidth = (text: string) =>
  2 * calloutRules.padPx + Array.from(text).length * calloutRules.charPx;

/** The chip's box for an anchor and a slot: [minX, minY, maxX, maxY] on screen. */
export function slotBox(anchor: CalloutAnchor, width: number, slot: CalloutSlot) {
  const r = calloutRules;
  const left =
    slot.side === 'centre'
      ? anchor.x - width / 2
      : slot.side === 'right'
        ? anchor.x - r.insetPx
        : anchor.x - width + r.insetPx;
  const bottom = anchor.y - anchor.baseLiftPx - slot.leaderPx;
  return [
    Math.round(left),
    Math.round(bottom - r.heightPx),
    Math.round(left + width),
    Math.round(bottom),
  ];
}

const sameSlot = (a: CalloutSlot, b: CalloutSlot) => a.leaderPx === b.leaderPx && a.side === b.side;

/** Lays out the anchors in order on `occupied`, adding each chip and its leader to it. An anchor
 * with no free slot gets no callout. */
export function layoutCallouts(
  anchors: readonly CalloutAnchor[],
  occupied: Occupancy,
  previous: ReadonlyMap<string, CalloutSlot> = new Map(),
): PlacedCallout[] {
  const r = calloutRules;
  const slots: CalloutSlot[] = r.leaders.flatMap((leaderPx) =>
    r.sides.map((side) => ({ leaderPx, side })),
  );
  const result: PlacedCallout[] = [];
  for (const anchor of anchors) {
    const text = calloutText(anchor.text);
    const width = calloutWidth(text);
    const before = previous.get(anchor.key);
    const order = before ? [before, ...slots.filter((s) => !sameSlot(s, before))] : slots;
    for (const slot of order) {
      const [minX, minY, maxX, maxY] = slotBox(anchor, width, slot);
      const chip = [
        minX! - r.paddingPx,
        minY! - r.paddingPx,
        maxX! + r.paddingPx,
        maxY! + r.paddingPx,
      ];
      const leader = [anchor.x - 1, maxY!, anchor.x + 1, anchor.y - anchor.baseLiftPx];
      if (!occupied.free(chip) || !occupied.free(leader)) continue;
      occupied.add(chip);
      occupied.add(leader);
      result.push({
        key: anchor.key,
        text,
        slot,
        width,
        height: r.heightPx,
        dx: minX! - anchor.x,
        dy: minY! - anchor.y,
      });
      break;
    }
  }
  return result;
}
