import { plumeEmitters } from '../../../render3d/plumes';
import { structureInstances } from '../../../render3d/structures';
import { openedTerrain } from '../ground/build';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { PLUMES, type PlumesExtra } from './tile';

/**
 * Tiled region, step 3: the vapour plumes' emitters (render3d/plumes.ts `plumeEmitters`: the
 * chimneys and cooling towers giving off vapour) on the ground grid, so that a plume shows from
 * as far as the ground does. The place's emitters are found once, as scene.ts `addPlaceObjects`
 * finds them (from its structures, `structureInstances`, and its features, on its terrain), and
 * each goes to the tile holding its outlet, with its place in the whole list (`seed`, its stretch
 * of the plumes' noise). The view marches the nearest few of all the tiles loaded (view.ts).
 */

const placed = new WeakMap<LayerBuildContext, Map<string, PlumesExtra['emitters']>>();

function emittersOf(ctx: LayerBuildContext) {
  let byTile = placed.get(ctx);
  if (byTile) return byTile;
  byTile = new Map();
  const features = ctx.source.context?.features ?? [];
  const terrain = openedTerrain(ctx);
  const instances = structureInstances(features, terrain);
  // scene.ts: no structures, no plumes (`this.structures ? plumeEmitters(...) : []`).
  const emitters = instances.length
    ? plumeEmitters(instances, features, (x, y) => terrain.groundAt(x, y))
    : [];
  emitters.forEach((emitter, i) => {
    const key = `${Math.floor((emitter.x - ctx.origin.x) / ctx.farM)}-${Math.floor((emitter.z - ctx.origin.y) / ctx.farM)}`;
    let list = byTile!.get(key);
    if (!list) byTile!.set(key, (list = []));
    list.push({ ...emitter, seed: (i * 0.618034) % 1, index: i });
  });
  placed.set(ctx, byTile);
  return byTile;
}

export const plumesBuilder: LayerBuilder = {
  name: PLUMES,
  grid: 'ground',
  prepare(ctx) {
    emittersOf(ctx);
  },
  tile(ctx, c, r): LayerTileContent | null {
    const emitters = emittersOf(ctx).get(`${c}-${r}`);
    return emitters ? { extra: { emitters } satisfies PlumesExtra } : null;
  },
};

/** Tiled region, step 3: the plumes layer's builder. */
export const builders: LayerBuilder[] = [plumesBuilder];
