import { readFileSync } from 'node:fs';
import { classSettings, refineClasses, type ClassMasks } from '../../src/importers/lidar/classes';
import { gridAt, type Classified, type Cloud } from '../../src/importers/lidar/classify';
import { findCrowns, treeSettings } from '../../src/importers/lidar/trees';
import type { Vec2 } from '../../src/geo/vec2';
import { channels } from './canopy';
import type { Area } from './load';

// TASK-590's second step over classify()'s result, as bench/lidar/classes.ts scores it and
// bench/lidar/sidecars.ts writes it for the LiDAR view (TASK-592): one function, so the two cannot
// drift. The caller closes the canopy's browser (closeCanopy) when it is done.

export type AreaCloud = Cloud & { e: Float64Array; n: Float64Array; intensity: Uint16Array };

/** NAIP's NDVI at each point, with TASK-582's projection and threshold for the area (from
 * lidar-data/out-587/canopy-<area>.json), NaN past the photograph (the box plus 30 m). */
export async function ndviOf(area: Area, cloud: AreaCloud, h: Float32Array) {
  const fit = JSON.parse(readFileSync(ndviFiles(area.name)[1], 'utf8')) as {
    projection: { shift: { e: number; n: number }; leanPerMetre: { e: number; n: number } };
    vegetationThreshold: { ndvi: number };
  };
  const box = [area.box[0] - 30, area.box[1] - 30, area.box[2] + 30, area.box[3] + 30] as const;
  const cir = await channels(ndviFiles(area.name)[0]);
  const W = cir.width,
    H = cir.height;
  const { shift, leanPerMetre } = fit.projection;
  const ndvi = new Float32Array(cloud.count).fill(NaN);
  for (let j = 0; j < cloud.count; j++) {
    const hh = Math.max(0, h[j]!);
    const c = Math.floor((cloud.e[j]! + shift.e + leanPerMetre.e * hh - box[0]) / 0.6),
      r = Math.floor((box[3] - (cloud.n[j]! + shift.n + leanPerMetre.n * hh)) / 0.6);
    if (c < 0 || r < 0 || c >= W || r >= H) continue;
    const nir = cir.pairs[2 * (r * W + c)]!,
      red = cir.pairs[2 * (r * W + c) + 1]!;
    ndvi[j] = nir + red ? (nir - red) / (nir + red) : 0;
  }
  return { ndvi, threshold: fit.vegetationThreshold.ndvi };
}

/** The NAIP image and the canopy fit an area's NDVI is read from. */
export const ndviFiles = (area: string) =>
  [`lidar-data/naip/${area}-nir-red-green.png`, `lidar-data/out-587/canopy-${area}.json`] as const;

/** The source files the step's result depends on, besides its inputs. */
export const ourClassesSources = [
  'src/importers/lidar/classify.ts',
  'src/importers/lidar/classes.ts',
  'src/importers/lidar/trees.ts',
  'bench/lidar/our-classes.ts',
  'bench/lidar/canopy.ts',
  'bench/lidar/load.ts',
];

/** TASK-582's crowns, the height above classify()'s terrain, the NDVI, then refineClasses();
 * `footprint` is the crown finder's footprint test (load.ts's footprintTest). */
export async function ourClasses(
  area: Area,
  cloud: AreaCloud,
  classified: Classified,
  masks: ClassMasks,
  footprint: (p: Vec2) => number,
  settings: typeof classSettings = classSettings,
) {
  const t1 = performance.now();
  const crowns = findCrowns(
    cloud,
    classified.classes,
    classified.terrain,
    () => true,
    treeSettings,
    footprint,
  );
  const t2 = performance.now();
  const height = new Float32Array(cloud.count);
  for (let j = 0; j < cloud.count; j++)
    height[j] = cloud.z[j]! - gridAt(classified.terrain, cloud.x[j]!, cloud.y[j]!);
  const { ndvi, threshold } = await ndviOf(area, cloud, height);
  const t3 = performance.now();
  const refined = refineClasses(
    { cloud, classified, masks, crowns, ndvi, ndviVegetation: threshold },
    settings,
  );
  const t4 = performance.now();
  return {
    crowns,
    ndvi,
    threshold,
    refined,
    ms: { crowns: t2 - t1, ndvi: t3 - t2, refine: t4 - t3 },
  };
}
