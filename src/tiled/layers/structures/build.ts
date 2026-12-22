import type { InstancedMesh, LineSegments } from 'three';
import {
  buildStructures,
  structureInstances,
  type StructureInstance,
} from '../../../render3d/structures';
import type { ShapeName } from '../../../render3d/structure-shapes';
import { featuresNear, groundSquare, owns } from '../area';
import { packMatrix } from '../levels';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { STRUCTURES, type StructuresExtra } from './tile';

/**
 * Tiled region, step 3: the structures (render3d/structures.ts `buildStructures`: chimneys, masts,
 * towers, water towers, silos, tanks, cooling towers, cranes) as the `structures` layer on the
 * ground grid (2 km tiles, z14 on the global grid: a 100 m chimney is seen from far). The place's
 * instances are made once (`structureInstances`, which stands masts on the roofs of the place's
 * buildings; on the global grid once a shard, from the features near it), and each
 * tile builds those whose foot it holds as the app builds them all: one instance set a shape
 * (`<shape>`: packed matrices), the guys' and lattices' braces as line vertices from the tile's
 * corner (`guys`: `p`; `braces`: `p` and linear colour `c`).
 */

const places = new WeakMap<LayerBuildContext, StructureInstance[]>();

const instancesOf = (ctx: LayerBuildContext, features = ctx.source.context?.features ?? []) =>
  structureInstances(features, ctx.heights.terrain);

/** Ground tile (c, r)'s structures as the app builds them, and the app's meshes (for tests). */
export function structuresTile(ctx: LayerBuildContext, c: number, r: number) {
  let list = places.get(ctx);
  if (!list) places.set(ctx, (list = instancesOf(ctx)));
  const square = groundSquare(ctx, c, r);
  const x0 = square.minX,
    y0 = square.minY;
  const own = list.filter((i) => owns(square, i.pos.x, i.pos.y));
  const built = buildStructures([], ctx.heights.terrain, own);
  if (!built) return null;
  const origin = { x: x0, z: y0 };
  const instances: NonNullable<LayerTileContent['instances']> = {};
  const shapes: Partial<Record<ShapeName, number>> = {};
  for (const child of built.group.children) {
    if (child.name.startsWith('structures ') && (child as InstancedMesh).isInstancedMesh) {
      const mesh = child as InstancedMesh;
      const shape = child.name.slice('structures '.length) as ShapeName;
      const m = mesh.instanceMatrix.array;
      const matrix = new Float32Array(mesh.count * 12);
      for (let i = 0; i < mesh.count; i++)
        packMatrix(m.subarray(i * 16, i * 16 + 16), origin, matrix, i * 12);
      instances[shape] = { matrix: { array: matrix, itemSize: 12 } };
      shapes[shape] = mesh.count;
      continue;
    }
    const lines = child as LineSegments;
    const p = Float32Array.from(lines.geometry.getAttribute('position').array);
    for (let i = 0; i < p.length; i += 3) {
      p[i]! -= x0;
      p[i + 2]! -= y0;
    }
    const set = child.name === 'structures guys' ? 'guys' : 'braces';
    instances[set] = { p: { array: p, itemSize: 3 } };
    const colour = lines.geometry.getAttribute('color');
    if (colour) instances[set].c = { array: Float32Array.from(colour.array), itemSize: 3 };
  }
  const extra: StructuresExtra = { shapes, counts: built.counts };
  return { content: { instances, extra } satisfies LayerTileContent, built };
}

export const structures: LayerBuilder = {
  name: STRUCTURES,
  grid: 'ground',
  prepare(ctx) {
    if (!ctx.byArea) places.set(ctx, instancesOf(ctx));
  },
  // On the global grid, a shard's structures and the buildings within 200 m of it alone (a mast
  // stands on the roof of the building that holds it; a structure's own outline is no roof).
  prepareArea(ctx, area) {
    places.set(ctx, instancesOf(ctx, featuresNear(ctx.source.context?.features ?? [], area, 200)));
  },
  tile(ctx, c, r) {
    const tile = structuresTile(ctx, c, r);
    if (!tile) return null;
    tile.built.dispose();
    return tile.content;
  },
};

/** Tiled region, step 3: the structures layer's builder (bench/tiles-build-layers.ts runs it). */
export const builders: LayerBuilder[] = [structures];
