// TASK-581: what stands on the drawn ground, scored against the survey's held-out returns, with
// today's terrain and with the LiDAR ground set into it (terrain.insets). Called by run.ts once
// every area has run, on the city it writes.
//
//   ground   the drawn surface (graded, as the 3D view draws it) against held-out ground returns
//   seam     the band where the LiDAR ground eases into today's: its slope against the steeper
//            source's, and the step at the inset's edge
//   roofs    held-out roof returns against the roof drawn for the held-out fit, on the drawn base
//            (absolute: the base is `buildingBase` on the drawn terrain, not the fit's ground)
//   trees    the drawn ground at each crown against the LiDAR ground there
//   roads    at-grade centrelines every 10 m against held-out ground returns within 1.5 m
//   correction  today's surface minus the LiDAR ground on measured 2 m nodes, by OSM land cover
//            and today's slope: what a surface-model correction would learn from (measured only)
// TASK-587: ground, roofs, trees and roads for the box and, apart, for the margin out to the grown
// box (TASK-586's fit extent, now the inset's LiDAR ground too); the seam outside the grown box;
// roofs drawn in their parts, as apply.ts writes them.
import { createHash } from 'node:crypto';
import { cumulativeLengths, pointAtDistance, pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { nodeSurfaceAt, type GroundGrid } from '../../src/importers/lidar/ground';
import {
  surfaceAt,
  surfaceOf,
  roofed,
  type BuildingFit,
  type RoofFit,
} from '../../src/importers/lidar/roofs';
import { compile } from '../../src/network';
import { buildingBase } from '../../src/render3d/footing';
import { cityHeights, gradeAt, heightAt, raisedRoad } from '../../src/render3d/heights';
import { buildRoof } from '../../src/render3d/roofs';
import { createTerrain, type Terrain } from '../../src/render3d/terrain';
import type { City, ContextAreaFeature } from '../../src/schema';

type Placed = { feature: ContextAreaFeature; fit: BuildingFit; points: Vec2[]; zs: number[] };
type Rooted = { pos: Vec2; ground: number };

export interface PlaceInput {
  name: string;
  /** The area's box. */
  ring: Vec2[];
  /** The box grown by the fit's pad: the inset's LiDAR ground; its band lies outside. */
  extent: Vec2[];
  /** Held-out ground returns in the grown box, x, y, z in the city's frame. */
  heldGround: number[];
  /** Held-out fits with their held-out roof returns, in the feature's frame: the box's buildings
   * and the margin's. */
  roofs: Placed[];
  marginRoofs: Placed[];
  /** Crowns with the LiDAR ground at each: the box's and the margin's. */
  crowns: Rooted[];
  marginCrowns: Rooted[];
  /** The area's LiDAR ground (not held out), over its inset. */
  lidar: GroundGrid;
}

const median = (v: number[]) =>
  v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]! : NaN;
const quantile = (v: number[], q: number) =>
  v.length ? [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))]! : NaN;
const r2 = (v: number) => (Number.isFinite(v) ? +v.toFixed(2) : null);
const r3 = (v: number) => (Number.isFinite(v) ? +v.toFixed(3) : null);
const stats = (v: number[]) => ({
  n: v.length,
  median: r2(median(v.map(Math.abs))),
  p90: r2(quantile(v.map(Math.abs), 0.9)),
  bias: r2(median(v)),
});
const hash = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? [...v] : v)))
    .digest('hex');

function drawnRoof(feature: ContextAreaFeature, f: RoofFit) {
  const top = Math.round(f.topM * 10) / 10,
    rise = Math.round((f.topM - f.eaveM) * 10) / 10;
  const drawn = buildRoof(roofed(feature, f, top, rise));
  return surfaceOf(drawn.roof.getAttribute('position').array as Float32Array);
}

/** TASK-587: the roof as apply.ts writes it and the 3D view draws it, the parts' roofs where the
 * fit split the building, as the highest of them over a point (NaN off the roof). */
function drawnRoofs(feature: ContextAreaFeature, fit: BuildingFit) {
  const surfaces = fit.parts
    ? fit.parts.map((p) => drawnRoof({ ...feature, rings: p.rings }, p.fit))
    : [drawnRoof(feature, fit.fit!)];
  return (x: number, y: number) => {
    let h = NaN;
    for (const surface of surfaces) {
      const v = surfaceAt(surface, x, y);
      if (v > h || Number.isNaN(h)) h = v;
    }
    return h;
  };
}

/** Roofs in place: held-out roof returns against the drawn roof on the drawn base, per building
 * the median, for buildings with 5 or more returns under the roof. `wholeRoof`: TASK-581's
 * reading, the whole outline's roof even where the fit split it (TASK-583 to TASK-586 compare
 * with it). */
function roofsInPlace(placed: Placed[], today: Terrain, next: Terrain) {
  const roofs = {
    today: [] as number[],
    next: [] as number[],
    onFitGround: [] as number[],
    wholeRoof: [] as number[],
  };
  const baseShift = { today: [] as number[], next: [] as number[] };
  for (const { feature, fit, points, zs } of placed) {
    const roofAt = drawnRoofs(feature, fit),
      whole = drawnRoof(feature, fit.fit!);
    const baseToday = buildingBase(feature.rings, today),
      baseNext = buildingBase(feature.rings, next);
    baseShift.today.push(baseToday - fit.ground);
    baseShift.next.push(baseNext - fit.ground);
    const per = {
      today: [] as number[],
      next: [] as number[],
      fitGround: [] as number[],
      whole: [] as number[],
    };
    points.forEach((p, k) => {
      const w = surfaceAt(whole, p.x, p.y);
      if (!Number.isNaN(w)) per.whole.push(baseNext + w - zs[k]!);
      const h = roofAt(p.x, p.y);
      if (Number.isNaN(h)) return;
      per.today.push(baseToday + h - zs[k]!);
      per.next.push(baseNext + h - zs[k]!);
      per.fitGround.push(fit.ground + h - zs[k]!);
    });
    if (per.whole.length >= 5) roofs.wholeRoof.push(median(per.whole));
    if (per.next.length < 5) continue;
    roofs.today.push(median(per.today));
    roofs.next.push(median(per.next));
    roofs.onFitGround.push(median(per.fitGround));
  }
  return {
    today: stats(roofs.today),
    next: stats(roofs.next),
    onFitGround: stats(roofs.onFitGround),
    nextWholeRoof: stats(roofs.wholeRoof),
    baseMinusFitGround: { today: stats(baseShift.today), next: stats(baseShift.next) },
  };
}

/** Held-out ground returns by 2 m bucket. */
function buckets(xyz: number[]) {
  const map = new Map<string, number[]>();
  for (let k = 0; k < xyz.length; k += 3) {
    const key = `${Math.floor(xyz[k]! / 2)},${Math.floor(xyz[k + 1]! / 2)}`;
    let list = map.get(key);
    if (!list) map.set(key, (list = []));
    list.push(k);
  }
  return (p: Vec2, radius: number) => {
    const out: number[] = [];
    for (let i = Math.floor((p.x - radius) / 2); i <= Math.floor((p.x + radius) / 2); i++)
      for (let j = Math.floor((p.y - radius) / 2); j <= Math.floor((p.y + radius) / 2); j++)
        for (const k of map.get(`${i},${j}`) ?? [])
          if (Math.hypot(xyz[k]! - p.x, xyz[k + 1]! - p.y) <= radius) out.push(xyz[k + 2]!);
    return out;
  };
}

/** OSM land cover at a point: what a correction model could know where no survey flew. */
function coverOf(features: City['context'] extends infer C ? NonNullable<C>['features'] : never) {
  const areas = features
    .filter((f): f is ContextAreaFeature => f.kind === 'area')
    .map((f) => {
      const xs = f.rings[0]!.map((p) => p.x),
        ys = f.rings[0]!.map((p) => p.y);
      const cover =
        f.class === 'building'
          ? 'building'
          : f.class === 'water'
            ? 'water'
            : f.class === 'green' && /wood|forest|scrub/.test(f.sub ?? '')
              ? 'wood'
              : f.class === 'green'
                ? 'green'
                : undefined;
      return {
        f,
        cover,
        box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      };
    })
    .filter((a) => a.cover);
  const rank = ['building', 'water', 'wood', 'green'];
  return (p: Vec2) => {
    let best: string | undefined;
    for (const a of areas)
      if (
        p.x >= a.box[0]! &&
        p.x <= a.box[2]! &&
        p.y >= a.box[1]! &&
        p.y <= a.box[3]! &&
        (!best || rank.indexOf(a.cover!) < rank.indexOf(best)) &&
        a.f.rings.some((r, k) => (k === 0) === pointInPolygon(p, r))
      )
        best = a.cover;
    return best ?? 'open';
  };
}

const slopeAt = (terrain: Terrain, p: Vec2) =>
  Math.hypot(
    terrain.surfaceAt(p.x + 1, p.y) - terrain.surfaceAt(p.x - 1, p.y),
    terrain.surfaceAt(p.x, p.y + 1) - terrain.surfaceAt(p.x, p.y - 1),
  ) / 2;
const slopeBand = (s: number) =>
  s < 0.05 ? '<5%' : s < 0.15 ? '5-15%' : s < 0.3 ? '15-30%' : '>=30%';

export function placeScores(today: City, next: City, inputs: PlaceInput[]) {
  const t0 = performance.now();
  const before = compile(today),
    after = compile(next);
  if (!before.ok || !after.ok) throw new Error('The Ithaca city does not compile');
  const network = { identical: hash(before) === hash(after) };
  const t1 = performance.now();
  const drawnToday = cityHeights(before.compiled, today),
    drawnNext = cityHeights(after.compiled, next);
  const t2 = performance.now();
  const rawToday = createTerrain(today.terrain),
    rawNext = createTerrain(next.terrain);
  const cover = coverOf(today.context?.features ?? []);
  const insets = next.terrain?.insets ?? [];

  const areas = inputs.map((input) => {
    const inside = (p: Vec2) => pointInPolygon(p, input.ring);
    const inMargin = (p: Vec2) => !inside(p) && pointInPolygon(p, input.extent);
    // Ground, the box's and the margin's.
    const groundSet = () => ({
      today: [] as number[],
      next: [] as number[],
      nextRaw: [] as number[],
      /** Where road grading moved the drawn ground more than 5 cm, and where it did not. */
      graded: [] as number[],
      ungraded: [] as number[],
    });
    const boxGround = groundSet(),
      marginGround = groundSet();
    const xyz = input.heldGround;
    for (let k = 0; k < xyz.length; k += 3) {
      const x = xyz[k]!,
        y = xyz[k + 1]!,
        z = xyz[k + 2]!;
      const ground = inside({ x, y }) ? boxGround : marginGround;
      ground.today.push(drawnToday.terrain.surfaceAt(x, y) - z);
      ground.next.push(drawnNext.terrain.surfaceAt(x, y) - z);
      ground.nextRaw.push(rawNext.surfaceAt(x, y) - z);
      const moved = Math.abs(drawnNext.terrain.surfaceAt(x, y) - rawNext.surfaceAt(x, y)) > 0.05;
      (moved ? ground.graded : ground.ungraded).push(drawnNext.terrain.surfaceAt(x, y) - z);
    }
    const groundStats = (g: ReturnType<typeof groundSet>) => ({
      today: stats(g.today),
      next: stats(g.next),
      nextUngraded: stats(g.nextRaw),
      whereGraded: stats(g.graded),
      whereNotGraded: stats(g.ungraded),
    });

    // Seam: the band of this area's inset, on a 1 m lattice, slopes from 1 m differences.
    // The area's own inset: its LiDAR grid spans the inset's box (run.ts builds both on `insetBox`).
    const inset = insets.find(
      (i) =>
        Math.abs(input.lidar.x0 - i.originM.x) < 1e-6 &&
        Math.abs(input.lidar.y0 - i.originM.y) < 1e-6,
    );
    const excess: number[] = [];
    let steeper = 0,
      band = 0,
      edgeStep = 0;
    if (inset) {
      const x0 = inset.originM.x,
        y0 = inset.originM.y,
        x1 = x0 + (inset.cols - 1) * inset.cellM,
        y1 = y0 + (inset.rows - 1) * inset.cellM;
      const lidarSlope = (p: Vec2) =>
        Math.hypot(
          nodeSurfaceAt(input.lidar, p.x + 0.5, p.y) - nodeSurfaceAt(input.lidar, p.x - 0.5, p.y),
          nodeSurfaceAt(input.lidar, p.x, p.y + 0.5) - nodeSurfaceAt(input.lidar, p.x, p.y - 0.5),
        );
      const drawnSlope = (t: Terrain, p: Vec2) =>
        Math.hypot(
          t.surfaceAt(p.x + 0.5, p.y) - t.surfaceAt(p.x - 0.5, p.y),
          t.surfaceAt(p.x, p.y + 0.5) - t.surfaceAt(p.x, p.y - 0.5),
        );
      for (let y = y0 + 1.25; y < y1 - 1; y += 1)
        for (let x = x0 + 1.25; x < x1 - 1; x += 1) {
          const p = { x, y };
          if (pointInPolygon(p, input.extent)) continue;
          band++;
          const s = drawnSlope(rawNext, p),
            bound = Math.max(drawnSlope(rawToday, p), lidarSlope(p));
          excess.push(s - bound);
          if (s > bound + 0.05) steeper++;
        }
      // The step at the inset's edge: the drawn surface just inside against just outside (10 µm
      // apart, so that a slope reads as no step: TASK-587's Arts Quad edge, on a 25% slope, read
      // 1 mm at 2 mm apart).
      for (let t = 0; t <= 1; t += 1 / 400) {
        for (const [p, n] of [
          [
            { x: x0 + t * (x1 - x0), y: y0 },
            { x: 0, y: -1 },
          ],
          [
            { x: x0 + t * (x1 - x0), y: y1 },
            { x: 0, y: 1 },
          ],
          [
            { x: x0, y: y0 + t * (y1 - y0) },
            { x: -1, y: 0 },
          ],
          [
            { x: x1, y: y0 + t * (y1 - y0) },
            { x: 1, y: 0 },
          ],
        ] as [Vec2, Vec2][]) {
          const a = rawNext.surfaceAt(p.x - 0.00001 * n.x, p.y - 0.00001 * n.y),
            b = rawNext.surfaceAt(p.x + 0.00001 * n.x, p.y + 0.00001 * n.y);
          edgeStep = Math.max(edgeStep, Math.abs(a - b));
        }
      }
    }

    // Trees.
    const trees = (crowns: Rooted[]) => ({
      today: stats(crowns.map((c) => drawnToday.terrain.groundAt(c.pos.x, c.pos.y) - c.ground)),
      next: stats(crowns.map((c) => drawnNext.terrain.groundAt(c.pos.x, c.pos.y) - c.ground)),
    });

    // Roads: at-grade centrelines every 10 m.
    const near = buckets(xyz);
    const roads = { today: [] as number[], next: [] as number[] },
      marginRoads = { today: [] as number[], next: [] as number[] };
    after.compiled.roads.forEach((road, k) => {
      const hToday = drawnToday.roads[k]!,
        hNext = drawnNext.roads[k]!;
      if (raisedRoad(hNext) || raisedRoad(hToday)) return;
      const lengths = cumulativeLengths(road.reference);
      for (let s = 5; s < hNext.lengthM; s += 10) {
        if (Math.abs(gradeAt(hNext, s)) > 0.05 || Math.abs(gradeAt(hToday, s)) > 0.05) continue;
        const p = pointAtDistance(road.reference, lengths, s + road.stations[0]!);
        const into = inside(p) ? roads : inMargin(p) ? marginRoads : undefined;
        if (!into) continue;
        const zs = near(p, 1.5);
        if (zs.length < 3) continue;
        const z = median(zs);
        into.today.push(heightAt(hToday, s) - z);
        into.next.push(heightAt(hNext, s) - z);
      }
    });

    // Correction input: today's surface minus the LiDAR ground on measured nodes in the area.
    const correction = new Map<string, number[]>();
    const g = input.lidar;
    for (let r = 0; r < g.rows; r++)
      for (let c = 0; c < g.cols; c++) {
        if (!g.measured[r * g.cols + c]) continue;
        const p = { x: g.x0 + c * g.cellM, y: g.y0 + r * g.cellM };
        if (!inside(p)) continue;
        const key = `${cover(p)} ${slopeBand(slopeAt(rawToday, p))}`;
        let list = correction.get(key);
        if (!list) correction.set(key, (list = []));
        list.push(rawToday.surfaceAt(p.x, p.y) - g.z[r * g.cols + c]!);
      }

    return {
      area: input.name,
      ground: groundStats(boxGround),
      seam: {
        bandSamples: band,
        steeperThanBothBy5pts: band ? +((100 * steeper) / band).toFixed(1) : null,
        excessP99: r3(quantile(excess, 0.99)),
        excessMax: r3(excess.reduce((a, b) => Math.max(a, b), -Infinity)),
        edgeStepM: r3(edgeStep),
      },
      roofs: roofsInPlace(input.roofs, drawnToday.terrain, drawnNext.terrain),
      trees: trees(input.crowns),
      roads: { today: stats(roads.today), next: stats(roads.next) },
      // TASK-587: past the box, out to the grown box.
      margin: {
        ground: groundStats(marginGround),
        roofs: roofsInPlace(input.marginRoofs, drawnToday.terrain, drawnNext.terrain),
        trees: trees(input.marginCrowns),
        roads: { today: stats(marginRoads.today), next: stats(marginRoads.next) },
      },
      correction: Object.fromEntries(
        [...correction].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stats(v)]),
      ),
      correctionValues: correction,
    };
  });
  const all = new Map<string, number[]>();
  for (const a of areas)
    for (const [k, v] of a.correctionValues) all.set(k, [...(all.get(k) ?? []), ...v]);
  return {
    network,
    seconds: {
      compile: r2((t1 - t0) / 1000),
      heights: r2((t2 - t1) / 1000),
    },
    areas: areas.map((a) => {
      const out: Partial<typeof a> = { ...a };
      delete out.correctionValues;
      return out;
    }),
    correction: Object.fromEntries(
      [...all].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stats(v)]),
    ),
  };
}
