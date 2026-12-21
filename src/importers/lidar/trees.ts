import type { Vec2 } from '../../geo/vec2';
import { Class, gridAt, type Cloud, type Grid } from './classify';

// TASK-580: tree crowns from the vegetation points, a port of Gheospatial's Canopy
// (EnvironmentalSystemsLab/Gheospatial 4a3eeb8, Reconstruction/Core/Canopy.cs, by the owner's
// grant of 2026-12-21; see NOTICE): a 1 m canopy grid, smoothed, segmented from the highest cell
// down with peaks kept apart in proportion to their height, and each crown checked for support.
// Cells holding a building point take no part, so no crown merges with a roof.

export const treeSettings = { minHeightM: 3, minCrownPoints: 8, minCrownCells: 3 };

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
          returns: [],
        }),
      );
    return cell;
  };
  for (let j = 0; j < cloud.count; j++) {
    const cls = classes[j]!;
    if (cls === Class.building) cellAt(j).roof = true;
    if (cls !== Class.low && cls !== Class.medium && cls !== Class.high) continue;
    const cell = cellAt(j);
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
      const r = Math.min(6, Math.max(2, p.top * 0.23));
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
