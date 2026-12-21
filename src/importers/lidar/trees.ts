import type { Vec2 } from '../../geo/vec2';
import { Class, gridAt, type Cloud, type Grid } from './classify';

// TASK-580: tree crowns from the vegetation points, a port of Gheospatial's Canopy
// (EnvironmentalSystemsLab/Gheospatial 4a3eeb8, Reconstruction/Core/Canopy.cs, by the owner's
// grant of 2026-12-21; see NOTICE): a 1 m canopy grid, smoothed, segmented from the highest cell
// down with peaks kept apart in proportion to their height, and each crown checked for support.
// Cells holding a building point take no part, so no crown merges with a roof.

export const treeSettings = {
  minHeightM: 3,
  minCrownPoints: 8,
  minCrownCells: 3,
  /** TASK-582: a vegetation return in a cell next to a roof cell (8-neighbours), from `eaveBelowM`
   * below that roof's lowest building return to `eaveAboveM` above its highest, is the roof's edge
   * (an eave or parapet whose pulse went on to the ground), not a crown. 0 turns the rule off. */
  eaveBelowM: 1.5,
  eaveAboveM: 1,
  /** How many cells from a roof cell the eave rule looks. */
  eaveCells: 1,
  /** A crown centred inside a footprint is kept only if it rises this far above the highest
   * building return within `footprintCells` of its peak (a tree over the house), or, with no
   * building return there, above `footprintBareM` (a roof the classes missed is lower). */
  footprintAboveM: 2,
  footprintCells: 4,
  footprintBareM: 10,
  /** A crown centred outside a footprint but within `nearFootprintM` of it is held to the same
   * test (with no building return near, any height passes). */
  nearFootprintM: 1.5,
  /** ... and must hold this many multiple-return vegetation returns a cell: a tree over a house has
   * 2.6 to 11 at Ithaca, the roofs the classes missed (Cascadilla) 1 or fewer. */
  footprintVotes: 2,
  /** A new peak is suppressed within this share of its height of a higher one (2 to 6 m). */
  peakRadiusPerM: 0.3,
};

export interface Crown {
  pos: Vec2;
  heightM: number;
  /** The crown's diameter, as OSM's `diameter_crown`. */
  crownM: number;
  points: number;
  cells: number;
}

interface Cell {
  x: number;
  y: number;
  ground: number;
  top: number;
  low: number;
  smooth: number;
  vegetation: number;
  roof: boolean;
  /** The lowest and highest building return in the cell. */
  roofLow: number;
  roofHigh: number;
  returns: number[];
  owner?: Cell;
}

const quantile = (values: number[], q: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * q)]!;
};

export function findCrowns(
  cloud: Cloud,
  classes: Uint8Array,
  terrain: Grid,
  /** Whether a crown with its peak here belongs to the caller (the area's box). */
  own: (p: Vec2) => boolean,
  settings: typeof treeSettings = treeSettings,
  /** TASK-582: how far a point lies from the nearest building footprint, 0 inside (Infinity when
   * further than a few metres). A crown centred inside that does not rise clearly above the roof is
   * the roof's edge or a roof the classes missed; a low crown just outside is a porch or an eave. */
  footprintDistance?: (p: Vec2) => number,
): Crown[] {
  const map = new Map<number, Cell>();
  const key = (x: number, y: number) => x * 1000003 + y;
  const cellAt = (j: number) => {
    const x = Math.floor(cloud.x[j]!),
      y = Math.floor(cloud.y[j]!);
    let cell = map.get(key(x, y));
    if (!cell)
      map.set(
        key(x, y),
        (cell = {
          x,
          y,
          ground: gridAt(terrain, x + 0.5, y + 0.5),
          top: 0,
          low: Infinity,
          smooth: 0,
          vegetation: 0,
          roof: false,
          roofLow: Infinity,
          roofHigh: -Infinity,
          returns: [],
        }),
      );
    return cell;
  };
  for (let j = 0; j < cloud.count; j++) {
    if (classes[j] !== Class.building) continue;
    const cell = cellAt(j);
    cell.roof = true;
    cell.roofLow = Math.min(cell.roofLow, cloud.z[j]!);
    cell.roofHigh = Math.max(cell.roofHigh, cloud.z[j]!);
  }
  const eave = (j: number, cell: Cell) => {
    if (!(settings.eaveBelowM > 0 || settings.eaveAboveM > 0)) return false;
    const z = cloud.z[j]!;
    const reach = settings.eaveCells;
    for (let x = cell.x - reach; x <= cell.x + reach; x++)
      for (let y = cell.y - reach; y <= cell.y + reach; y++) {
        const q = map.get(key(x, y));
        if (
          q?.roof &&
          z >= q.roofLow - settings.eaveBelowM &&
          z <= q.roofHigh + settings.eaveAboveM
        )
          return true;
      }
    return false;
  };
  for (let j = 0; j < cloud.count; j++) {
    const cls = classes[j]!;
    if (cls !== Class.low && cls !== Class.medium && cls !== Class.high) continue;
    const cell = cellAt(j);
    if (eave(j, cell)) continue;
    const h = cloud.z[j]! - cell.ground;
    if (h < 1.5) continue;
    cell.top = Math.max(cell.top, h);
    cell.low = Math.min(cell.low, h);
    cell.returns.push(cloud.x[j]!, cloud.y[j]!, cloud.z[j]!);
    if (cloud.numberOfReturns[j]! > 1) cell.vegetation++;
  }
  const nearby = (p: Cell, radius: number) => {
    const out: Cell[] = [];
    for (let x = p.x - radius; x <= p.x + radius; x++)
      for (let y = p.y - radius; y <= p.y + radius; y++) {
        const q = map.get(key(x, y));
        if (q && q.top > 0 && !q.roof) out.push(q);
      }
    return out;
  };
  const distance = (a: Cell, b: Cell) => Math.hypot(a.x - b.x, a.y - b.y);
  const active = [...map.values()].filter((p) => !p.roof && p.top >= settings.minHeightM * 0.65);
  for (const p of active) {
    const near = nearby(p, 1);
    if (near.length >= 3)
      p.smooth = 0.4 * p.top + (0.6 * near.reduce((s, q) => s + q.top, 0)) / near.length;
  }
  // A descending watershed; nearby peaks are suppressed in proportion to the tree's height.
  const groups = new Map<Cell, Cell[]>();
  const order = active
    .filter((p) => p.smooth > 0)
    .sort((a, b) => b.smooth - a.smooth || a.x - b.x || a.y - b.y);
  for (const p of order) {
    let peak: Cell | undefined;
    let bestSmooth = -Infinity;
    for (const q of nearby(p, 1))
      if (
        q.owner &&
        distance(p, q.owner) <= Math.min(10, Math.max(2.5, q.owner.top * 0.48)) &&
        q.smooth > bestSmooth
      ) {
        bestSmooth = q.smooth;
        peak = q.owner;
      }
    if (!peak && p.top >= settings.minHeightM) {
      const r = Math.min(6, Math.max(2, p.top * settings.peakRadiusPerM));
      let nearest = Infinity;
      for (const q of nearby(p, Math.ceil(r)))
        if (q.owner === q && distance(q, p) < r && distance(q, p) < nearest) {
          nearest = distance(q, p);
          peak = q;
        }
      if (!peak && !nearby(p, 1).some((q) => q.smooth > p.smooth)) {
        groups.set(p, []);
        peak = p;
      }
    }
    if (!peak) continue;
    p.owner = peak;
    groups.get(peak)!.push(p);
  }
  const crowns: Crown[] = [];
  for (const [peak, cells] of groups) {
    if (cells.length < 5 || !own({ x: peak.x + 0.5, y: peak.y + 0.5 })) continue;
    const votes = cells.reduce((s, p) => s + p.vegetation, 0);
    const tops = cells.map((p) => p.top);
    const top = quantile(tops, 0.95);
    // Smooth unclassified roofs and isolated high returns are not crowns.
    if (
      top < settings.minHeightM ||
      (votes < 2 &&
        cells.filter((p) => p.top - p.low > 1).length < 2 &&
        top - quantile(tops, 0.2) < 1.15)
    )
      continue;
    const radius = Math.min(Math.sqrt(cells.length / Math.PI), top * 0.45);
    const x = 0.5 + 0.5 * (peak.x + cells.reduce((s, p) => s + p.x, 0) / cells.length),
      y = 0.5 + 0.5 * (peak.y + cells.reduce((s, p) => s + p.y, 0) / cells.length);
    const outline = footprintDistance?.({ x, y }) ?? Infinity;
    if (outline <= settings.nearFootprintM) {
      let roofTop = -Infinity;
      const reach = settings.footprintCells;
      for (let cx = peak.x - reach; cx <= peak.x + reach; cx++)
        for (let cy = peak.y - reach; cy <= peak.y + reach; cy++) {
          const q = map.get(key(cx, cy));
          if (q?.roof) roofTop = Math.max(roofTop, q.roofHigh - q.ground);
        }
      const aboveRoof = Number.isFinite(roofTop)
        ? top > roofTop + settings.footprintAboveM
        : top > (outline === 0 ? settings.footprintBareM : 0);
      if (!aboveRoof || votes < settings.footprintVotes * cells.length) continue;
    }
    const z = gridAt(terrain, x, y);
    // Returns in this watershed inside the fitted sphere, with half a cell of tolerance: trunk
    // and understorey hits far below the crown do not count.
    const centreZ = z + top - radius;
    const r2 = (radius + 0.5) ** 2;
    let support = 0,
      occupied = 0;
    for (const cell of cells) {
      const before = support;
      for (let k = 0; k < cell.returns.length; k += 3) {
        const dx = cell.returns[k]! - x,
          dy = cell.returns[k + 1]! - y,
          dz = cell.returns[k + 2]! - centreZ;
        if (dx * dx + dy * dy + dz * dz <= r2) support++;
      }
      if (support > before) occupied++;
    }
    if (
      settings.minCrownPoints > 0 &&
      (support < settings.minCrownPoints || occupied < settings.minCrownCells)
    )
      continue;
    crowns.push({
      pos: { x, y },
      heightM: top,
      crownM: 2 * radius,
      points: support,
      cells: occupied,
    });
  }
  return crowns.sort((a, b) => a.pos.x - b.pos.x || a.pos.y - b.pos.y);
}
