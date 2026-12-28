// Prototype (not for main): the near detail of one tile, built in a worker by the app's own
// importer and generators. The tile's facts become OSM-shaped data (osm.ts), the importer makes a
// city of them, and the generators that draw a bundled city draw this one: streets, the graded
// ground, water, trees, roofs, rails, an airfield and street furniture. Every stage is timed, and
// what it draws is handed over by layer (pack.ts), each as soon as it is made. Called as
// `Scene3D.buildCity` calls them (src/render3d/scene.ts), without what follows the camera or the
// clock.
//
// A tile can also be built in quarters (zoom-15 tiles), the nearest first. A quarter is imported with
// a margin, and draws its share: buildings, roads and junctions whole, where their middle lies in it;
// trees, lamps and the like where they stand in it; the rest (ground, water, paths, rails) cut along
// its edge.
import Flatbush from 'flatbush';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  Vector3,
  type Material,
  type TypedArray,
} from 'three';
import {
  cumulativeLengths,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
} from '../../src/geo/polyline';
import { lonLatToLocal } from '../../src/geo/projection';
import type { Vec2 } from '../../src/geo/vec2';
import { importOsmData } from '../../src/importers/osm';
import { importContext } from '../../src/importers/osm/context';
import { drivableClass } from '../../src/importers/osm/filter';
import { compileDroppingParking } from '../../src/importers/osm/parking';
import { project } from '../../src/importers/osm/project';
import type { CompiledCity } from '../../src/network';
import { compile } from '../../src/network/compile';
import { withAllotmentAreas, allotmentLayouts } from '../../src/render/allotments';
import { withRoundaboutIslands } from '../../src/render/islands';
import { firstVisual, foliageSeason, mixWeights } from '../../src/render/lighting';
import { drawnRings } from '../../src/render/layers/nodes';
import { paintedCity } from '../../src/render/road-paint';
import { placeStreetParts, treeContext } from '../../src/render/street';
import { withoutStructureOutlines } from '../../src/render/structures';
import { mapPalettes, markingThemes, style } from '../../src/render/style';
import { placeTreesParts, treeCap, vegetationClearance } from '../../src/render/vegetation';
import { AirfieldLights3D } from '../../src/render3d/airfield-lights';
import { buildAllotments } from '../../src/render3d/allotments';
import { Apron3D } from '../../src/render3d/apron';
import { balconies, balconyRadiusM } from '../../src/render3d/balconies';
import { builtDensity } from '../../src/render3d/built-density';
import { buildCatenary } from '../../src/render3d/catenary';
import {
  blendBands,
  buildingMaterial,
  buildTerrainGround,
  groundMaterial,
} from '../../src/render3d/context';
import { crownTwins, treeSeedOwn } from '../../src/render3d/crowns';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { buildingBase } from '../../src/render3d/footing';
import {
  garageDoorRadiusM,
  garageDoors,
  withUnlabelledGarages,
} from '../../src/render3d/garage-doors';
import { buildGeometryParts, buildMapContext } from '../../src/render3d/geometry';
import { greeneryParts } from '../../src/render3d/greenery';
import { groundTier, setGroundTier } from '../../src/render3d/ground-depth';
import { groveDensity, modelShrub } from '../../src/render3d/ground-cover';
import { groveTrees } from '../../src/render3d/groves';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { buildLandforms } from '../../src/render3d/landforms';
import { asMapped, copiedFrom } from '../../src/render3d/mapped-source';
import { buildBeacons, thinPaint } from '../../src/render3d/markings';
import { pitchMarkings } from '../../src/render3d/pitches';
import { buildPower } from '../../src/render3d/power';
import { buildRail } from '../../src/render3d/rail';
import { roofRegion } from '../../src/render3d/roof-finish';
import { rooftopProps } from '../../src/render3d/rooftops';
import { signalMountM, signalRotationY } from '../../src/render3d/signals';
import { slopeTrees } from '../../src/render3d/slopes';
import { lotGeometry } from '../../src/render3d/stalls';
import { buildCurbs, buildStreet } from '../../src/render3d/street';
import { stripGeometry } from '../../src/render3d/strips';
import { buildStructures } from '../../src/render3d/structures';
import { clipGround, groundMesh, openGround } from '../../src/render3d/terrain';
import { trackRise } from '../../src/render3d/track-rise';
import { buildTunnels } from '../../src/render3d/tunnels';
import { buildVegetation, surfaceTexture, type TreeLook } from '../../src/render3d/vegetation';
import { buildWalkParts } from '../../src/render3d/walk';
import { buildWater } from '../../src/render3d/water';
import { worksBuildings } from '../../src/render3d/water-barriers';
import { buildWaterPlants, waterPlantSpots } from '../../src/render3d/water-plants';
import { cityMarkingTheme } from '../../src/schema/marking-theme';
import type { City, ContextAreaFeature, ContextFeature } from '../../src/schema/city';
import type { HeightAt } from './ground';
import { tileOsm, type OsmCounts, type TileFacts } from './osm';
import {
  EXTENT,
  bboxOf,
  lonLatToUnit,
  toLocal,
  unitToLonLat,
  type RawFeature,
  type TileFrame,
  type TileId,
} from './overture';
import { Packer, type LayerSize, type PackedLayer } from './pack';
import { withSkirt } from './skirt';

// The scene's origin moves (scene-frame.ts): a tree's leaf colour comes from its place in its tile.
treeSeedOwn.value = 1;

/** The layers of a tile's detail, in the order they are made, sent, listed and switched. */
export const detailLayers = [
  'streets',
  'ground',
  'buildings',
  'water',
  'trees',
  'bridges',
  'rail',
  'greenery',
  'airport',
  'decor',
] as const;
export type DetailLayer = (typeof detailLayers)[number];

export interface DetailOptions {
  layers: readonly DetailLayer[];
  /** Cells of the terrain grid along the tile's side (the app's grid is 10 m). */
  cells: number;
  /** Satellite land cover where OSM maps nothing. */
  landCover: boolean;
  /** The model city's lobed crowns (about 900 triangles a tree), or the plain kits' (about 60). */
  crowns: 'model' | 'kit';
  /** Builds the tile in quarters (`quarterAt`), one after the other in this order; without it, the
   * tile at once. */
  quarters?: readonly number[];
}

export interface DetailStats {
  ok: boolean;
  /** Why there is no detail, or what a layer failed with. */
  errors: string[];
  /** Milliseconds a stage, named `layer: what`. Of quarters, the sum. */
  stages: Record<string, number>;
  sizes: Record<string, LayerSize>;
  totalMs: number;
  osm?: OsmCounts;
  counts: Record<string, number>;
}

export interface Density {
  data: Uint8Array;
  width: number;
  height: number;
  /** As `BuiltDensity.rect`, in the part's own frame. */
  rect: [number, number, number, number];
}

/** Where a part's own frame lies in the tile's: the importer centres its own, at the scale of its
 * centre's latitude. */
export interface PartPlace extends Vec2 {
  scale: number;
}

/** A layer of the near detail, made and ready to be sent. It may hold nothing. */
export interface DetailPart {
  name: DetailLayer;
  /** The block it is of, and how many there are: the tile (0 of 1), or a quarter of it (`quarterAt`). */
  block: number;
  blocks: number;
  layer: PackedLayer;
  transfer: Transferable[];
  place: PartPlace;
  /** Bytes it holds on the GPU. */
  bytes: number;
  /** With a block's first part. */
  density?: Density;
}

// --- Quarters -----------------------------------------------------------------------------------

/** The quarter of a tile a point of the tile's frame lies in: 0 north-west, 1 north-east, 2 south-
 * west, 3 south-east. Each point lies in one, those past the tile's edge too. */
export const quarterAt = (p: Vec2) => Number(p.x >= 0) + 2 * Number(p.y >= 0);

/** A tile's quarters as they are built: that nearest to the camera's target first. */
export function nearestFirst(tile: TileId, target: { ux: number; uy: number }): number[] {
  const away = (quarter: number) => {
    const x = (tile.x + 0.25 + 0.5 * (quarter & 1)) * EXTENT,
      y = (tile.y + 0.25 + 0.5 * (quarter >> 1)) * EXTENT;
    return Math.hypot(x - target.ux, y - target.uy);
  };
  return [0, 1, 2, 3].sort((a, b) => away(a) - away(b) || a - b);
}

/** The middle of a building: of the box round its outline. */
export function middleOf({ rings }: Pick<ContextAreaFeature, 'rings'>): Vec2 {
  const box = boxOf(rings[0]!);
  return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
}

const boxOf = (points: readonly Vec2[]) => {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    if (x < box.minX) box.minX = x;
    if (y < box.minY) box.minY = y;
    if (x > box.maxX) box.maxX = x;
    if (y > box.maxY) box.maxY = y;
  }
  return box;
};

/** Units: west, north, east, south. */
type Box = [number, number, number, number];

/** A quarter is imported with the tile's facts to this far past its edge, metres. What the importer
 * does to a street depends on what is near it: roads are pushed apart by up to 30 m, junctions join
 * over 30 m, and a lamp, a kerb or a tree looks at the streets a few tens of metres round it. */
const QUARTER_MARGIN_M = 120;
/** And to this far past the end of a street that crosses the edge, for the junction it ends at. */
const JUNCTION_M = 40;

/** The streets a tile's importer makes, as the boxes round them: from one junction of streets to the
 * next. Where a path meets a street, and where one segment goes on as another, the street goes on. */
function streetBoxes({ segments, connectors }: TileFacts) {
  const joints = new Set(connectors.map(({ geometry }) => String(geometry[0]?.[0])));
  /** The pieces between two connectors, and by connector those that end there. */
  const pieces: { box: Limits; ends: [string, string] }[] = [];
  const at = new Map<string, number[]>();
  for (const { props, geometry } of segments) {
    const tag = { highway: String(props.class) };
    if (props.subtype !== 'road' || !drivableClass({ tag } as never)) continue;
    for (const line of geometry) {
      let from = 0;
      for (let i = 1; i < line.length; i++) {
        if (i < line.length - 1 && !joints.has(String(line[i]))) continue;
        const ends: [string, string] = [String(line[from]), String(line[i])];
        for (const end of ends) at.set(end, [...(at.get(end) ?? []), pieces.length]);
        pieces.push({ box: bboxOf([line.slice(from, i + 1)]), ends });
        from = i;
      }
    }
  }
  const boxes: Limits[] = [];
  const seen = new Set<number>();
  pieces.forEach((_, first) => {
    if (seen.has(first)) return;
    seen.add(first);
    const box = { ...pieces[first]!.box };
    const open = [first];
    for (const n of open) {
      const piece = pieces[n]!;
      box.minX = Math.min(box.minX, piece.box.minX);
      box.minY = Math.min(box.minY, piece.box.minY);
      box.maxX = Math.max(box.maxX, piece.box.maxX);
      box.maxY = Math.max(box.maxY, piece.box.maxY);
      for (const end of piece.ends) {
        const here = at.get(end)!;
        if (here.length !== 2) continue;
        for (const next of here)
          if (!seen.has(next)) {
            seen.add(next);
            open.push(next);
          }
      }
    }
    boxes.push(box);
  });
  return boxes;
}

/** What is imported for a quarter: the quarter, its margin, and the whole of every street that
 * reaches over its edge, so that both quarters see the same street with the same middle. Never more
 * than the tile. */
function readBox(frame: TileFrame, facts: TileFacts, own: Box): Box {
  const { tile, mPerUnit } = frame;
  const reach = QUARTER_MARGIN_M / mPerUnit,
    past = JUNCTION_M / mPerUnit;
  const box: Box = [own[0] - reach, own[1] - reach, own[2] + reach, own[3] + reach];
  for (const { minX, minY, maxX, maxY } of streetBoxes(facts)) {
    if (maxX < own[0] || minX > own[2] || maxY < own[1] || minY > own[3]) continue;
    box[0] = Math.min(box[0], minX - past);
    box[1] = Math.min(box[1], minY - past);
    box[2] = Math.max(box[2], maxX + past);
    box[3] = Math.max(box[3], maxY + past);
  }
  const [x, y] = [tile.x * EXTENT, tile.y * EXTENT];
  return [
    Math.max(box[0], x),
    Math.max(box[1], y),
    Math.min(box[2], x + EXTENT),
    Math.min(box[3], y + EXTENT),
  ];
}

/** The facts that reach a box (`tileOsm` keeps to the tile, with the same margin). */
function factsIn(facts: TileFacts, [x0, y0, x1, y1]: Box): TileFacts {
  const margin = 96;
  const within = (list: RawFeature[]) =>
    list.filter(({ geometry }) => {
      const box = bboxOf(geometry);
      return (
        box.maxX >= x0 - margin &&
        box.minX <= x1 + margin &&
        box.maxY >= y0 - margin &&
        box.minY <= y1 + margin
      );
    });
  return Object.fromEntries(
    Object.entries(facts).map(([name, list]) => [name, within(list as RawFeature[])]),
  ) as unknown as TileFacts;
}

/** Whether a block draws a road or a junction of the city it imported: each is drawn whole, by one
 * block. `inBlock` says whether a point lies in the block. The rule: where its middle lies, a road's
 * halfway along its line, a junction's where its nodes are on average (with the roads inside it).
 *
 * The one place that decides it. To join streets across the edges of tiles, replace this function:
 * whatever it says, the surface, the paint, the crossings, the kerbs and the deck of the item follow
 * (`streetShare`). Two blocks agree only where they import the same city round the item. */
export function ownsStreet(
  city: CompiledCity,
  item: { road: number } | { node: number },
  inBlock: (p: Vec2) => boolean,
): boolean {
  const road = 'road' in item ? city.roads[item.road]! : undefined;
  const node = 'node' in item ? city.nodes[item.node]! : undefined;
  const group = (road ?? node)!.group;
  if (group !== undefined) {
    const at = city.groups![group]!.nodes.map((n) => city.nodes[n]!.pos);
    return inBlock({
      x: at.reduce((sum, p) => sum + p.x, 0) / at.length,
      y: at.reduce((sum, p) => sum + p.y, 0) / at.length,
    });
  }
  if (node) return inBlock(node.pos);
  const lengths = cumulativeLengths(road!.reference);
  return inBlock(pointAtDistance(road!.reference, lengths, lengths.at(-1)! / 2));
}

/** A kerb or a line at the edge of a street belongs to the street this near to it, metres. */
const BESIDE_M = 6;

/** Whether what lies at a point of a street's surface is the block's to draw: as the road or the
 * junction it is part of (`ownsStreet`). */
function streetShare(city: CompiledCity, inBlock: (p: Vec2) => boolean) {
  const items: { ring: Vec2[]; own: boolean; order: number }[] = [];
  const add = (ring: readonly Vec2[], own: boolean) => {
    if (ring.length < 3) return;
    const box = boxOf(ring);
    // Where two overlap (a bridge over a street) every block must choose the same.
    const order = (box.minX + box.maxX) * 1e4 + box.minY + box.maxY;
    items.push({ ring: [...ring, ring[0]!], own, order });
  };
  for (const node of city.nodes)
    for (const ring of drawnRings(city, node))
      add(ring, ownsStreet(city, { node: node.idx }, inBlock));
  for (const road of city.roads) add(road.surface, ownsStreet(city, { road: road.idx }, inBlock));
  if (!items.length) return inBlock;
  const index = new Flatbush(items.length);
  for (const { ring } of items) {
    const { minX, minY, maxX, maxY } = boxOf(ring);
    index.add(minX, minY, maxX, maxY);
  }
  index.finish();
  return (p: Vec2) => {
    let best: (typeof items)[number] | undefined,
      away = BESIDE_M;
    for (const i of index.search(p.x - away, p.y - away, p.x + away, p.y + away)) {
      const item = items[i]!;
      const d = pointInPolygon(p, item.ring) ? 0 : nearestOnPolyline(item.ring, p).away;
      if (d < away || (best && d === away && item.order < best.order)) [best, away] = [item, d];
    }
    return best ? best.own : inBlock(p);
  };
}

/** A geometry of the triangles in `index`, and of the vertices they use. `extra` vertices follow those
 * it has: each a mixture of three of them. */
function remade(
  geometry: BufferGeometry,
  index: readonly number[],
  extra: readonly { of: readonly number[]; by: readonly number[] }[] = [],
) {
  const made = new BufferGeometry();
  const count = geometry.getAttribute('position').count;
  const place = new Int32Array(count + extra.length).fill(-1);
  const used: number[] = [];
  const indices = new Uint32Array(index.length);
  index.forEach((v, i) => {
    if (place[v]! < 0) place[v] = used.push(v) - 1;
    indices[i] = place[v]!;
  });
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const { itemSize, normalized } = attribute as BufferAttribute;
    const old = attribute.array as TypedArray;
    const array = new (old.constructor as new (n: number) => TypedArray)(used.length * itemSize);
    used.forEach((v, i) => {
      for (let k = 0; k < itemSize; k++)
        if (v < count) array[i * itemSize + k] = old[v * itemSize + k]!;
        else {
          const { of, by } = extra[v - count]!;
          array[i * itemSize + k] = of.reduce(
            (sum, u, j) => sum + by[j]! * old[u * itemSize + k]!,
            0,
          );
        }
    });
    made.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
  }
  return made.setIndex(new BufferAttribute(indices, 1));
}

/** The triangles of a geometry (y up) whose middle, seen from above, is to be kept. */
function trianglesAt(geometry: BufferGeometry, keep: (p: Vec2) => boolean) {
  const { position } = geometry.attributes;
  if (!position?.count) return geometry;
  const list = geometry.index;
  const index: number[] = [];
  for (let i = 0; i < (list?.count ?? position.count); i += 3) {
    const v = [0, 1, 2].map((k) => list?.getX(i + k) ?? i + k);
    const mean = (of: (v: number) => number) => (of(v[0]!) + of(v[1]!) + of(v[2]!)) / 3;
    if (keep({ x: mean((n) => position.getX(n)), y: mean((n) => position.getZ(n)) }))
      index.push(...v);
  }
  return remade(geometry, index);
}

type Limits = ReturnType<typeof boxOf>;
const inLimits = ({ minX, minY, maxX, maxY }: Limits, { x, y }: Vec2) =>
  x >= minX && x < maxX && y >= minY && y < maxY;

/** A geometry (y up) cut at the sides of a box, seen from above. */
function trianglesIn(geometry: BufferGeometry, limits: Limits) {
  const { position } = geometry.attributes;
  if (!position?.count) return geometry;
  const list = geometry.index;
  const index: number[] = [];
  const extra: { of: number[]; by: number[] }[] = [];
  const sides = (
    [
      ['x', limits.minX, 1],
      ['x', limits.maxX, -1],
      ['y', limits.minY, 1],
      ['y', limits.maxY, -1],
    ] as const
  ).filter(([, at]) => Number.isFinite(at));
  for (let i = 0; i < (list?.count ?? position.count); i += 3) {
    const of = [0, 1, 2].map((k) => list?.getX(i + k) ?? i + k);
    let ring = of.map((v, k) => ({
      x: position.getX(v),
      y: position.getZ(v),
      by: [0, 1, 2].map((j) => Number(j === k)),
      v,
    }));
    for (const [axis, at, sign] of sides) {
      const inside = ring.map((p) => (p[axis] - at) * sign >= 0);
      if (inside.every(Boolean)) continue;
      ring = ring.flatMap((p, k) => {
        const next = ring[(k + 1) % ring.length]!;
        const kept = inside[k] ? [p] : [];
        if (inside[k] === inside[(k + 1) % ring.length]) return kept;
        const t = (at - p[axis]) / (next[axis] - p[axis]);
        const by = p.by.map((w, j) => w + t * (next.by[j]! - w));
        const cut = { x: p.x + t * (next.x - p.x), y: p.y + t * (next.y - p.y), by, v: -1 };
        return [...kept, { ...cut, [axis]: at }];
      });
      if (!ring.length) break;
    }
    const corners = ring.map(({ v, by }) =>
      v >= 0 ? v : position.count + extra.push({ of, by }) - 1,
    );
    for (let k = 2; k < corners.length; k++) index.push(corners[0]!, corners[k - 1]!, corners[k]!);
  }
  return remade(geometry, index, extra);
}

/** What of an object and all in it lies in a box: meshes are cut at its sides, instances and lines go
 * by where they stand. */
function cutObject(root: Object3D, limits: Limits) {
  root.updateMatrixWorld(true);
  const at = new Vector3();
  /** Attributes shared by several meshes (a crown and its shade) stay shared. */
  const kept = new Map<unknown, InstancedBufferAttribute>();
  const pick = (attribute: InstancedBufferAttribute, which: readonly number[]) => {
    let made = kept.get(attribute);
    if (!made) {
      const { itemSize, normalized, meshPerAttribute } = attribute;
      const old = attribute.array as TypedArray;
      const array = new (old.constructor as new (n: number) => TypedArray)(which.length * itemSize);
      which.forEach((n, i) =>
        array.set(old.subarray(n * itemSize, (n + 1) * itemSize), i * itemSize),
      );
      made = new InstancedBufferAttribute(array, itemSize, normalized, meshPerAttribute);
      kept.set(attribute, made);
    }
    return made;
  };
  /** A copy of a geometry with some of its instances. */
  const some = <G extends BufferGeometry>(geometry: G, which: readonly number[]) => {
    const own = Object.entries(geometry.attributes).filter(
      ([, a]) => (a as InstancedBufferAttribute).isInstancedBufferAttribute,
    );
    if (!own.length) return geometry;
    const made = new (geometry.constructor as new () => G)();
    made.setIndex(geometry.index);
    for (const [name, a] of Object.entries(geometry.attributes)) made.setAttribute(name, a);
    for (const [name, a] of own)
      made.setAttribute(name, pick(a as InstancedBufferAttribute, which));
    return made;
  };
  const list = (n: number, stands: (i: number) => Vector3) =>
    Array.from({ length: n }, (_, i) => i).filter((i) => {
      const { x, z } = stands(i);
      return inLimits(limits, { x, y: z });
    });
  root.traverse((object) => {
    const mesh = object as Mesh & InstancedMesh & { isLine?: boolean; isLineSegments?: boolean };
    const geometry = mesh.geometry as BufferGeometry | undefined;
    const position = geometry?.getAttribute('position');
    if (!geometry || !position?.count) return;
    const world = object.matrixWorld;
    if (mesh.isInstancedMesh) {
      const { instanceMatrix, instanceColor } = mesh;
      const which = list(mesh.count, (i) =>
        at.fromArray(instanceMatrix.array, i * 16 + 12).applyMatrix4(world),
      );
      mesh.instanceMatrix = pick(instanceMatrix, which);
      if (instanceColor) mesh.instanceColor = pick(instanceColor, which);
      mesh.geometry = some(geometry, which);
      mesh.count = which.length;
    } else if ((geometry as InstancedBufferGeometry).isInstancedBufferGeometry) {
      // A wire from `wa` to `wb` (power-wires.ts), a light at its centre (airfield-lights.ts).
      const from = geometry.getAttribute('wa') ?? geometry.getAttribute('centreSize'),
        to = geometry.getAttribute('wb') ?? from;
      if (!from) return;
      const instanced = geometry as InstancedBufferGeometry;
      const which = list(instanced.instanceCount, (i) =>
        at
          .set(from.getX(i) + to!.getX(i), from.getY(i) + to!.getY(i), from.getZ(i) + to!.getZ(i))
          .divideScalar(2)
          .applyMatrix4(world),
      );
      const made = some(instanced, which);
      made.instanceCount = which.length;
      mesh.geometry = made;
      object.visible = which.length > 0;
    } else if (mesh.isMesh && isPlain(object)) mesh.geometry = trianglesIn(geometry, limits);
    else if (mesh.isLineSegments && isPlain(object) && !geometry.index) {
      const index: number[] = [];
      for (let i = 0; i + 1 < position.count; i += 2) {
        const [x, y] = [
          (position.getX(i) + position.getX(i + 1)) / 2,
          (position.getZ(i) + position.getZ(i + 1)) / 2,
        ];
        if (inLimits(limits, { x, y })) index.push(i, i + 1);
      }
      mesh.geometry = remade(geometry, index);
    } else {
      geometry.computeBoundingBox();
      const { x, z } = geometry.boundingBox!.getCenter(at).applyMatrix4(world);
      // Not `visible`: what hangs from it goes by its own place.
      if (!inLimits(limits, { x, y: z })) mesh.geometry = new BufferGeometry();
    }
  });
  return root;
}

const isPlain = (object: Object3D) =>
  object.matrixWorld.elements.every((value, i) => value === Number(i % 5 === 0));

// --- The build ----------------------------------------------------------------------------------

/** The app's terrain grid over a box of the tile (its cells: west, north, east, south) and a margin,
 * its nodes on a lattice every tile shares (so two tiles agree along their edge), in the frame at
 * `place`. */
function detailTerrain(
  frame: TileFrame,
  heightAt: HeightAt,
  cells: number,
  place: PartPlace,
  [west, north, east, south]: Box,
): NonNullable<City['terrain']> {
  const margin = 3;
  const cellU = EXTENT / cells,
    cellM = frame.sideM / cells,
    cols = east - west + 2 * margin + 1,
    rows = south - north + 2 * margin + 1;
  const u0 = frame.cx - EXTENT / 2 + (west - margin) * cellU,
    v0 = frame.cy - EXTENT / 2 + (north - margin) * cellU;
  const metres = new Float32Array(cols * rows);
  let low = Infinity;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const h = heightAt(u0 + c * cellU, v0 + r * cellU);
      metres[r * cols + c] = h;
      if (h < low) low = h;
    }
  const baseM = Math.floor(low);
  const bytes = new Uint8Array(metres.length * 2);
  for (let i = 0; i < metres.length; i++) {
    const v = Math.max(0, Math.min(32767, Math.round((metres[i]! - baseM) * 10)));
    bytes[i * 2] = v & 0xff;
    bytes[i * 2 + 1] = v >> 8;
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    source: 'Mapterhorn (prototype)',
    originM: {
      x: (-frame.sideM / 2 + (west - margin) * cellM - place.x) / place.scale,
      y: (-frame.sideM / 2 + (north - margin) * cellM - place.y) / place.scale,
    },
    cellM: cellM / place.scale,
    cols,
    rows,
    baseM,
    heights: btoa(binary),
  };
}

const PIER_COLOUR = 0x95a29c;
const KERB_COLOUR = 0xc9c9bb;

type Imported = ReturnType<typeof importOsmData>;
const problemOf = (result: Imported) =>
  result.ok ? undefined : result.diagnostics.findLast((d) => d.severity === 'error');
const brief = (result: Imported) => {
  const problem = problemOf(result);
  return `${problem?.code}: ${problem?.message.split('\n').slice(0, 2).join(' ').slice(0, 260)}`;
};

/** The near detail of a tile, a part at a time: yields each layer once it is made, in the order of
 * `detailLayers`, and nothing in between where the caller may pause; returns what was measured. A
 * layer that failed is left out. A part's buffers may be handed over before the next step.
 * `buildings` are the tile's own (assemble.ts), in the tile's frame: they replace what the importer
 * would read, so a sheet's rules decide them here too. */
export function* detailParts(
  frame: TileFrame,
  facts: TileFacts,
  buildings: readonly ContextAreaFeature[],
  heightAt: HeightAt,
  options: DetailOptions,
): Generator<DetailPart | undefined, DetailStats> {
  const stats: DetailStats = {
    ok: false,
    errors: [],
    stages: {},
    sizes: {},
    totalMs: 0,
    counts: {},
  };
  const started = performance.now();
  for (const quarter of options.quarters ?? [undefined]) {
    if (yield* blockParts(frame, facts, buildings, heightAt, options, quarter, stats))
      stats.ok = true;
    stats.totalMs = performance.now() - started;
    yield;
  }
  return stats;
}

/** All of it at once. */
export function buildDetail(...args: Parameters<typeof detailParts>): {
  parts: DetailPart[];
  stats: DetailStats;
} {
  const steps = detailParts(...args);
  const parts: DetailPart[] = [];
  for (;;) {
    const next = steps.next();
    if (next.done) return { parts, stats: next.value };
    if (next.value) parts.push(next.value);
  }
}

/** The parts of one block: the tile, or a quarter of it. False if there is no detail for it. */
function* blockParts(
  frame: TileFrame,
  facts: TileFacts,
  buildings: readonly ContextAreaFeature[],
  heightAt: HeightAt,
  options: DetailOptions,
  quarter: number | undefined,
  stats: DetailStats,
): Generator<DetailPart | undefined, boolean> {
  const { stages, errors, counts } = stats;
  const wanted = new Set<string>(options.layers);
  const count = (name: string, n: number) => (counts[name] = (counts[name] ?? 0) + n);
  const stage = <T>(name: string, work: () => T): T => {
    const start = performance.now();
    try {
      return work();
    } finally {
      stages[name] = (stages[name] ?? 0) + performance.now() - start;
    }
  };
  const failed = (name: string, error: unknown) =>
    void errors.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  /** A stage whose failure costs its layer only. */
  const attempt = <T>(name: string, work: () => T): T | undefined => {
    try {
      return stage(name, work);
    } catch (error) {
      return failed(name, error);
    }
  };
  /** Likewise for a generator of the app, with a pause wherever it makes one. */
  function* attemptAll<T>(name: string, start: () => Generator<unknown, T>) {
    try {
      const parts = start();
      for (;;) {
        const next = stage(name, () => parts.next());
        if (next.done) return next.value;
        yield;
      }
    } catch (error) {
      return failed(name, error);
    }
  }

  // The block. Its edges with the tile's other blocks are where the tile's middle lines are; on the
  // tile's own edge it draws what the whole tile would.
  const { tile } = frame;
  const [tx, ty] = [tile.x * EXTENT, tile.y * EXTENT];
  let own: Box = [tx, ty, tx + EXTENT, ty + EXTENT],
    read = own,
    near = facts;
  if (quarter !== undefined) {
    const [x, y] = [tx + (quarter & 1) * (EXTENT / 2), ty + (quarter >> 1) * (EXTENT / 2)];
    own = [x, y, x + EXTENT / 2, y + EXTENT / 2];
    read = readBox(frame, facts, own);
    near = factsIn(facts, read);
  }
  const cornersOf = ([west, north, east, south]: Box): [number, number][] => {
    const nw = unitToLonLat(west, north),
      se = unitToLonLat(east, south);
    return [
      [nw.lon, nw.lat],
      [se.lon, nw.lat],
      [se.lon, se.lat],
      [nw.lon, se.lat],
    ];
  };

  // Facts to a city.
  const osm = stage('core: facts as OSM data', () =>
    tileOsm(frame, near, { landCover: options.landCover }),
  );
  const sum = stats.osm as unknown as Record<string, number> | undefined;
  if (sum) for (const [name, n] of Object.entries(osm.counts)) sum[name]! += n as number;
  else stats.osm = osm.counts;
  yield;
  // The block as a box, not a ring: a ring's import removes the minor streets it cuts back to
  // their junctions (TASK-198), which would leave a gap along every tile's edge.
  const corners = cornersOf(read);
  const lons = corners.map((corner) => corner[0]),
    lats = corners.map((corner) => corner[1]);
  const importOptions = {
    importerVersion: 'globe-prototype',
    bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)] as [
      number,
      number,
      number,
      number,
    ],
    terrain: false,
    // Only the simulation needs these: bus lines are not drawn, and the city is compiled below.
    busStops: false,
    finalCompile: false,
  };
  const tryImport = (data: typeof osm.data): Imported => {
    try {
      return importOsmData(data, importOptions);
    } catch (error) {
      return {
        ok: false,
        diagnostics: [
          {
            severity: 'error',
            code: 'import_failed',
            message: String((error as Error)?.stack ?? error),
            refs: [],
          },
        ],
      };
    }
  };
  let place: PartPlace = { x: 0, y: 0, scale: 1 };
  /** Into the block's own frame, and back. */
  const toOwn = (p: Vec2) => ({
    x: (p.x - place.x) / place.scale,
    y: (p.y - place.y) / place.scale,
  });
  const toTile = (p: Vec2) => ({ x: p.x * place.scale + place.x, y: p.y * place.scale + place.y });
  const cellU = EXTENT / options.cells;
  const reach = {
    ...toLocal(frame, [read[0], read[1]]),
    to: toLocal(frame, [read[2], read[3]]),
  };
  const houses = buildings.filter((feature) => {
    if (quarter === undefined) return true;
    const box = boxOf(feature.rings[0]!);
    return (
      box.maxX >= reach.x && box.minX <= reach.to.x && box.maxY >= reach.y && box.minY <= reach.to.y
    );
  });
  /** The tile's ground and its own buildings, as its sheets drew them, in an imported city. Gives
   * the buildings this block draws. */
  const furnish = (city: City) => {
    const geo = city.geo!;
    geo.source.attribution =
      '© OpenStreetMap contributors, Overture Maps Foundation (https://docs.overturemaps.org/attribution)';
    place = {
      ...toLocal(frame, lonLatToUnit(geo.origin.lon, geo.origin.lat)),
      scale: quarter === undefined ? 1 : frame.scale / geo.scale,
    };
    city.terrain = stage('core: terrain grid', () =>
      detailTerrain(frame, heightAt, options.cells, place, [
        Math.floor((read[0] - tx) / cellU),
        Math.floor((read[1] - ty) / cellU),
        Math.ceil((read[2] - tx) / cellU),
        Math.ceil((read[3] - ty) / cellU),
      ]),
    );
    const move = (rings: Vec2[][]) => rings.map((ring) => ring.map(toOwn));
    const moved = houses.map((feature) => ({
      ...feature,
      rings: move(feature.rings),
      ...(feature.parts && {
        parts: feature.parts.map((part) => ({ ...part, rings: move(part.rings) })),
      }),
    }));
    city.context = {
      ...city.context,
      features: [
        ...(city.context?.features ?? []).filter(
          (f) => !(f.kind === 'area' && f.class === 'building'),
        ),
        ...moved,
      ],
    };
  };
  /** Imported, furnished and compiled: or why not. */
  function* cityOf(
    data: typeof osm.data,
  ): Generator<undefined, Imported & { compiled?: CompiledCity }> {
    const imported = stage('core: import', () => tryImport(data));
    yield;
    if (!imported.ok) return imported;
    const { city } = imported;
    furnish(city);
    let compiled = stage('core: network compile', () => compile(city));
    if (!compiled.ok) {
      // A car park the compiler rejects is dropped, as the importer's own last compile does.
      stage('core: network compile', () => compileDroppingParking(city, []));
      compiled = stage('core: network compile', () => compile(city));
    }
    yield;
    return compiled.ok ? { ...imported, compiled: compiled.compiled } : compiled;
  }
  let made = yield* cityOf(osm.data);
  if (!made.ok && problemOf(made)?.code !== 'osm_no_drivable_ways') {
    // The importer was written for OSM extracts and stops on some tiles. Once more without the
    // car parks (their driveways are the usual cause); failing that, the tile without streets.
    const parking = (tag: Record<string, string | undefined>) =>
      tag.amenity === 'parking' ||
      tag.amenity === 'parking_space' ||
      tag.amenity === 'parking_entrance' ||
      tag.parking !== undefined;
    const again = yield* cityOf({
      ...osm.data,
      node: osm.data.node.map((node) => (parking(node.tag) ? { ...node, tag: {} } : node)),
      way: osm.data.way.filter((way) => !parking(way.tag)),
      relation: osm.data.relation.filter((relation) => !parking(relation.tag)),
    });
    if (again.ok) {
      errors.push(`import: car parks left out after ${brief(made)}`);
      count('withoutParking', 1);
      made = again;
    }
  }
  let source: City, compiledCity: CompiledCity;
  if (made.ok) {
    source = made.city;
    compiledCity = made.compiled!;
  } else {
    if (problemOf(made)?.code !== 'osm_no_drivable_ways') {
      errors.push(`import: streets and rails left out after ${brief(made)}`);
      count('streetless', 1);
    }
    // No street in the block: the land alone.
    const geo = project(osm.data, importOptions, []);
    if (typeof geo === 'string') {
      errors.push(`import: ${geo}`);
      return false;
    }
    const [west, south, east, north] = geo.bbox;
    const ring = corners.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
    const positions = new Map(osm.data.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
    source = {
      schemaVersion: 3,
      version: 0,
      name: 'Overture tile',
      drivingSide: 'right',
      geo,
      markingTheme: 'de',
      nodes: {},
      roads: {},
      places: {},
      nextId: 1,
      context: {
        features: stage('core: import', () =>
          importContext(
            osm.data,
            positions,
            {
              min: lonLatToLocal(geo, { lon: west, lat: north }),
              max: lonLatToLocal(geo, { lon: east, lat: south }),
              ring: [...ring, ring[0]!],
            },
            [],
            true,
          ),
        ),
      },
    } as City;
    count('roadless', 1);
    furnish(source);
    const compiled = stage('core: network compile', () => compile(source));
    if (!compiled.ok) {
      errors.push(`compile: ${compiled.diagnostics.find((d) => d.severity === 'error')?.code}`);
      return false;
    }
    compiledCity = compiled.compiled;
    yield;
  }
  const geo = source.geo!;
  const city = paintedCity(compiledCity);
  source = stage('buildings: unlabelled garages', () => withUnlabelledGarages(source));
  const rendered = withRoundaboutIslands(source);
  const features = rendered.context?.features ?? [];
  const palette = mapPalettes.light;

  // What of it this block draws.
  const drawnBuildings = houses.filter(
    (feature) => quarter === undefined || quarterAt(middleOf(feature)) === quarter,
  );
  const refs = new Set(drawnBuildings.map((feature) => feature.ref));
  /** Without the buildings the tile's other blocks draw. */
  const drawnFeatures = <T extends ContextFeature>(list: readonly T[]) =>
    quarter === undefined
      ? list
      : list.filter((f) => !(f.kind === 'area' && f.class === 'building') || refs.has(f.ref));
  const inBlock = (p: Vec2) => quarter === undefined || quarterAt(toTile(p)) === quarter;
  const middle = toOwn({ x: 0, y: 0 });
  const limits: Limits = {
    minX: quarter !== undefined && quarter & 1 ? middle.x : -Infinity,
    minY: quarter !== undefined && quarter >> 1 ? middle.y : -Infinity,
    maxX: quarter === undefined || quarter & 1 ? Infinity : middle.x,
    maxY: quarter === undefined || quarter >> 1 ? Infinity : middle.y,
  };
  const cut = <T extends Object3D>(object: T): T =>
    quarter === undefined ? object : (cutObject(object, limits) as T);
  const inShare = quarter === undefined ? inBlock : streetShare(city, inBlock);
  const ofStreets = (geometry: BufferGeometry) =>
    quarter === undefined ? geometry : trianglesAt(geometry, inShare);

  // Roads and heights: one generator in the app, timed between its yields (after the heights; then
  // its last five: junctions, places and signals, context, draped surfaces, markings). The heights
  // need the buildings (a house levels its ground); what follows makes walls and roofs of them,
  // which the streets need not wait for: they are made with their own layer.
  const early = { ...rendered };
  copiedFrom(early, asMapped(rendered));
  const parts = buildGeometryParts(city, early, true, palette);
  const took: number[] = [];
  let geometry;
  for (;;) {
    const start = performance.now();
    const next = parts.next();
    took.push(performance.now() - start);
    if (next.done) {
      geometry = next.value;
      break;
    }
    early.context = { ...rendered.context, features: [] };
    yield;
  }
  const last = took.length - 1;
  const add = (name: string, ms: number) => (stages[name] = (stages[name] ?? 0) + ms);
  add('core: heights and graded ground', took[0]!);
  add(
    'streets: road and junction surfaces',
    took.slice(1, last - 4).reduce((all, ms) => all + ms, 0),
  );
  add('streets: places and signals', took[last - 4]! + took[last - 3]!);
  add('streets: surfaces draped on terrain', took[last - 2]!);
  add('streets: markings', took[last - 1]! + took[last]!);
  const heights = geometry.heights,
    terrain = heights.terrain;
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);

  const half = frame.sideM / 2;
  const inTile = (p: Vec2) => {
    const { x, y } = toTile(p);
    return Math.abs(x) <= half && Math.abs(y) <= half && inBlock(p);
  };

  const elements = new Map<Object3D, string>();
  const lambert = (colour: number) => new MeshLambertMaterial({ color: colour, side: DoubleSide });
  const mesh = (shape: BufferGeometry, material: Material, shadow = false) => {
    const made = new Mesh(shape, material);
    made.receiveShadow = true;
    made.castShadow = shadow;
    return made;
  };
  const density = attempt('greenery: built density', () => builtDensity(features));
  const texture = density?.texture.image as
    { data: Uint8Array; width: number; height: number } | undefined;
  let sent = 0;
  /** A layer that is made. */
  const part = (name: DetailLayer, packer: Packer): DetailPart => {
    const { layer, transfer } = stage('core: hand-over', () => packer.done());
    const size = layer.sizes[name];
    const total = (stats.sizes[name] ??= { objects: 0, triangles: 0, bytes: 0, skipped: 0 });
    if (size) for (const key of Object.keys(total) as (keyof LayerSize)[]) total[key] += size[key];
    if (!total.objects && !total.skipped) delete stats.sizes[name];
    return {
      name,
      block: quarter ?? 0,
      blocks: quarter === undefined ? 1 : 4,
      layer,
      transfer,
      place,
      bytes: size?.bytes ?? 0,
      ...(!sent++ &&
        density &&
        texture && {
          density: {
            data: texture.data.slice(),
            width: texture.width,
            height: texture.height,
            rect: density.rect,
          },
        }),
    };
  };

  // Rail and tunnels are made first: they open the ground.
  const rail = stage('rail: tracks and structures', () => buildRail(city, rendered, heights));
  openGround(terrain, rail.openedGround);
  yield;
  const tunnels = stage('bridges: tunnels', () => buildTunnels(city, heights, rail.heights));
  const mapped = asMapped(source);
  const hasRoads = Object.keys(source.roads ?? {}).length > 0;
  yield;

  if (wanted.has('streets')) {
    const packer = new Packer();
    const asphalt = lambert(style.asphalt);
    asphalt.map = surfaceTexture('asphalt');
    packer.add('streets', mesh(ofStreets(geometry.surfaces), asphalt));
    const paint = new MeshLambertMaterial({
      color: 0xffffff,
      side: DoubleSide,
      vertexColors: true,
    });
    thinPaint(paint);
    packer.add('streets', mesh(ofStreets(geometry.markings), paint));
    packer.add(
      'streets',
      mesh(
        ofStreets(geometry.crossings),
        lambert(markingThemes[cityMarkingTheme(source)].colors.stop),
      ),
    );
    const places = mesh(
      geometry.places,
      new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide, vertexColors: true }),
    );
    places.name = 'places';
    setGroundTier(places.material, groundTier.places);
    packer.add('streets', cut(places), undefined, 'place');
    yield;
    const walk = yield* attemptAll('streets: footpaths', () =>
      buildWalkParts(city, rendered, heights, tunnels.rings),
    );
    const { walk: tones } = palette;
    for (const [shape, colour] of walk
      ? ([
          [walk.sidewalks, tones.sidewalk],
          [walk.footways, tones.footway],
          [walk.steps, tones.steps],
        ] as const)
      : [])
      packer.add('streets', cut(mesh(shape, lambert(colour))), undefined, 'walk');
    const lots = attempt('streets: parking', () => lotGeometry(city, rendered, terrain));
    const strips = attempt('streets: parking', () => stripGeometry(city, rendered, heights));
    if (lots)
      packer.add(
        'streets',
        cut(mesh(lots.surface, lambert(palette.context.parking))),
        undefined,
        'lot',
      );
    if (strips) {
      packer.add(
        'streets',
        cut(mesh(strips.surface, lambert(style.context.parking))),
        undefined,
        'lot',
      );
      packer.add('streets', cut(mesh(strips.paint, lambert(style.stall))));
    }
    yield;
    if (hasRoads) {
      // The kerbs are the street's surface. They come with the lamps, which give way to the trees;
      // the kerbs do not, so they need not wait for them.
      const kerbs = yield* attemptAll('streets: kerbs', () => placeStreetParts(city, mapped, []));
      if (kerbs)
        attempt('streets: kerbs', () =>
          packer.add(
            'streets',
            mesh(ofStreets(buildCurbs(kerbs.curbs, city, heights)), lambertOneSided(KERB_COLOUR)),
          ),
        );
    }
    yield part('streets', packer);
  }

  // The ground: the terrain mesh cut to the block, with the land cover cut into it.
  if (wanted.has('ground')) {
    const ring = cornersOf(own).map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
    const grid = rendered.terrain!;
    const bounds = {
      minX: grid.originM.x,
      minY: grid.originM.y,
      maxX: grid.originM.x + (grid.cols - 1) * grid.cellM,
      maxY: grid.originM.y + (grid.rows - 1) * grid.cellM,
    };
    const ground = attempt('ground: mesh, cut to the tile', () =>
      clipGround(groundMesh(terrain, bounds, -0.04), ring),
    );
    yield;
    const cover =
      ground &&
      attempt('ground: land cover cut into the mesh', () => {
        const surface = ground.clone().translate(0, 0.015, 0);
        return buildTerrainGround(surface, withAllotmentAreas(features, rendered), palette);
      });
    if (cover) {
      const material = groundMaterial();
      material.forceSinglePass = true;
      blendBands(material);
      material.transparent = false;
      material.depthWrite = true;
      const surroundings = mesh(withSkirt(cover.opaque, ring), material);
      surroundings.renderOrder = 3;
      yield part('ground', new Packer().add('ground', surroundings, undefined, 'surroundings'));
    }
  }

  // The model city's near detail (Scene3D.styleExtrasParts), here for the whole block.
  const origin = geo.origin;
  const centre = toOwn(toLocal(frame, [(own[0] + own[2]) / 2, (own[1] + own[3]) / 2]));
  const extent = (own[2] - own[0]) * frame.mPerUnit;
  const region = roofRegion(source.country, origin);
  const sun = origin.lat < 0 ? -1 : 1;
  if (wanted.has('buildings')) {
    const packer = new Packer();
    const context =
      drawnBuildings.length > 0 &&
      attempt('buildings: walls and roofs on graded ground', () => {
        const context = { ...rendered.context, features: [...drawnFeatures(features)] };
        const made = buildMapContext(city, { ...rendered, context }, heights, true, palette);
        if (made.detailedBuildings.getAttribute('normal'))
          smoothFacadeNormals(made.detailedBuildings);
        return made;
      });
    yield;
    if (context) {
      const material = buildingMaterial(palette.buildings.window);
      material.side = DoubleSide;
      const walls = context.detailedBuildings;
      if (walls.getAttribute('normal')) {
        const walled = mesh(walls, material, true);
        // Only the tile's buildings carry their source's ref: a city wall's comes from an id made
        // for the importer (osm.ts), and an elevator shaft has none.
        walled.userData.sources = context.sources.detailed.map(({ ref, start, count }) =>
          refs.has(ref) ? { ref, start, count } : { start, count },
        );
        packer.add('buildings', walled, undefined, 'building');
      }
      const works = [...drawnFeatures(worksBuildings(features))];
      const guessed = attempt('buildings: guessed roofs and accessories', () =>
        guessedRoofs(context.roofs, works, centre, extent, material, region, sun),
      );
      if (guessed) packer.add('buildings', guessed.group, undefined, 'building');
      yield;
      const props = attempt('buildings: rooftop props', () =>
        rooftopProps(
          withoutStructureOutlines(guessed?.kept ?? works, features),
          (rings) => buildingBase(rings, terrain),
          centre,
          extent,
          false,
          { region, sun, ...(guessed && { roofs: guessed.roofInfo }) },
        ),
      );
      if (props) packer.add('buildings', props.group);
      yield;
      const balconyParts = attempt('buildings: balconies', () =>
        balconies(context.roofs, centre, Math.max(extent, balconyRadiusM), region, sun),
      );
      if (balconyParts) packer.add('buildings', balconyParts.group);
      const doors = attempt('buildings: garage doors', () =>
        garageDoors(
          context.roofs,
          [
            ...Object.values(source.roads ?? {}).map((road) => road.centerline),
            ...features.flatMap((f) =>
              f.kind === 'area' && f.class === 'parking' ? [[...f.rings[0]!, f.rings[0]![0]!]] : [],
            ),
          ],
          centre,
          Math.max(extent, garageDoorRadiusM),
          region,
        ),
      );
      if (doors) packer.add('buildings', doors.group);
    }
    if (context !== undefined) yield part('buildings', packer);
  }

  let water: ReturnType<typeof buildWater> | undefined;
  if (wanted.has('water')) {
    water = attempt('water: bodies, banks and surface', () =>
      buildWater(
        source.roads ?? {},
        features,
        palette,
        Object.values(source.walk?.links ?? {}),
        terrain,
      ),
    );
    const packer = new Packer();
    if (water && !water.empty) {
      elements.set(water.body, 'surroundings');
      elements.set(water.surface, 'water');
      for (const child of water.surface.children) elements.set(child, 'other');
      for (const child of water.body.children)
        elements.set(
          child,
          child.name === 'works gates'
            ? 'furniture'
            : child.name === 'water falls' || child.name === 'works foam'
              ? 'marking'
              : 'deck',
        );
      packer.add('water', cut(water.body), elements);
      packer.add('water', cut(water.surface), elements);
    }
    if (water) yield part('water', packer);
  }

  // Trees and street furniture are placed together: a lamp gives way to a tree.
  const needsTrees = wanted.has('trees') || wanted.has('greenery') || wanted.has('decor');
  const placed = needsTrees
    ? yield* attemptAll('trees: placement', () => placeTreesParts(city, treeContext(mapped)))
    : undefined;
  const clearance = stage('trees: placement', () => vegetationClearance(city, source, true));
  const clear = (p: Vec2, radius: number, mappedTree = false) =>
    clearance(p, radius, mappedTree) && !rail.inCutting(p) && !tunnels.open(p);
  const look: TreeLook = {
    weights: mixWeights(firstVisual, origin),
    season: foliageSeason(firstVisual, origin),
    colour: firstVisual.foliageColour,
    variation: firstVisual.colourVariation,
    castShadow: true,
    seasonal: firstVisual.seasonalTrees,
  };
  const season = look.season;
  let trees: NonNullable<typeof placed>['trees'] = [];
  if (placed) {
    yield;
    const kept = placed.trees.filter((t) =>
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
    );
    const banks =
      attempt('trees: placement', () =>
        slopeTrees(
          terrain,
          features,
          clear,
          kept,
          Math.max(0, treeCap - (placed.trees.length - placed.counts.osm)),
        ),
      ) ?? [];
    // Only the block's own: what stands past its edge is the next one's to plant.
    trees = kept.concat(banks).filter((tree) => inTile(tree.pos));
    count('trees', trees.length);
    yield;
  }
  if (wanted.has('trees') && placed) {
    const packer = new Packer();
    const vegetation = trees.length
      ? attempt('trees: meshes', () =>
          buildVegetation(trees, (p) => terrain.groundAt(p.x, p.y), look),
        )
      : undefined;
    if (vegetation) {
      // The model city's crowns in place of the kits' (the branched trees near the camera follow
      // it frame by frame in the app and are left out here).
      if (options.crowns === 'model')
        attempt('trees: crowns', () =>
          crownTwins(vegetation.group, season === 'winter').show(true),
        );
      packer.add('trees', vegetation.group, undefined, 'tree');
    }
    if (vegetation || !trees.length) yield part('trees', packer);
  }

  if (wanted.has('bridges')) {
    const packer = new Packer();
    elements.set(tunnels.group, 'deck');
    elements.set(tunnels.mouths, 'other');
    packer.add('bridges', cut(tunnels.group), elements);
    packer.add('bridges', mesh(ofStreets(geometry.slabs), lambert(0x899b99), true));
    const standing = geometry.piers.filter((pier) => quarter === undefined || inShare(pier));
    if (standing.length) {
      const transform = new Object3D();
      const piers = new InstancedMesh(
        new BoxGeometry(1.2, 1, 1.2),
        new MeshLambertMaterial({ color: PIER_COLOUR }),
        standing.length,
      );
      standing.forEach((pier, i) => {
        transform.position.set(pier.x, pier.base + pier.height / 2, pier.y);
        transform.scale.set(1, pier.height, 1);
        transform.updateMatrix();
        piers.setMatrixAt(i, transform.matrix);
      });
      piers.castShadow = piers.receiveShadow = true;
      packer.add('bridges', piers);
    }
    const footbridges = attempt('bridges: footbridges', () =>
      buildFootbridges(city, rendered, heights),
    );
    if (footbridges) packer.add('bridges', cut(footbridges.group), undefined, 'deck');
    count('piers', standing.length);
    yield part('bridges', packer);
  }

  if (wanted.has('rail')) {
    const packer = new Packer();
    elements.set(rail.group, 'rail');
    packer.add('rail', cut(rail.group), elements);
    if (rail.heights) {
      const catenary = attempt('rail: overhead wires', () =>
        buildCatenary(city, heights, rail.heights, trackRise(city, rail.heights!)),
      );
      if (catenary) packer.add('rail', cut(catenary.group), elements, 'rail');
    }
    yield part('rail', packer);
  }

  if (wanted.has('greenery')) {
    const packer = new Packer();
    const plants = yield* attemptAll('greenery: shrubs, hedges and beds', () =>
      greeneryParts(features, groundAt, centre, extent, season, {
        clear,
        shrub: (u: number) => modelShrub(season, u),
        hub: (p: Vec2) => Math.abs(groveDensity(p.x, p.y) - 0.55) < 0.1,
        leafy: true,
      }),
    );
    if (plants) {
      for (const child of plants.group.children)
        if (child.name.startsWith('shrub-')) elements.set(child, 'tree');
      packer.add('greenery', cut(plants.group), elements);
    }
    const groves = attempt('greenery: groves', () => {
      const grown = groveTrees(features, centre, extent, clear, density?.at, trees).filter((tree) =>
        inTile(tree.pos),
      );
      count('groveTrees', grown.length);
      const vegetation = buildVegetation(grown, (p) => terrain.groundAt(p.x, p.y), look);
      if (options.crowns === 'model') crownTwins(vegetation.group, season === 'winter').show(true);
      return vegetation;
    });
    if (groves) packer.add('greenery', groves.group, undefined, 'tree');
    yield;
    if (water && !water.empty) {
      const levels = water.levels;
      const waterPlants = attempt('greenery: water plants', () =>
        buildWaterPlants(
          waterPlantSpots(
            levels,
            centre,
            extent,
            clear,
            groundAt,
            features.flatMap((f) =>
              f.kind === 'area' && (f.class === 'water' || f.sub === 'pier')
                ? [{ class: f.class, sub: f.sub, rings: f.rings }]
                : [],
            ),
            density?.at,
          ),
          season,
        ),
      );
      if (waterPlants) packer.add('greenery', cut(waterPlants.group), undefined, 'tree');
    }
    const pitches = attempt('greenery: pitch lines', () =>
      pitchMarkings(features, groundAt, centre, extent),
    );
    if (pitches) packer.add('greenery', cut(pitches.group), undefined, 'marking');
    const allotments = attempt('greenery: allotments', () =>
      buildAllotments(allotmentLayouts(mapped).values(), groundAt, (p, radius) => clear(p, radius)),
    );
    if (allotments) {
      elements.set(allotments.hedges, 'tree');
      packer.add('greenery', cut(allotments.group), elements, 'furniture');
    }
    yield part('greenery', packer);
  }

  if (wanted.has('airport')) {
    const packer = new Packer();
    for (const { kind, geometry: shape } of geometry.airside ?? []) {
      const material = new MeshLambertMaterial({
        color: 0xffffff,
        side: DoubleSide,
        vertexColors: true,
      });
      setGroundTier(material, groundTier[kind]);
      packer.add('airport', cut(mesh(shape, material)), undefined, 'airside');
    }
    const airside = city.airside;
    if (airside) {
      count('runways', airside.runways.length);
      const runway = airside.runways[0];
      const middle = runway?.line[Math.floor(runway.line.length / 2)];
      const airfieldM = middle ? terrain.groundAt(middle.x, middle.y) : 0;
      if (source.airport) {
        const airport = source.airport;
        const apron = attempt(
          'airport: apron and stands',
          () => new Apron3D(airport, airside, rendered.context, airfieldM, groundAt),
        );
        if (apron) packer.add('airport', cut(apron.group));
      }
      const lights = attempt(
        'airport: lights',
        () => new AirfieldLights3D(airside, source.airport?.approachAids, groundAt),
      );
      if (lights) packer.add('airport', cut(lights.group));
    }
    yield part('airport', packer);
  }

  if (wanted.has('decor')) {
    const packer = new Packer();
    const furniture =
      placed && hasRoads
        ? yield* attemptAll('decor: lamps and signs, placement', () =>
            placeStreetParts(city, mapped, placed.trees),
          )
        : undefined;
    if (furniture) {
      const street = attempt('decor: lamps and signs, meshes', () => {
        // The kerbs went with the streets.
        const made = buildStreet({ ...furniture, curbs: [] }, city, heights);
        made.curbs.removeFromParent();
        made.signs.add(buildBeacons(city, rendered, heights));
        return made;
      });
      if (street) {
        packer.add('decor', cut(street.group), undefined, 'furniture');
        count('lamps', furniture.lamps.length);
      }
      const signals = signalMeshes(geometry.supports, geometry.heads);
      if (signals) packer.add('decor', cut(signals), undefined, 'furniture');
      if (signals) count('signalHeads', geometry.heads.length);
    }
    yield;
    const structures = attempt('decor: masts, tanks and towers', () =>
      buildStructures(features, terrain),
    );
    if (structures) packer.add('decor', cut(structures.group), undefined, 'furniture');
    const landforms = attempt('decor: cliffs and boulders', () =>
      buildLandforms(features, terrain, palette),
    );
    if (landforms) packer.add('decor', cut(landforms.group), undefined, 'furniture');
    const power = attempt('decor: power lines', () => buildPower(features, groundAt));
    if (power) packer.add('decor', cut(power.group), undefined, 'furniture');
    yield part('decor', packer);
  }

  count('features', features.length);
  count('roads', Object.keys(source.roads ?? {}).length);
  count('buildings', drawnBuildings.length);
  count('walkLinks', Object.keys(source.walk?.links ?? {}).length);
  count('railTracks', Object.keys(source.rail?.tracks ?? {}).length);
  return true;
}

const lambertOneSided = (color: number) => new MeshLambertMaterial({ color });

type Geometry =
  ReturnType<typeof buildGeometryParts> extends Generator<unknown, infer T> ? T : never;

/** The posts, arms and heads of the traffic lights. */
function signalMeshes(supports: Geometry['supports'], heads: Geometry['heads']) {
  if (!heads.length) return undefined;
  const transform = new Object3D();
  const poles = new InstancedMesh(
    new BoxGeometry(0.15, 6, 0.15),
    new MeshLambertMaterial({ color: 0x637773 }),
    supports.length,
  );
  const arms = new InstancedMesh(
    new BoxGeometry(1, 1, 1),
    new MeshLambertMaterial({ color: 0x637773 }),
    supports.length,
  );
  const boxes = new InstancedMesh(
    new BoxGeometry(0.55, 0.95, 0.4),
    new MeshLambertMaterial({ color: 0x344843 }),
    heads.length,
  );
  supports.forEach((support, i) => {
    transform.position.set(support.x, support.height + support.clearanceM / 2, support.y);
    transform.updateMatrix();
    poles.setMatrixAt(i, transform.matrix);
    const from = new Vector3(support.x, support.height + support.clearanceM, support.y);
    const to = new Vector3(support.end.x, support.end.height + support.clearanceM, support.end.y);
    const direction = to.clone().sub(from);
    transform.position.copy(from).add(to).multiplyScalar(0.5);
    transform.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
    transform.scale.set(0.12, direction.length(), 0.12);
    transform.updateMatrix();
    arms.setMatrixAt(i, transform.matrix);
    transform.rotation.set(0, 0, 0);
    transform.scale.setScalar(1);
  });
  heads.forEach((head, i) => {
    transform.position.set(head.x, head.height + signalMountM, head.y);
    transform.rotation.set(0, signalRotationY(head.heading), 0);
    transform.updateMatrix();
    boxes.setMatrixAt(i, transform.matrix);
  });
  poles.castShadow = arms.castShadow = boxes.castShadow = true;
  return new Group().add(poles, arms, boxes);
}
