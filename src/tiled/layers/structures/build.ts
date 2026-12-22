import type { InstancedMesh, LineSegments } from 'three';
import {
  buildStructures,
  structureInstances,
  type StructureInstance,
} from '../../../render3d/structures';
import type { ShapeName } from '../../../render3d/structure-shapes';
import { packMatrix } from '../levels';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { STRUCTURES, type StructuresExtra } from './tile';

/**
 * Tiled region, step 3: the structures (render3d/structures.ts `buildStructures`: chimneys, masts,
 * towers, water towers, silos, tanks, cooling towers, cranes) as the `structures` layer on the
 * ground grid (2 km tiles: a 100 m chimney is seen from far). The place's instances are made once
 * (`structureInstances`, which stands masts on the roofs of the whole place's buildings), and each
 * tile builds those whose foot it holds as the app builds them all: one instance set a shape
 * (`<shape>`: packed matrices), the guys' and lattices' braces as line vertices from the tile's
 * corner (`guys`: `p`; `braces`: `p` and linear colour `c`).
 */

const places = new WeakMap<LayerBuildContext, StructureInstance[]>();

function instancesOf(ctx: LayerBuildContext) {
  let list = places.get(ctx);
  if (!list)
    places.set(
      ctx,
      (list = structureInstances(ctx.source.context?.features ?? [], ctx.heights.terrain)),
    );
  return list;
}

/** Ground tile (c, r)'s structures as the app builds them, and the app's meshes (for tests). */
export function structuresTile(ctx: LayerBuildContext, c: number, r: number) {
  const x0 = ctx.origin.x + c * ctx.farM,
    y0 = ctx.origin.y + r * ctx.farM;
  const own = instancesOf(ctx).filter(
    (i) => i.pos.x >= x0 && i.pos.x < x0 + ctx.farM && i.pos.y >= y0 && i.pos.y < y0 + ctx.farM,
  );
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
    instancesOf(ctx);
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
