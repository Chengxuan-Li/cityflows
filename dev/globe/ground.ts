// Prototype (not for main): the unbuilt ground of a tile. A plain height grid, the land cover as a
// painted texture (nothing is clipped into the mesh), roads as painted ribbons, and simple trees
// where the cover is forest. Runs in a worker (OffscreenCanvas).
import type { City } from '../../src/schema/city';
import { latticeUnit } from '../../src/geo/seed';
import { EXTENT, WORLD, lonLatToUnit, type RawFeature, type TileFrame } from './overture';
import type { Region } from './sheets';

/** Cells of the ground mesh along a tile's side. */
export const GROUND_CELLS = 64;
const MARGIN_CELLS = 4;

export type HeightAt = (ux: number, uy: number) => number;

/** The app's terrain grid (City.terrain) for a tile and a margin round it, in the tile's frame.
 * Its nodes are the ground mesh's vertices, so a building's base and the ground agree. */
export function terrainGrid(frame: TileFrame, heightAt: HeightAt): NonNullable<City['terrain']> {
  const cellM = frame.sideM / GROUND_CELLS,
    cellU = EXTENT / GROUND_CELLS;
  const size = GROUND_CELLS + 2 * MARGIN_CELLS + 1;
  const u0 = frame.cx - EXTENT / 2 - MARGIN_CELLS * cellU,
    v0 = frame.cy - EXTENT / 2 - MARGIN_CELLS * cellU;
  const metres = new Float32Array(size * size);
  let low = Infinity;
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      const h = heightAt(u0 + c * cellU, v0 + r * cellU);
      metres[r * size + c] = h;
      if (h < low) low = h;
    }
  const baseM = Math.floor(low);
  let binary = '';
  for (let i = 0; i < metres.length; i++) {
    const v = Math.max(0, Math.min(32767, Math.round((metres[i]! - baseM) * 10)));
    binary += String.fromCharCode(v & 0xff, v >> 8);
  }
  const origin = -frame.sideM / 2 - MARGIN_CELLS * cellM;
  return {
    source: 'Mapterhorn (prototype)',
    originM: { x: origin, y: origin },
    cellM,
    cols: size,
    rows: size,
    baseM,
    heights: btoa(binary),
  };
}

/** The ground mesh of the tile alone: the grid's nodes inside it, with a skirt down its edges
 * that hides the cracks where two height tiles meet. */
export function groundMesh(frame: TileFrame, groundAt: (x: number, y: number) => number) {
  const n = GROUND_CELLS + 1,
    cellM = frame.sideM / GROUND_CELLS,
    half = frame.sideM / 2;
  const count = n * n + 4 * n;
  const positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3),
    uvs = new Float32Array(count * 2);
  const indices: number[] = [];
  let low = Infinity,
    high = -Infinity;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const i = r * n + c,
        x = -half + c * cellM,
        y = -half + r * cellM,
        h = groundAt(x, y);
      positions.set([x, h, y], i * 3);
      // From the heights round the vertex, the margin's included: the same on both sides of a
      // tile's edge, so the light does not show the edge.
      const nx = groundAt(x - cellM, y) - groundAt(x + cellM, y),
        nz = groundAt(x, y - cellM) - groundAt(x, y + cellM),
        length = Math.hypot(nx, 2 * cellM, nz);
      normals.set([nx / length, (2 * cellM) / length, nz / length], i * 3);
      uvs.set([c / GROUND_CELLS, r / GROUND_CELLS], i * 2);
      if (h < low) low = h;
      if (h > high) high = h;
    }
  for (let r = 0; r < GROUND_CELLS; r++)
    for (let c = 0; c < GROUND_CELLS; c++) {
      const a = r * n + c,
        b = a + 1,
        d = a + n,
        e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  // Skirts: each edge vertex again, 40 m lower.
  let next = n * n;
  const skirt = (edge: number[], flip: boolean) => {
    const start = next;
    for (const i of edge) {
      positions.set(
        [positions[i * 3]!, positions[i * 3 + 1]! - 40, positions[i * 3 + 2]!],
        next * 3,
      );
      normals.set([normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!], next * 3);
      uvs.set([uvs[i * 2]!, uvs[i * 2 + 1]!], next * 2);
      next++;
    }
    for (let k = 0; k + 1 < edge.length; k++) {
      const a = edge[k]!,
        b = edge[k + 1]!,
        c = start + k,
        d = start + k + 1;
      if (flip) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
  };
  const line = (from: number, step: number) => Array.from({ length: n }, (_, k) => from + k * step);
  // They face out of the tile: a gap shows from the side of the lower neighbour.
  skirt(line(0, 1), true);
  skirt(line((n - 1) * n, 1), false);
  skirt(line(0, n), false);
  skirt(line(n - 1, n), true);
  return { positions, normals, uvs, indices: new Uint16Array(indices), low, high };
}

// The ground's colours: muted, in the manner of the app's light map palette.
export const land = '#e7e3d8';
const cover: Record<string, string> = {
  forest: '#a3bd90',
  mangrove: '#93b79b',
  shrub: '#c5cfa3',
  grass: '#cfdcab',
  crop: '#e5dfb6',
  barren: '#d8cfbd',
  wetland: '#bcd3c6',
  moss: '#c9d1b4',
  snow: '#f4f6f8',
  urban: '#e3ded6',
};
const natural: Record<string, string> = {
  forest: '#9fbb8c',
  wood: '#9fbb8c',
  shrub: '#bfcd9d',
  scrub: '#bfcd9d',
  grass: '#cfdcab',
  sand: '#ecdfb8',
  beach: '#eee3bd',
  rock: '#cfcac1',
  glacier: '#eef4f8',
  wetland: '#bcd3c6',
  desert: '#e6d7b0',
};
const use: Record<string, string> = {
  residential: '#e4dfd6',
  developed: '#e2ddd6',
  commercial: '#e6dcd7',
  retail: '#e8dad6',
  industrial: '#dcd8d6',
  education: '#e6e0d2',
  medical: '#e8dedb',
  religious: '#e2ddd3',
  military: '#dcd9cf',
  transportation: '#d9d6d2',
  railway: '#d6d3cf',
  park: '#c3daa4',
  recreation: '#c8dba9',
  golf: '#bfdaa0',
  grass: '#cfdcab',
  cemetery: '#c1d3af',
  campground: '#cdd9ad',
  agriculture: '#e8e1b9',
  farmland: '#e8e1b9',
  farmyard: '#e3dcc4',
  meadow: '#d3dfa8',
  orchard: '#cbd998',
  vineyard: '#d2d99a',
  horticulture: '#cfdca4',
  allotments: '#cfdca4',
  pedestrian: '#e9e5dc',
  construction: '#ddd6c8',
  landfill: '#d3cdc0',
  resource_extraction: '#d6cfc3',
  winter_sports: '#f1f4f6',
  entertainment: '#e2dccb',
  aquaculture: '#b9d5dd',
  managed: '#c8d7a9',
};
const waterColour = '#a8cde3';
const forestKinds = new Set(['forest', 'wood', 'mangrove']);

/** Road widths in metres by Overture's class. */
const roadWidth: Record<string, number> = {
  motorway: 15,
  trunk: 13,
  primary: 11,
  secondary: 9.5,
  tertiary: 8,
  residential: 6.5,
  unclassified: 6,
  living_street: 5.5,
  service: 3.6,
  pedestrian: 5,
  track: 2.8,
  cycleway: 2,
  footway: 1.6,
  path: 1.4,
  steps: 1.6,
  bridleway: 1.6,
  sidewalk: 1.6,
  crosswalk: 1.6,
};
const paths = new Set(['footway', 'path', 'steps', 'bridleway', 'sidewalk', 'crosswalk']);

interface Painter {
  ctx: OffscreenCanvasRenderingContext2D;
  /** Pixels to a unit. */
  k: number;
  x0: number;
  y0: number;
}

const trace = ({ ctx, k, x0, y0 }: Painter, feature: RawFeature, close: boolean) => {
  ctx.beginPath();
  for (const ring of feature.geometry) {
    for (let i = 0; i < ring.length; i++) {
      const x = (ring[i]![0] - x0) * k,
        y = (ring[i]![1] - y0) * k;
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    if (close) ctx.closePath();
  }
};

const boxArea = (feature: RawFeature) => {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of feature.geometry)
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  return (maxX - minX) * (maxY - minY);
};

export interface BaseLayers {
  landCover: RawFeature[];
  land: RawFeature[];
  landUse: RawFeature[];
  water: RawFeature[];
  /** Read for the near detail only (osm.ts). */
  infrastructure: RawFeature[];
}

// Areas that say who manages the ground, not what covers it.
const skipUse = new Set(['protected', 'winter_sports', 'military']);

/** The colour of a land or land use polygon, or none to leave what is under it. */
const areaColour = (feature: RawFeature, layer: 'land' | 'use') => {
  const kind = String(feature.props.class ?? ''),
    group = String(feature.props.subtype ?? '');
  if (layer === 'land') return natural[kind] ?? natural[group];
  if (skipUse.has(group)) return undefined;
  return use[kind] ?? use[group];
};

/** Paints the land cover, land use and water of a tile. With `mask`, paints white where the
 * visible cover is forest and black elsewhere, for the trees. */
export function paintGround(painter: Painter, frame: TileFrame, base: BaseLayers, mask = false) {
  const { ctx } = painter;
  const size = EXTENT * painter.k;
  ctx.fillStyle = mask ? '#000' : land;
  ctx.fillRect(0, 0, size, size);
  for (const feature of base.landCover) {
    if (feature.type !== 3) continue;
    const kind = String(feature.props.subtype ?? '');
    const colour = mask ? (forestKinds.has(kind) ? '#fff' : '#000') : cover[kind];
    if (!colour) continue;
    trace(painter, feature, true);
    ctx.fillStyle = colour;
    ctx.fill('evenodd');
    if (!mask) {
      // WorldCover's vectors leave hairlines between neighbours.
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  // Larger areas first, so a park inside a residential area shows.
  const areas = [
    ...base.land.map((feature) => ({ feature, layer: 'land' as const })),
    ...base.landUse.map((feature) => ({ feature, layer: 'use' as const })),
  ]
    .filter(({ feature }) => feature.type === 3)
    .map((entry) => ({ ...entry, size: boxArea(entry.feature) }))
    .sort((a, b) => b.size - a.size);
  for (const { feature, layer } of areas) {
    const colour = areaColour(feature, layer);
    if (!colour) continue;
    const kind = String(feature.props.class ?? feature.props.subtype ?? '');
    trace(painter, feature, true);
    ctx.fillStyle = mask ? (layer === 'land' && forestKinds.has(kind) ? '#fff' : '#000') : colour;
    ctx.fill('evenodd');
  }
  for (const feature of base.water) {
    ctx.fillStyle = ctx.strokeStyle = mask ? '#000' : waterColour;
    if (feature.type === 3) {
      trace(painter, feature, true);
      ctx.fill('evenodd');
    } else if (feature.type === 2 && feature.props.is_underground !== true) {
      const kind = String(feature.props.class ?? '');
      const widthM = kind === 'river' ? 14 : kind === 'canal' ? 7 : kind === 'stream' ? 2.5 : 1.5;
      trace(painter, feature, false);
      ctx.lineWidth = Math.max(1, (widthM / frame.mPerUnit) * painter.k);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }
}

/** The region's outline, where it crosses the tile. */
export function paintRegion(painter: Painter, frame: TileFrame, region: Region | undefined) {
  if (!region || region.polygon.length < 3) return;
  const { ctx, k, x0, y0 } = painter;
  ctx.beginPath();
  region.polygon.forEach(([lon, lat], i) => {
    const [ux, uy] = lonLatToUnit(lon, lat);
    if (i) ctx.lineTo((ux - x0) * k, (uy - y0) * k);
    else ctx.moveTo((ux - x0) * k, (uy - y0) * k);
  });
  ctx.closePath();
  ctx.strokeStyle = '#d2452f';
  ctx.lineWidth = Math.max(2, (5 / frame.mPerUnit) * k);
  ctx.setLineDash([ctx.lineWidth * 3, ctx.lineWidth * 2]);
  ctx.stroke();
  ctx.setLineDash([]);
}

const hasFlag = (value: unknown, flag: string) => {
  if (typeof value !== 'string' || !value.includes(flag)) return false;
  try {
    // A flag with `between` holds for a stretch only: the segment is drawn.
    return (JSON.parse(value) as { values?: string[]; between?: number[] }[]).some(
      (rule) => rule.values?.includes(flag) && !rule.between,
    );
  } catch {
    return false;
  }
};

/** Roads and rails as flat ribbons by class. With `mask`, black over the forest mask. */
export function paintRoads(
  painter: Painter,
  frame: TileFrame,
  segments: RawFeature[],
  mask = false,
) {
  const { ctx } = painter;
  const px = (metres: number) => (metres / frame.mPerUnit) * painter.k;
  ctx.lineCap = ctx.lineJoin = 'round';
  const drawn = segments
    .filter((s) => s.type === 2)
    .map((segment) => {
      const kind = String(segment.props.class ?? '');
      const group = String(segment.props.subtype ?? '');
      const tunnel = hasFlag(segment.props.road_flags ?? segment.props.rail_flags, 'is_tunnel');
      let widthM = group === 'rail' ? 2.4 : group === 'road' ? (roadWidth[kind] ?? 5) : 0;
      if (typeof segment.props.width_rules === 'string' && group === 'road')
        try {
          const rule = (JSON.parse(segment.props.width_rules) as { value?: number }[])[0];
          if (rule?.value && rule.value > 0.5 && rule.value < 40) widthM = rule.value;
        } catch {
          // keep the class width
        }
      return { segment, kind, group, widthM, tunnel };
    })
    .filter((s) => s.widthM > 0 && !s.tunnel && s.group !== 'water')
    .sort((a, b) => a.widthM - b.widthM);
  if (!mask) {
    // An edge under each carriageway.
    for (const { segment, kind, group, widthM } of drawn) {
      if (group !== 'road' || paths.has(kind) || widthM < 3) continue;
      trace(painter, segment, false);
      ctx.strokeStyle = '#a9a69f';
      ctx.lineWidth = px(widthM + 1.6);
      ctx.stroke();
    }
  }
  for (const { segment, kind, group, widthM } of drawn) {
    trace(painter, segment, false);
    ctx.strokeStyle = mask
      ? '#000'
      : group === 'rail'
        ? '#8f8b86'
        : paths.has(kind)
          ? '#efe9db'
          : kind === 'track'
            ? '#ddd2b8'
            : kind === 'pedestrian'
              ? '#ece8df'
              : '#c9c7c2';
    ctx.lineWidth = Math.max(mask ? 2 : 0.8, px(mask ? widthM + 4 : widthM));
    ctx.stroke();
  }
  return drawn.length;
}

/** Simple trees: one to a cell of a world-wide grid where the mask is forest, and the mapped
 * trees. The cells and their numbers come from units, so a tree stands at the same place in every
 * session and belongs to one tile. x, ground, y, height, kind (0 broadleaved, 1 needleleaved). */
export function plantTrees(
  frame: TileFrame,
  mask: Uint8ClampedArray,
  maskPx: number,
  mapped: RawFeature[],
  groundAt: (x: number, y: number) => number,
  cellU: number,
  cap: number,
) {
  const x0 = frame.cx - EXTENT / 2,
    y0 = frame.cy - EXTENT / 2;
  const out: number[] = [];
  const latitude = Math.abs(frame.origin.lat);
  const push = (ux: number, uy: number, heightM: number, needle: boolean) => {
    const x = (ux - frame.cx) * frame.mPerUnit,
      y = (uy - frame.cy) * frame.mPerUnit;
    out.push(x, groundAt(x, y), y, heightM, needle ? 1 : 0);
  };
  const first = (v: number) => Math.ceil(v / cellU);
  let planted = 0;
  for (let iy = first(y0); iy * cellU < y0 + EXTENT && planted < cap; iy++)
    for (let ix = first(x0); ix * cellU < x0 + EXTENT && planted < cap; ix++) {
      if (latticeUnit(ix, iy, 1) > 0.82) continue;
      const ux = (ix + 0.15 + 0.7 * latticeUnit(ix, iy, 2)) * cellU,
        uy = (iy + 0.15 + 0.7 * latticeUnit(ix, iy, 3)) * cellU;
      if (ux < x0 || uy < y0 || ux >= x0 + EXTENT || uy >= y0 + EXTENT) continue;
      const mx = Math.min(maskPx - 1, Math.floor(((ux - x0) / EXTENT) * maskPx)),
        my = Math.min(maskPx - 1, Math.floor(((uy - y0) / EXTENT) * maskPx));
      if (mask[(my * maskPx + mx) * 4]! < 200) continue;
      const x = (ux - frame.cx) * frame.mPerUnit,
        y = (uy - frame.cy) * frame.mPerUnit;
      const ground = groundAt(x, y);
      // Conifers on high ground and in the north; elsewhere one tree in seven.
      const share = ground > 900 || latitude > 57 ? 0.75 : latitude < 23 ? 0.02 : 0.14;
      out.push(
        x,
        ground,
        y,
        9 + 13 * latticeUnit(ix, iy, 4),
        latticeUnit(ix, iy, 5) < share ? 1 : 0,
      );
      planted++;
    }
  let mappedCount = 0;
  for (const tree of mapped) {
    if (tree.type !== 1 || tree.props.class !== 'tree') continue;
    const point = tree.geometry[0]?.[0];
    if (!point) continue;
    const [ux, uy] = point;
    if (ux < x0 || uy < y0 || ux >= x0 + EXTENT || uy >= y0 + EXTENT) continue;
    const tags = String(tree.props.source_tags ?? '');
    const u = latticeUnit(ux, uy, 6);
    push(ux, uy, 7 + 9 * u, tags.includes('needleleaved'));
    mappedCount++;
  }
  return { trees: new Float32Array(out), planted, mapped: mappedCount };
}

export { WORLD };
