// Prototype (not for main): a tile's near detail in quarters (zoom-15 tiles): which there are, what is
// imported for one, and what of it the quarter draws. Buildings, roads and junctions are drawn whole,
// by the quarter their middle lies in; trees, lamps and the like by the one they stand in; the rest
// (ground, water, paths, rails) is cut along the edge. detail.ts builds a block, whole tile or quarter,
// with these.
import Flatbush from 'flatbush';
import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Mesh,
  Object3D,
  Vector3,
  type TypedArray,
} from 'three';
import {
  cumulativeLengths,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { drivableClass } from '../../src/importers/osm/filter';
import type { CompiledCity } from '../../src/network';
import { drawnRings } from '../../src/render/layers/nodes';
import type { ContextAreaFeature } from '../../src/schema/city';
import type { TileFacts } from './osm';
import { EXTENT, bboxOf, type RawFeature, type TileFrame, type TileId } from './overture';

/** The quarter of a tile a point of the tile's frame lies in: 0 north-west, 1 north-east, 2 south-
 * west, 3 south-east. Each point lies in one, those past the tile's edge too. */
export const quarterAt = (p: Vec2) => Number(p.x >= 0) + 2 * Number(p.y >= 0);

/** A point of the tile's frame to the centimetre. Two quarters import the same street round origins
 * of their own, and its middle comes out up to a tenth of a millimetre apart: rounded, one that lies
 * on the line between them is the same number for both. */
export const settled = ({ x, y }: Vec2): Vec2 => ({
  x: Math.round(x * 100) / 100,
  y: Math.round(y * 100) / 100,
});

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

export const boxOf = (points: readonly Vec2[]) => {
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
export type Box = [number, number, number, number];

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
export function readBox(frame: TileFrame, facts: TileFacts, own: Box): Box {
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
export function factsIn(facts: TileFacts, [x0, y0, x1, y1]: Box): TileFacts {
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
 * block. `toTile` takes a point of the city's frame to the tile's, and `inBlock` says whether a point
 * of the tile's frame lies in the block, so that every block decides from the same numbers
 * (`settled`). The rule: where its middle lies, a road's halfway along its line, a junction's where its
 * nodes are on average (with the roads inside it).
 *
 * The one place that decides it. To join streets across the edges of tiles, replace this function:
 * whatever it says, the surface, the paint, the crossings, the kerbs and the deck of the item follow
 * (`streetShare`). Two blocks agree only where they import the same city round the item. */
export function ownsStreet(
  city: CompiledCity,
  item: { road: number } | { node: number },
  toTile: (p: Vec2) => Vec2,
  inBlock: (p: Vec2) => boolean,
): boolean {
  const lies = (p: Vec2) => inBlock(settled(toTile(p)));
  const road = 'road' in item ? city.roads[item.road]! : undefined;
  const node = 'node' in item ? city.nodes[item.node]! : undefined;
  const group = (road ?? node)!.group;
  if (group !== undefined) {
    const at = city.groups![group]!.nodes.map((n) => city.nodes[n]!.pos);
    return lies({
      x: at.reduce((sum, p) => sum + p.x, 0) / at.length,
      y: at.reduce((sum, p) => sum + p.y, 0) / at.length,
    });
  }
  if (node) return lies(node.pos);
  const lengths = cumulativeLengths(road!.reference);
  return lies(pointAtDistance(road!.reference, lengths, lengths.at(-1)! / 2));
}

/** A kerb or a line at the edge of a street belongs to the street this near to it, metres. */
const BESIDE_M = 6;

/** Whether what lies at a point of a street's surface is the block's to draw: as the road or the
 * junction it is part of (`ownsStreet`). */
export function streetShare(
  city: CompiledCity,
  toTile: (p: Vec2) => Vec2,
  inBlock: (p: Vec2) => boolean,
) {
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
      add(ring, ownsStreet(city, { node: node.idx }, toTile, inBlock));
  for (const road of city.roads)
    add(road.surface, ownsStreet(city, { road: road.idx }, toTile, inBlock));
  const lies = (p: Vec2) => inBlock(settled(toTile(p)));
  if (!items.length) return lies;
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
    return best ? best.own : lies(p);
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
export function trianglesAt(geometry: BufferGeometry, keep: (p: Vec2) => boolean) {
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

export type Limits = ReturnType<typeof boxOf>;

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

/** What of an object and all in it lies in a block: meshes are cut at its sides (`limits`), instances
 * and lines go by where they stand (`inBlock`, of a point of the object's frame). */
export function cutObject(root: Object3D, limits: Limits, inBlock: (p: Vec2) => boolean) {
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
      return inBlock({ x, y: z });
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
        if (inBlock({ x, y })) index.push(i, i + 1);
      }
      mesh.geometry = remade(geometry, index);
    } else {
      geometry.computeBoundingBox();
      const { x, z } = geometry.boundingBox!.getCenter(at).applyMatrix4(world);
      // Not `visible`: what hangs from it goes by its own place.
      if (!inBlock({ x, y: z })) mesh.geometry = new BufferGeometry();
    }
  });
  return root;
}

const isPlain = (object: Object3D) =>
  object.matrixWorld.elements.every((value, i) => value === Number(i % 5 === 0));
