import {
  classify,
  classifySettings,
  type Cloud,
  type Masks,
} from '../../src/importers/lidar/classify';

// TASK-580's tiling of classify() over a survey (from bench/lidar/run.ts, TASK-591: shared with
// bench/lidar/sidecars.ts, so the view's classes are the ones the fits read).

const TILE_M = 320,
  MARGIN_M = 108;

/** Classifies the cloud whole when it fits a tile and its margin, else in 320 m tiles with a
 * 108 m margin (Gheospatial's), each point labelled by the tile it lies in. */
export function classifyTiled(
  cloud: Cloud,
  masks: Masks,
  settings: typeof classifySettings = classifySettings,
) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < cloud.count; i++) {
    x0 = Math.min(x0, cloud.x[i]!);
    x1 = Math.max(x1, cloud.x[i]!);
    y0 = Math.min(y0, cloud.y[i]!);
    y1 = Math.max(y1, cloud.y[i]!);
  }
  if (Math.max(x1 - x0, y1 - y0) <= TILE_M + 2 * MARGIN_M)
    return [classify(cloud, masks, settings)];
  const classes = new Uint8Array(cloud.count),
    ourGround = new Uint8Array(cloud.count);
  const parts = [];
  for (let ty = y0; ty < y1; ty += TILE_M)
    for (let tx = x0; tx < x1; tx += TILE_M) {
      const pick: number[] = [];
      for (let i = 0; i < cloud.count; i++)
        if (
          cloud.x[i]! >= tx - MARGIN_M &&
          cloud.x[i]! < tx + TILE_M + MARGIN_M &&
          cloud.y[i]! >= ty - MARGIN_M &&
          cloud.y[i]! < ty + TILE_M + MARGIN_M
        )
          pick.push(i);
      const sub: Cloud = {
        count: pick.length,
        x: Float64Array.from(pick, (i) => cloud.x[i]!),
        y: Float64Array.from(pick, (i) => cloud.y[i]!),
        z: Float64Array.from(pick, (i) => cloud.z[i]!),
        numberOfReturns: Uint8Array.from(pick, (i) => cloud.numberOfReturns[i]!),
        ...(cloud.returnNumber && {
          returnNumber: Uint8Array.from(pick, (i) => cloud.returnNumber![i]!),
        }),
        survey: Uint8Array.from(pick, (i) => cloud.survey[i]!),
      };
      const part = classify(sub, masks, settings);
      pick.forEach((i, k) => {
        if (
          cloud.x[i]! < tx ||
          cloud.x[i]! >= tx + TILE_M ||
          cloud.y[i]! < ty ||
          cloud.y[i]! >= ty + TILE_M
        )
          return;
        classes[i] = part.classes[k]!;
        ourGround[i] = part.ourGround[k]!;
      });
      parts.push(part);
    }
  return parts.map((p, k) => (k ? p : { ...p, classes, ourGround }));
}
