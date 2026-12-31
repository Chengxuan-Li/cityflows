import { Matrix4, Quaternion, Vector3 } from 'three';
import { isCliff, isLandformPoint } from '../../../render/landforms';
import { boulders, buildLandforms } from '../../../render3d/landforms';
import type { ContextFeature } from '../../../schema';
import { packMatrix } from '../levels';
import { NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { LANDFORMS, type LandformsExtra } from './tile';

/**
 * Tiled region, step 3: the landforms (render3d/landforms.ts `buildLandforms`: cliff faces, their
 * scree, boulders) as the `landforms` layer on the ground grid. A cliff goes whole to the tile
 * holding its middle vertex, a rock or stone to the tile holding its point; each tile builds its
 * own as the app builds the place's (a cliff's rows and a rock's boulders depend on it and the
 * ground alone). Meshes `faces` and `scree` (the app's, in the build's palette); the boulders as
 * instances of the three shared rock shapes (`rock<v>`: packed matrices and each one's `tone`,
 * the share of the rock colour the view shades it with).
 */

const owner = (f: ContextFeature) =>
  f.kind === 'line' ? f.line[Math.floor(f.line.length / 2)]! : f.kind === 'point' ? f.pos : null;

/** The place's cliffs and landform points, found once. */
const landformsOf = new WeakMap<LayerBuildContext, ContextFeature[]>();

/** Ground tile (c, r)'s landforms, and the app's build of them (for tests). */
export function landformsTile(ctx: LayerBuildContext, c: number, r: number) {
  const x0 = ctx.origin.x + c * ctx.farM,
    y0 = ctx.origin.y + r * ctx.farM;
  let all = landformsOf.get(ctx);
  if (!all)
    landformsOf.set(
      ctx,
      (all = (ctx.source.context?.features ?? []).filter((f) => isCliff(f) || isLandformPoint(f))),
    );
  const own = all.filter((f) => {
    const p = owner(f);
    return !!p && p.x >= x0 && p.x < x0 + ctx.farM && p.y >= y0 && p.y < y0 + ctx.farM;
  });
  if (!own.length) return null;
  const terrain = ctx.heights.terrain;
  const built = buildLandforms(own, terrain, ctx.palette);
  if (!built) return null;
  const origin = { x: x0, z: y0 };
  const meshes: NonNullable<LayerTileContent['meshes']> = {};
  if (built.faces) meshes.faces = built.faces.geometry;
  if (built.scree) meshes.scree = built.scree.geometry;
  // The boulders as buildLandforms places them.
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);
  const placed = own
    .filter(isLandformPoint)
    .filter((f) => f.sub === 'rock' || f.sub === 'stone')
    .flatMap((p) => boulders(p, groundAt));
  const instances: NonNullable<LayerTileContent['instances']> = {};
  const m = new Matrix4(),
    q = new Quaternion(),
    up = new Vector3(0, 1, 0);
  for (let v = 0; v < 3; v++) {
    const list = placed.filter((b) => b.variant === v);
    if (!list.length) continue;
    const matrix = new Float32Array(list.length * 12),
      tone = new Float32Array(list.length);
    list.forEach((b, i) => {
      q.setFromAxisAngle(up, b.yaw);
      m.compose(
        new Vector3(b.x, b.base, b.y),
        q,
        new Vector3(b.widthM, b.heightM, b.widthM * b.depth),
      );
      packMatrix(m.elements, origin, matrix, i * 12);
      tone[i] = b.tone;
    });
    instances[`rock${v}`] = {
      matrix: { array: matrix, itemSize: 12 },
      tone: { array: tone, itemSize: 1 },
    };
  }
  const extra: LandformsExtra = built.counts;
  return { content: { meshes, instances, extra } satisfies LayerTileContent, built };
}

export const landforms: LayerBuilder = {
  name: LANDFORMS,
  grid: 'ground',
  // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
  format: 2,
  stepM: NEAR_STEP_M,
  tile(ctx, c, r) {
    return landformsTile(ctx, c, r)?.content ?? null;
  },
};

/** Tiled region, step 3: the landforms layer's builder (bench/tiles-build-layers.ts runs it). */
export const builders: LayerBuilder[] = [landforms];
