import { readLas } from '../importers/lidar/las';
import { checkCrowns, checkSidecar } from '../importers/lidar/sidecar';
import {
  placeLas,
  tileCloud,
  type LidarMessage,
  type LidarRequest,
  type PlacedPoints,
} from './lidar-points';

// TASK-585: the LiDAR view's files read, placed in the city's frame and tiled off the main thread;
// TASK-591: with each survey's class sidecar, checked against it, if they come; TASK-592: and its
// crown ids, numbered on from the surveys' before so that each crown keeps its own id.

const post = (message: LidarMessage, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = async ({ data }: MessageEvent<LidarRequest>) => {
  try {
    const start = performance.now();
    const parts: PlacedPoints[] = [];
    const files = [];
    let crownBase = 0;
    for (const [i, file] of data.files.entries()) {
      post({ kind: 'progress', text: `Reading ${file.name} (${i + 1} of ${data.files.length})` });
      const las = readLas(new Uint8Array(await file.arrayBuffer()));
      const sidecar = data.classes?.[i];
      const classes = sidecar && new Uint8Array(await sidecar.points.arrayBuffer());
      if (sidecar) checkSidecar(sidecar.sidecar, classes!, las.count, sidecar.points.name);
      const crowns =
        sidecar?.crowns &&
        checkCrowns(
          sidecar.sidecar,
          await sidecar.crowns.arrayBuffer(),
          las.count,
          sidecar.crowns.name,
        );
      const placed = placeLas(las, data.geo, data.frame, classes, crowns?.ids, crownBase);
      if (crowns) crownBase += crowns.max + 1;
      parts.push(placed);
      files.push({ name: file.name, points: las.count, kept: placed.count });
    }
    post({ kind: 'progress', text: 'Tiling' });
    const cloud = tileCloud(parts, data.geo.origin, files, performance.now() - start);
    if (cloud.cls) cloud.table = data.table;
    post({ kind: 'done', cloud }, [
      cloud.position.buffer,
      cloud.code.buffer,
      cloud.above.buffer,
      ...(cloud.cls ? [cloud.cls.buffer] : []),
      ...(cloud.crown ? [cloud.crown.buffer] : []),
    ]);
  } catch (error) {
    post({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
