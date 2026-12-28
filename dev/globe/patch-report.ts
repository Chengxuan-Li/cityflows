// Prototype (not for main): what became of the patches (patches.ts), over all the tiles that are
// built. Each tile reports on its own patches when it is built (assemble.ts); one that only had to be
// painted anew for them is reported on here, by its picks. No DOM, no three.js.
import type { Pick as Picked } from './assemble';
import {
  lonLatToUnit,
  tileKey,
  tileOfUnit,
  toLocal,
  type TileFrame,
  type TileId,
} from './overture';
import {
  touches,
  wholeReport,
  type AppliedPatch,
  type PatchReport,
  type PatchSet,
  type TilePatches,
  type UnmatchedPatch,
} from './patches';

/** A tile's report, and the patches it is about (`TilePatches.hash`). */
export interface TileReport extends PatchReport {
  hash: string;
}

const tileAt = (anchor: [number, number]) => tileOfUnit(...lonLatToUnit(...anchor));

/** Metres from a point to a ring (x and y in turn), 0 inside. */
function awayFrom(ring: readonly number[], x: number, y: number) {
  let inside = false,
    least = Infinity;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const [ax, ay, bx, by] = [ring[j]!, ring[j + 1]!, ring[i]!, ring[i + 1]!];
    const dx = bx - ax,
      dy = by - ay;
    const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
    const t = Math.min(1, Math.max(0, along));
    least = Math.min(least, Math.hypot(ax + t * dx - x, ay + t * dy - y));
    if (ay > y !== by > y && x < (dx * (y - ay)) / dy + ax) inside = !inside;
  }
  return inside ? 0 : least;
}

/** The report of a zoom-14 tile whose geometry stays under new patches. The buildings it draws tell
 * it, so of a building that a tile beside it draws it says `no-object`, which `wholeReport` drops. */
export function reportOf(
  frame: TileFrame,
  picks: readonly Picked[],
  { patches, hash }: TilePatches,
): TileReport {
  const { tile, sideM } = frame;
  const drawn = new Map<string, Picked[]>();
  for (const pick of picks) {
    const ref = pick.ref.replace(/#\d+$/, '');
    drawn.set(ref, [...(drawn.get(ref) ?? []), pick]);
  }
  const applied: AppliedPatch[] = [],
    unmatched: UnmatchedPatch[] = [];
  for (const patch of patches) {
    if (!touches(patch, tile)) continue;
    const { ref, anchor } = patch;
    const said = { file: patch.file.id, ref, anchor };
    const { x, y } = toLocal(frame, lonLatToUnit(...anchor));
    const missed = (reason: UnmatchedPatch['reason'], among: readonly Picked[]) => {
      let nearest: UnmatchedPatch['nearest'];
      for (const pick of among) {
        const distanceM = Math.round(awayFrom(pick.ring, x, y) * 10) / 10;
        if (!nearest || distanceM < nearest.distanceM) nearest = { ref: pick.ref, distanceM };
      }
      unmatched.push({ ...said, tile: tileKey(tile), reason, ...(nearest && { nearest }) });
    };
    const found = drawn.get(ref);
    if (found) {
      const parted = found.findLast((pick) => pick.parts > 0);
      applied.push({
        ...said,
        ...(parted && { parts: { total: parted.parts, ownHeight: parted.ownHeight } }),
      });
      // As `outgrows` of assemble.ts: past the eight tiles round this one.
      const far = 1.5 * sideM;
      if (found.some(({ box }) => box.some((side) => Math.abs(side) > far)))
        missed('too-large', found);
    } else if (tileKey(tileAt(anchor)) === tileKey(tile)) missed('no-object', picks);
  }
  return { hash, applied, unmatched };
}

/** What the page says of its patches. */
export interface PatchOverview {
  applied: AppliedPatch[];
  /** `provisional`: a tile beside the anchor's is not built, and may turn out to have the object. */
  unmatched: (UnmatchedPatch & { provisional: boolean })[];
  /** Patches that no built tile has said anything of: theirs is not built. */
  waiting: number;
}

/** The reports of the built tiles as one. `built` says whether a zoom-14 tile is, with the patches in
 * force. */
export function overviewOf(
  { files }: PatchSet,
  reports: readonly PatchReport[],
  built: (tile: TileId) => boolean,
): PatchOverview {
  const { applied, unmatched } = wholeReport(reports);
  const key = (file: string, ref: string, anchor: [number, number]) =>
    JSON.stringify([file, ref, anchor]);
  const said = new Set(
    [...applied, ...unmatched].map(({ file, ref, anchor }) => key(file, ref, anchor)),
  );
  const all = new Set(
    files.flatMap(({ header, patches }) =>
      patches.map(({ ref, anchor }) => key(header.id, ref, anchor)),
    ),
  );
  const alone = (anchor: [number, number]) => {
    const { z, x, y } = tileAt(anchor);
    return [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => !built({ z, x: x + dx, y: y + dy })));
  };
  return {
    applied,
    unmatched: unmatched.map((patch) => ({
      ...patch,
      provisional: patch.reason === 'no-object' && alone(patch.anchor),
    })),
    waiting: [...all].filter((patch) => !said.has(patch)).length,
  };
}
