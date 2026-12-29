import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as geometry3d from '../../src/tiled/geometry3d';
import { createTileDecoder, inlineWorker } from '../../src/tiled/tile-decoder';
import {
  createTileHandler,
  type DecodedTile3d,
  type FromWorker,
} from '../../src/tiled/tile-protocol';
import { goldenIdsCases } from './golden';

// TASK-712: the near 3D tile's ref table through the decode worker (tile-protocol.ts): decoded
// with the meshes, its runs handed over with them, read again on the other side.

const gzip = (b: Uint8Array) => new Uint8Array(gzipSync(b, { level: 9 }));
const tile = () => gzip(goldenIdsCases({ geometry3d }).near3dIds!);

describe('T712: the ref table through the decode worker', () => {
  it('decodes the table with the meshes and hands its runs over', async () => {
    const answers: { message: FromWorker; transfer: Transferable[] }[] = [];
    const handle = createTileHandler((message, transfer) => answers.push({ message, transfer }));
    await handle({ type: 'decode', id: 1, kind: 'near3d', bytes: tile() });
    const { message, transfer } = answers[0]!;
    if (message.type !== 'done') throw new Error(message.type);
    const value = message.value as DecodedTile3d;
    expect(value.ids!.refs).toEqual(value.meta.ids!.refs);
    for (const runs of Object.values(value.ids!.ranges)) expect(transfer).toContain(runs.buffer);
    // As the main thread receives it: a structured clone, the buffers moved.
    const got = structuredClone(message, { transfer }) as typeof message;
    const back = got.value as DecodedTile3d;
    const direct = geometry3d.decodeTile3d(
      new Uint8Array(goldenIdsCases({ geometry3d }).near3dIds!),
    );
    expect([...back.ids!.ranges.buildings!]).toEqual([...direct.ids!.ranges.buildings!]);
    expect(geometry3d.refAt(back.ids, 'detailedBuildings', 0)).toBe('osm:way/1111');
  });

  it('gives the same table on the main thread (the fallback)', async () => {
    const decoder = createTileDecoder({ workers: 1, makeWorker: () => inlineWorker() });
    const { value, inline } = await decoder.decode('near3d', tile());
    expect(inline).toBe(true);
    expect(Object.keys(value.ids!.ranges).sort()).toEqual(['buildings', 'detailedBuildings']);
    decoder.dispose();
  });
});
