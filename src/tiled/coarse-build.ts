import Flatbush from 'flatbush';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { buildingHeightM } from '../render/building-height';
import { landCoverOf } from '../render/land-cover';
import { areaColour, contextDrawOrder, waterwayWidthM, type MapPalette } from '../render/style';
import type { CityGeometry } from '../render/types';
import { buildingColour } from '../render3d/context';
import { openRing, rectangle } from '../render3d/roofs';
import type { Terrain } from '../render3d/terrain';
import type { ContextFeature } from '../schema';
import {
  CELLS,
  COARSE_LEVELS,
  ROAD_CLASSES,
  simplify3,
  UNIT_KEEP,
  type CoarseTile,
} from './coarse';

/**
 * Large regions, Stage 1: an L2 (z12) coarse tile built from the place (coarse.ts says what it
 * holds). The ground's colour in a cell is the land cover drawn on top at its middle (the context's
 * draw order, the ground's colours: areaColour), a waterway's water within its half width, else
 * the plain; the cells whose middle is outside the place's extent have none. Buildings are the
 * smallest box round each outline, kept when as large or as tall as L2 keeps; roads the major
 * classes' centre lines. Each building and road is the tile's that holds its middle.
 */

type Area = Extract<ContextFeature, { kind: 'area' }>;

export interface CoarsePlace {
  box: { minX: number; minY: number; maxX: number; maxY: number };
  /** The ground's features in draw order, and an index of their boxes. */
  ground: { feature: ContextFeature; colour: number }[];
  index: Flatbush | null;
  buildings: {
    x: number;
    y: number;
    long: number;
    short: number;
    turn: number;
    base: number;
    height: number;
    colour: number;
    area: number;
  }[];
  roads: { cls: number; line: number[]; x: number; y: number }[];
  plain: number;
}

const ringArea = (ring: readonly Vec2[]) => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s) / 2;
};

function inRing(ring: readonly Vec2[], x: number, y: number) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function covers(feature: ContextFeature, x: number, y: number) {
  if (feature.kind === 'area') {
    if (!inRing(feature.rings[0]!, x, y)) return false;
    for (let k = 1; k < feature.rings.length; k++)
      if (inRing(feature.rings[k]!, x, y)) return false;
    return true;
  }
  if (feature.kind !== 'line') return false;
  const half = waterwayWidthM(feature) / 2;
  const line = feature.line;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const t = Math.max(
      0,
      Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    if (Math.hypot(a.x + t * dx - x, a.y + t * dy - y) <= half) return true;
  }
  return false;
}

/** What the place's coarse tiles are built from, made once. */
export function coarsePlace(
  city: CompiledCity,
  source: CityGeometry,
  terrain: Terrain,
  palette: MapPalette,
  box: CoarsePlace['box'],
): CoarsePlace {
  const features = source.context?.features ?? [];
  const ground = contextDrawOrder(features)
    .filter(
      // As the wide ground (layers/ground wideGroundFeatures): areas but buildings, and waterways.
      (f) =>
        (f.kind === 'area' && f.class !== 'building') ||
        (f.kind === 'line' && f.class === 'waterway'),
    )
    .map((feature) => ({
      feature,
      // A land cover's in the model city's colour (the drawn style's; the detailed ground gets its
      // fields' colours from the cover's texture), else the ground's colour of the area.
      colour:
        feature.kind === 'area'
          ? (landCoverOf(feature)?.type.model ?? areaColour(feature, palette, true))
          : palette.context.water,
    }));
  let index: Flatbush | null = null;
  if (ground.length) {
    index = new Flatbush(ground.length);
    for (const { feature } of ground) {
      const points =
        feature.kind === 'area'
          ? feature.rings[0]!
          : feature.kind === 'line'
            ? feature.line
            : [feature.pos];
      const pad = feature.kind === 'line' ? waterwayWidthM(feature) / 2 : 0;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      index.add(minX - pad, minY - pad, maxX + pad, maxY + pad);
    }
    index.finish();
  }
  const keep = { ...UNIT_KEEP, simplifyM: COARSE_LEVELS[12]!.simplifyM };
  const buildings: CoarsePlace['buildings'] = [];
  for (const f of features) {
    if (f.kind !== 'area' || f.class !== 'building') continue;
    const ring = openRing(f.rings[0]!);
    if (ring.length < 3) continue;
    const area = ringArea(ring);
    const height = buildingHeightM(f as Area);
    if (area < keep.areaM2 && height < keep.heightM) continue;
    const r = rectangle(ring);
    const du = r.maxU - r.minU,
      dv = r.maxV - r.minV;
    const mu = (r.minU + r.maxU) / 2,
      mv = (r.minV + r.maxV) / 2;
    const x = mu * r.u.x + mv * r.v.x,
      y = mu * r.u.y + mv * r.v.y;
    const axis = du >= dv ? r.u : r.v;
    buildings.push({
      x,
      y,
      long: Math.max(du, dv),
      short: Math.min(du, dv),
      turn: Math.atan2(axis.y, axis.x),
      base: terrain.groundAt(x, y),
      height,
      colour: buildingColour(f as never, palette),
      area,
    });
  }
  const roads: CoarsePlace['roads'] = [];
  for (const road of city.roads) {
    const cls = (ROAD_CLASSES as readonly string[]).indexOf(road.roadClass);
    if (cls < 0 || road.reference.length < 2) continue;
    const line: number[] = [];
    for (const p of road.reference) line.push(p.x, terrain.groundAt(p.x, p.y) + 0.1, p.y);
    const mid = road.reference[road.reference.length >> 1]!;
    roads.push({ cls, line: simplify3(line, keep.simplifyM), x: mid.x, y: mid.y });
  }
  return { box, ground, index, buildings, roads, plain: palette.background };
}

/** L2 tile (x, y) of side `size` from `corner`, or null where it has nothing. */
export function buildCoarse(
  place: CoarsePlace,
  terrain: Terrain,
  z: number,
  x: number,
  y: number,
  corner: { x: number; z: number },
  size: number,
): CoarseTile | null {
  const { box } = place;
  if (
    corner.x > box.maxX ||
    corner.z > box.maxY ||
    corner.x + size < box.minX ||
    corner.z + size < box.minY
  )
    return null;
  const step = size / CELLS;
  const heights = new Float32Array((CELLS + 1) ** 2);
  for (let r = 0; r <= CELLS; r++)
    for (let c = 0; c <= CELLS; c++)
      heights[r * (CELLS + 1) + c] = terrain.groundAt(corner.x + c * step, corner.z + r * step);
  const colours = new Uint8Array(CELLS * CELLS * 4);
  for (let r = 0; r < CELLS; r++)
    for (let c = 0; c < CELLS; c++) {
      const px = corner.x + (c + 0.5) * step,
        py = corner.z + (r + 0.5) * step;
      if (px < box.minX || px > box.maxX || py < box.minY || py > box.maxY) continue;
      let colour = place.plain,
        top = -1;
      for (const i of place.index?.search(px, py, px, py) ?? [])
        if (i > top && covers(place.ground[i]!.feature, px, py)) {
          top = i;
          colour = place.ground[i]!.colour;
        }
      const k = 4 * (r * CELLS + c);
      colours[k] = (colour >> 16) & 255;
      colours[k + 1] = (colour >> 8) & 255;
      colours[k + 2] = colour & 255;
      colours[k + 3] = 255;
    }
  const mine = (px: number, py: number) =>
    px >= corner.x && px < corner.x + size && py >= corner.z && py < corner.z + size;
  const bs = place.buildings.filter((b) => mine(b.x, b.y));
  const rs = place.roads.filter((r) => mine(r.x, r.y));
  const first: number[] = [],
    points: number[] = [];
  for (const r of rs) {
    first.push(points.length / 3);
    for (let k = 0; k < r.line.length; k += 3)
      points.push(r.line[k]! - corner.x, r.line[k + 1]!, r.line[k + 2]! - corner.z);
  }
  return {
    z,
    x,
    y,
    corner,
    size,
    heights,
    colours,
    buildings: {
      at: Float32Array.from(bs.flatMap((b) => [b.x - corner.x, b.y - corner.z])),
      sides: Float32Array.from(bs.flatMap((b) => [b.long, b.short])),
      turn: Float32Array.from(bs.map((b) => b.turn)),
      rise: Float32Array.from(bs.flatMap((b) => [b.base, b.height])),
      colour: Uint8Array.from(
        bs.flatMap((b) => [(b.colour >> 16) & 255, (b.colour >> 8) & 255, b.colour & 255]),
      ),
      area: Float32Array.from(bs.map((b) => b.area)),
      // The join finds the roofs (tiles-pack.ts `paintTile`).
      roof: new Uint8Array(4 * bs.length),
    },
    roads: {
      first: Uint32Array.from(first),
      cls: Uint8Array.from(rs.map((r) => r.cls)),
      points: Float32Array.from(points),
    },
  };
}
