import Flatbush from 'flatbush';
import type { BufferGeometry, Material, Mesh } from 'three';
import type { Vec2 } from '../../../geo/vec2';
import { waterLevelAt, waterLevels } from '../../../render3d/water';
import { barriersOf, closedWeir } from '../../../render3d/water-barriers';
import { buildWaterworks } from '../../../render3d/waterworks';
import type { ContextFeature } from '../../../schema';
import { openedTerrain } from '../ground/build';
import { prepareAreaWater, terrainWaterLevels } from '../water/build';
import { NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { WATERWORKS, WORKS_MESHES, type WorksMesh } from './tile';

/**
 * Tiled region, step 3: weirs, dams and lock gates (render3d/waterworks.ts `buildWaterworks`, the
 * step in the water at a weir) on the near grid. Each barrier (its pieces joined over the whole
 * place, `barriersOf`), closed weir outline and (on flat ground) dam area belongs to the tile
 * holding the middle of its box and is built there whole, even where it runs on past the tile's
 * edge, on the whole place's water levels: on terrain the water layers' (water.ts
 * `terrainWater`: each side of a barrier its own level, `levelAt`; on the global grid the
 * shard's, water/build.ts `prepareAreaWater`), on flat ground each body's one level
 * (`waterLevels`); with the waterways across it, which say which way it falls where
 * both sides are one level. So the water data a barrier reads, its levels up and downstream and
 * its waterway, crosses the tiles' edges with it.
 *
 * On flat ground `waterLevels` gives the bodies' outlines before the drawn water's rounding, so a
 * barrier lengthened into its banks may end up to 2.5 m off the app's where the rounding moved a
 * bank (water.ts `smoothRing`).
 */

type Line = Extract<ContextFeature, { kind: 'line' }>;
type Box = { minX: number; minY: number; maxX: number; maxY: number };

/** How far round a barrier the waterways that may cross it are looked for: past its ends as far
 * as it is lengthened into the banks (waterworks.ts `EXTEND_MAX_M` and `INTO_BANK_M`). */
const WATERWAY_REACH_M = 10;

function boxOf(points: readonly Vec2[]): Box {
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
  return { minX, minY, maxX, maxY };
}

interface Works {
  /** The features each near tile builds (by key), in the place's order, and their box. */
  byTile: Map<string, { features: ContextFeature[]; box: Box }>;
  waterways: Line[];
  waterwayIndex: Flatbush | null;
  levelAt: (p: Vec2) => number | undefined;
}
const places = new WeakMap<LayerBuildContext, Works | null>();

function worksOf(ctx: LayerBuildContext): Works | null {
  let works = places.get(ctx);
  if (works !== undefined) return works;
  const features = ctx.source.context?.features ?? [];
  const onTerrain = !!ctx.source.terrain;
  const order = new Map(features.map((f, i) => [f, i]));
  // What buildWaterworks draws, each with the points that place it.
  const items: { features: ContextFeature[]; points: Vec2[] }[] = [
    ...barriersOf(features).map((b) => ({ features: b.features, points: b.pieces.flat() })),
    ...features.filter(closedWeir).map((f) => ({ features: [f], points: f.line })),
    ...(onTerrain
      ? []
      : features.flatMap((f) =>
          f.kind === 'area' && f.class === 'landuse' && f.sub === 'dam'
            ? [{ features: [f as ContextFeature], points: f.rings[0]! }]
            : [],
        )),
  ];
  works = null;
  if (items.length) {
    const byTile = new Map<string, { features: ContextFeature[]; box: Box }>();
    for (const item of items) {
      const box = boxOf(item.points);
      const key = `${Math.floor(((box.minX + box.maxX) / 2 - ctx.origin.x) / ctx.tileM)}_${Math.floor(((box.minY + box.maxY) / 2 - ctx.origin.y) / ctx.tileM)}`;
      let own = byTile.get(key);
      if (!own) byTile.set(key, (own = { features: [], box }));
      own.features.push(...item.features);
      own.box = {
        minX: Math.min(own.box.minX, box.minX),
        minY: Math.min(own.box.minY, box.minY),
        maxX: Math.max(own.box.maxX, box.maxX),
        maxY: Math.max(own.box.maxY, box.maxY),
      };
    }
    for (const own of byTile.values()) own.features.sort((a, b) => order.get(a)! - order.get(b)!);
    const waterways = features.filter(
      (f): f is Line => f.kind === 'line' && f.class === 'waterway',
    );
    let waterwayIndex: Flatbush | null = null;
    if (waterways.length) {
      waterwayIndex = new Flatbush(waterways.length);
      for (const w of waterways) {
        const b = boxOf(w.line);
        waterwayIndex.add(b.minX, b.minY, b.maxX, b.maxY);
      }
      waterwayIndex.finish();
    }
    // The drawn water's levels (water.ts `buildWater`'s `levels`, which it gives the waterworks):
    // on terrain the water layers' (on the global grid, the area's prepared last).
    const levels = onTerrain ? null : waterLevels(features);
    works = {
      byTile,
      waterways,
      waterwayIndex,
      levelAt: (p) => waterLevelAt(levels ?? terrainWaterLevels(ctx), p.x, p.y),
    };
  }
  places.set(ctx, works);
  return works;
}

/** Tile (i, j)'s waterworks: its meshes by name, world positions, or null. */
export function waterworksTile(ctx: LayerBuildContext, i: number, j: number) {
  const works = worksOf(ctx);
  const own = works?.byTile.get(`${i}_${j}`);
  if (!works || !own) return null;
  const r = WATERWAY_REACH_M;
  const waterways = (
    works.waterwayIndex?.search(
      own.box.minX - r,
      own.box.minY - r,
      own.box.maxX + r,
      own.box.maxY + r,
    ) ?? []
  )
    .sort((a, b) => a - b)
    .map((k) => works.waterways[k]!);
  const terrain = ctx.source.terrain ? openedTerrain(ctx) : undefined;
  const built = buildWaterworks(
    [...own.features, ...waterways],
    works.levelAt,
    ctx.palette,
    terrain,
  );
  if (!built) return null;
  const meshes: Partial<Record<WorksMesh, BufferGeometry>> = {};
  for (const [name, mesh] of Object.entries(WORKS_MESHES) as [WorksMesh, string][]) {
    const object = built.group.getObjectByName(mesh) as Mesh | undefined;
    if (object) meshes[name] = object.geometry;
  }
  for (const child of built.group.children) ((child as Mesh).material as Material).dispose();
  return Object.keys(meshes).length ? meshes : null;
}

export const waterworksBuilder: LayerBuilder = {
  name: WATERWORKS,
  grid: 'near',
  // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
  format: 2,
  stepM: NEAR_STEP_M,
  // On the global grid, the area's water (its levels) first.
  prepareArea: (ctx, area) => void (ctx.source.terrain && prepareAreaWater(ctx, area)),
  tile(ctx, i, j): LayerTileContent | null {
    const meshes = waterworksTile(ctx, i, j);
    return meshes && { meshes: meshes as Record<string, BufferGeometry> };
  },
};

/** Tiled region, step 3: the waterworks layer's builder. */
export const builders: LayerBuilder[] = [waterworksBuilder];
