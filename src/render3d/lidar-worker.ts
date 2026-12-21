import { readLas } from '../importers/lidar/las';
import {
  placeLas,
  tileCloud,
  type LidarMessage,
  type LidarRequest,
  type PlacedPoints,
} from './lidar-points';

// TASK-585: the LiDAR view's files read, placed in the city's frame and tiled off the main thread.

const post = (message: LidarMessage, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = async ({ data }: MessageEvent<LidarRequest>) => {
  try {
    const start = performance.now();
    const parts: PlacedPoints[] = [];
    const files = [];
    for (const [i, file] of data.files.entries()) {
      post({ kind: 'progress', text: `Reading ${file.name} (${i + 1} of ${data.files.length})` });
      const las = readLas(new Uint8Array(await file.arrayBuffer()));
      const placed = placeLas(las, data.geo, data.frame);
      parts.push(placed);
      files.push({ name: file.name, points: las.count, kept: placed.count });
    }
    post({ kind: 'progress', text: 'Tiling' });
    const cloud = tileCloud(parts, data.geo.origin, files, performance.now() - start);
    post({ kind: 'done', cloud }, [cloud.position.buffer, cloud.code.buffer, cloud.above.buffer]);
  } catch (error) {
    post({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
