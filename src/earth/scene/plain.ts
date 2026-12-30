/** A tile of the town round the full piece, plain: the app's own ground and buildings, its streets as
 * flat bands and its trees, without a network, markings or kerbs. No DOM, no network: it runs in a worker
 * (plain.worker.ts). In the tile's frame: x east, y up, z south, metres from its middle. */
import type { BufferGeometry, InstancedMesh } from 'three';
import { distance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { createGeoReference, lonLatToLocal } from '../../geo/projection';
import { importContext } from '../../importers/osm/context';
import type { OsmData } from '../../importers/osm/parse';
import type { CompiledCity } from '../../network';
import { firstVisual, foliageSeason, mixWeights } from '../../render/lighting';
import { landCoverOf } from '../../render/land-cover';
import { placeTrees, plantAt, type Tree } from '../../render/vegetation';
import { createRandom } from '../../geo/random';
import { treeContext } from '../../render/street';
import { mapPalettes } from '../../render/style';
import { lookOf } from '../../render3d/building-look';
import { builtDensity } from '../../render3d/built-density';
import { buildContext, type SourceRange } from '../../render3d/context';
import { FLOOD_ATTRIBUTE } from '../../render3d/church-lights';
import { smoothFacadeNormals } from '../../render3d/facade-normals';
import { roofRegion } from '../../render3d/roof-finish';
import { buildVegetation } from '../../render3d/vegetation';
import type { ContextAreaFeature, ContextFeature } from '../../schema/city';
import type { Rules, TileFeatures, TileId } from '../contract';
import { ruledBuildings } from '../rules/apply';

/** A mesh as plain arrays, by its attributes' names. */
export type Arrays = Record<
  string,
  { array: Float32Array | Int8Array | Uint16Array; itemSize: number; normalized?: boolean }
>;

/** Whose the corners of the buildings' mesh are: for each stretch its first corner, how many, and the
 * middle of the building. */
export type Stretches = Float64Array;

export interface PlainTile {
  tile: TileId;
  /** The areas of land, water and the lines of rails, coloured by corner. */
  ground: Arrays;
  /** What the app paves in its two tones: footways with the pavements beside streets, and streets. */
  walks: Float32Array;
  roads: Float32Array;
  buildings: Arrays;
  stretches: Stretches;
  /** Crowns: a matrix each, and a colour. */
  trees: { matrices: Float32Array; colours: Float32Array };
  /** How built up the ground is, a byte a cell, and where the cells lie (built-density.ts). */
  built?: {
    bytes: Uint8Array;
    width: number;
    height: number;
    rect: [number, number, number, number];
  };
  bytes: number;
}

/** The width of a street's carriageway and of the pavement on each side, metres: the app's defaults for
 * its class; what is not here is a path. */
const streets: Record<string, readonly [carriageway: number, pavement: number]> = {
  motorway: [10.5, 0],
  trunk: [10, 0],
  primary: [8, 2.5],
  secondary: [7, 2.5],
  tertiary: [6.5, 2],
  residential: [6, 2],
  unclassified: [5.5, 1.5],
  living_street: [5.5, 0],
  service: [4, 0],
  busway: [6.5, 0],
};
const paths: Record<string, number> = {
  pedestrian: 5,
  footway: 2,
  cycleway: 2.5,
  path: 1.5,
  steps: 2,
  track: 3,
  bridleway: 1.5,
};
/** On a road of two carriageways each has two lanes or more; a two-way street's own are its class's. */
const widthOf = (tag: OsmData['way'][number]['tag'], kind: string) => {
  const mapped = Number(tag.width);
  const [own] = streets[kind]!;
  if (mapped >= 2 && mapped <= 30) return mapped;
  return tag.oneway === 'yes' && !['motorway', 'trunk'].includes(kind) ? Math.min(own, 6) : own;
};

/** Flat bands along lines, as loose triangles; the bends and ends are round. */
class Bands {
  private readonly out: number[] = [];
  add(line: readonly Vec2[], width: number) {
    const r = width / 2;
    const { out } = this;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const long = distance(a, b);
      if (long < 0.01) continue;
      const nx = (-(b.y - a.y) / long) * r,
        ny = ((b.x - a.x) / long) * r;
      out.push(a.x + nx, 0, a.y + ny, b.x + nx, 0, b.y + ny, b.x - nx, 0, b.y - ny);
      out.push(a.x + nx, 0, a.y + ny, b.x - nx, 0, b.y - ny, a.x - nx, 0, a.y - ny);
    }
    for (const p of width < 3 ? line.slice(1, -1) : line)
      for (let i = 1; i < 7; i++)
        out.push(p.x + r, 0, p.y, ...round(p, r, i + 1), ...round(p, r, i));
  }
  done = () => new Float32Array(this.out);
}
const round = (p: Vec2, r: number, i: number) => [
  p.x + r * Math.cos((i * Math.PI) / 4),
  0,
  p.y + r * Math.sin((i * Math.PI) / 4),
];

/** The attributes of a mesh, those that need no more in fewer bytes: directions in 8 bits, colours in
 * 16. What lights churches at night is left out. */
function arraysOf(geometry: BufferGeometry): Arrays {
  const out: Arrays = {};
  for (const [name, { array, itemSize }] of Object.entries(geometry.attributes)) {
    if (name === FLOOD_ATTRIBUTE) continue;
    const from = array as Float32Array;
    const full = name === 'color' ? 65535 : /normal/i.test(name) ? 127 : 0;
    if (!full) {
      out[name] = { array: from, itemSize };
      continue;
    }
    const count = from.length / 3;
    const to = full === 127 ? new Int8Array(count * 4) : new Uint16Array(count * 4);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) to[4 * i + k] = Math.round(from[3 * i + k]! * full);
      if (full !== 127) to[4 * i + 3] = full;
    }
    out[name] = { array: to, itemSize: 4, normalized: true };
  }
  return out;
}

/** The app asks for a network where it places trees: here there is none. */
const nowhere = {
  roads: [],
  nodes: [],
  lanes: [],
  connectors: [],
  parking: [],
  movements: [],
} as unknown as CompiledCity;

export function plainTile(tile: TileFeatures, osm: OsmData, rules: Rules): PlainTile {
  const { sideM, lon, lat } = tile.frame;
  const geo = createGeoReference({ lon, lat });
  const positions = new Map(osm.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
  const half = sideM / 2;
  const bounds = { min: { x: -half, y: -half }, max: { x: half, y: half } };
  const land = importContext(osm, positions, bounds, [], false).filter(
    ({ class: kind }) => kind !== 'building',
  );
  const buildings = ruledBuildings(
    tile.features.filter(
      (f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building',
    ),
    rules,
    tile.roofShapeUnmapped,
  );
  const features: ContextFeature[] = [...land, ...buildings];
  const context = buildContext(
    features,
    undefined,
    true,
    mapPalettes.light,
    undefined,
    false,
    roofRegion(tile.country?.toLowerCase(), tile.frame),
    false,
    false,
    lookOf(rules),
  );
  smoothFacadeNormals(context.detailedBuildings);

  const walks = new Bands(),
    roads = new Bands();
  const obstacles: { line: Vec2[]; halfM: number }[] = [];
  const inside = ({ x, y }: Vec2) => Math.abs(x) <= half && Math.abs(y) <= half;
  for (const way of osm.way) {
    const kind = (way.tag.highway ?? '').replace(/_link$/, '');
    const wide = streets[kind] ? widthOf(way.tag, kind) : paths[kind];
    if (!wide || way.tag.tunnel === 'yes' || way.tag.indoor === 'yes') continue;
    if (way.tag.area === 'yes') continue;
    const line = way.nd.flatMap((id) => positions.get(id) ?? []);
    // A street over an edge is drawn on both sides of it, each up to one corner past the edge.
    let part: Vec2[] = [];
    const end = () => {
      if (part.length > 1) {
        const [, pavement = 0] = streets[kind] ?? [];
        if (!streets[kind]) walks.add(part, wide);
        else {
          if (pavement) walks.add(part, wide + 2 * pavement);
          roads.add(part, wide);
        }
        obstacles.push({ line: part, halfM: wide / 2 + pavement });
      }
      part = [];
    };
    line.forEach((p, i) => {
      const near = inside(p) || [line[i - 1], line[i + 1]].some((q) => q && inside(q));
      if (near) part.push(p);
      else end();
    });
    end();
  }

  const { few, woods } = planted(features);
  const { trees } = placeTrees(
    nowhere,
    treeContext({ nodes: {}, places: {}, context: { features: few } }),
  );
  const density = builtDensity(buildings, 8);
  const { width = 0, height = 0, data } = density?.texture.image ?? {};
  const clear = clearOf(obstacles, half);
  const made = {
    tile: tile.tile,
    ground: arraysOf(context.ground),
    walks: walks.done(),
    roads: roads.done(),
    buildings: arraysOf(context.detailedBuildings),
    ...(density && { built: { bytes: data as Uint8Array, width, height, rect: density.rect } }),
    stretches: stretchesOf(context.sources.detailed, buildings),
    trees: crownsOf(
      [...trees, ...woodTrees(woods, tile.tile)].filter(({ pos, crownM }) =>
        clear(pos, crownM / 4),
      ),
      { lon, lat },
    ),
  };
  return { ...made, bytes: buffersOf(made).reduce((sum, { byteLength }) => sum + byteLength, 0) };
}

/** The areas the app plants by its own code, and the woods, for whose many trees that takes seconds.
 * Vines and hops are left to the ground's rows. */
function planted(features: readonly ContextFeature[]) {
  const few: ContextFeature[] = [],
    woods: ContextAreaFeature[] = [];
  for (const feature of features) {
    const type = feature.kind === 'area' ? landCoverOf(feature)?.type : undefined;
    if (type?.cover?.kind === 'rows') continue;
    if (type?.edge && feature.kind === 'area') woods.push(feature);
    else few.push(feature);
  }
  return { few, woods };
}

/** Trees of the woods of a tile, at most. */
const WOOD_TREES = 14_000;
/** Between two of them, metres: the crowns meet, though there are fewer than the app plants. */
const WOOD_STEP_M = 8;
function woodTrees(woods: readonly ContextAreaFeature[], { x, y }: TileId): Tree[] {
  const areas = woods.map(({ rings }) => ({
    rings,
    needle: 0.2,
    minX: Math.min(...rings[0]!.map((p) => p.x)),
    maxX: Math.max(...rings[0]!.map((p) => p.x)),
    minY: Math.min(...rings[0]!.map((p) => p.y)),
    maxY: Math.max(...rings[0]!.map((p) => p.y)),
  }));
  const m2 = areas.reduce(
    (sum, { rings }) => sum + Math.abs(rings.reduce((a, r) => a + areaM2(r), 0)),
    0,
  );
  const step = Math.max(WOOD_STEP_M, Math.sqrt(m2 / WOOD_TREES));
  const trees: Tree[] = [];
  const random = createRandom((x * 73856093) ^ (y * 19349663));
  for (const { rings, needle, minX, maxX, minY, maxY } of areas)
    for (let v = Math.ceil(minY / step) * step; v < maxY; v += step) {
      // Where the row crosses the outline and its holes: between two crossings it is inside.
      const cuts = rings
        .flatMap((ring) =>
          ring.flatMap((a, i) => {
            const b = ring[(i + 1) % ring.length]!;
            return a.y > v === b.y > v ? [] : [a.x + ((v - a.y) / (b.y - a.y)) * (b.x - a.x)];
          }),
        )
        .sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2)
        for (let u = Math.ceil(cuts[i]! / step) * step; u < Math.min(cuts[i + 1]!, maxX); u += step)
          if (u > minX)
            trees.push(
              plantAt(
                {
                  x: u + random.uniform(-0.35, 0.35) * step,
                  y: v + random.uniform(-0.35, 0.35) * step,
                },
                {
                  needle,
                  heightM: [9, 15],
                  crownM: [step * 0.95, step * 1.3],
                  source: 'wood',
                },
                random,
              ),
            );
    }
  return trees;
}
const areaM2 = (ring: readonly Vec2[]) =>
  ring.reduce((sum, a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return sum + (a.x * b.y - b.x * a.y) / 2;
  }, 0);

/** The trees as the app draws them from afar, in the kits and colours of the place and the season. */
function crownsOf(trees: readonly Tree[], at: { lon: number; lat: number }): PlainTile['trees'] {
  const { group } = buildVegetation(trees, undefined, {
    weights: mixWeights(firstVisual, at),
    season: foliageSeason(firstVisual, at),
    colour: firstVisual.foliageColour,
    variation: firstVisual.colourVariation,
    castShadow: false,
    seasonal: firstVisual.seasonalTrees,
  });
  const blobs = group.children.map((part) => part.children[1]!.children[0] as InstancedMesh);
  const joined = (parts: (ArrayLike<number> | undefined)[]) => {
    const out = new Float32Array(parts.reduce((sum, part) => sum + (part?.length ?? 0), 0));
    let at = 0;
    for (const part of parts) {
      if (part) out.set(part, at);
      at += part?.length ?? 0;
    }
    return out;
  };
  return {
    matrices: joined(blobs.map((blob) => blob.instanceMatrix.array)),
    colours: joined(blobs.map((blob) => blob.instanceColor?.array)),
  };
}

/** The arrays of a tile, to transfer. */
export const buffersOf = (tile: Omit<PlainTile, 'bytes'>) =>
  [
    ...[tile.ground, tile.buildings].flatMap((mesh) => Object.values(mesh).map((a) => a.array)),
    ...[tile.walks, tile.roads, tile.stretches, tile.trees.matrices, tile.trees.colours],
    ...(tile.built ? [tile.built.bytes] : []),
  ].map(({ buffer }) => buffer as ArrayBuffer);

/** Whether a plant stands clear of the streets. */
function clearOf(obstacles: readonly { line: Vec2[]; halfM: number }[], half: number) {
  const CELL = 32;
  const cells = new Map<number, [Vec2, Vec2, number][]>();
  const cell = (n: number) => Math.floor((n + half) / CELL) + 4;
  for (const { line, halfM } of obstacles)
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const r = halfM + 3;
      for (let y = cell(Math.min(a.y, b.y) - r); y <= cell(Math.max(a.y, b.y) + r); y++)
        for (let x = cell(Math.min(a.x, b.x) - r); x <= cell(Math.max(a.x, b.x) + r); x++) {
          const key = y * 4096 + x;
          const here = cells.get(key);
          if (here) here.push([a, b, halfM]);
          else cells.set(key, [[a, b, halfM]]);
        }
    }
  return (p: Vec2, radius: number) =>
    !cells.get(cell(p.y) * 4096 + cell(p.x))?.some(([a, b, halfM]) => {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const t = Math.max(
        0,
        Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
      );
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < halfM + Math.min(3, radius);
    });
}

function stretchesOf(ranges: readonly SourceRange[], buildings: readonly ContextAreaFeature[]) {
  const middles = new Map(
    buildings.map(({ ref, rings: [outline] }) => {
      const xs = outline!.map(({ x }) => x),
        ys = outline!.map(({ y }) => y);
      return [
        ref,
        [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] as const,
      ];
    }),
  );
  return new Float64Array(
    ranges.flatMap(({ ref, start, count }) => [start, count, ...(middles.get(ref) ?? [1e9, 1e9])]),
  );
}
