import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import {
  EVERY_LEVEL_GROUP,
  EXTENSIONS,
  openA2Source,
  SIDE_FILE_BYTES,
} from '../../src/tiled/extensions';
import { globalGrid, tileSquare } from '../../src/tiled/grid';
import { archiveGroup } from '../../src/tiled/pack-open';
import { RELEASE_KIND, RELEASE_VERSION, type ReleaseFile } from '../../src/tiled/release';

// TASK-709: Frankfurt's page on the shared release reader. What it ships beside the tiles (the
// traffic, the trains, the airport) is registered on the source (extensions.ts) and read where
// release version 2 put it (`join.traffic`, `join.trains`, `join.airport`), as the page read it
// before; the frame is the core's Frame, its lon/lat Frankfurt's projection; the airfield opens
// with the coarse levels.

const BASE = 'http://tiles.test/a2/';
const geo = createGeoReference({ lon: 8.68, lat: 50.11 });
const grid = globalGrid(geo);
const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const gzip = (b: Uint8Array) => new Uint8Array(gzipSync(b));

/** A host serving `files`, counting the paths asked for. */
function host(files: Map<string, Uint8Array>) {
  const asked = new Map<string, number>();
  vi.stubGlobal('fetch', async (input: URL | string) => {
    const path = String(input).slice(BASE.length);
    asked.set(path, (asked.get(path) ?? 0) + 1);
    const bytes = files.get(path);
    return bytes ? new Response(bytes.slice()) : new Response('Not found', { status: 404 });
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

/** A release of no packs, its join naming the folders it is given. */
function release(join: Partial<Record<'traffic' | 'trains' | 'airport', string>>) {
  const corner = tileSquare(grid, 16, 0, 0);
  const rel: ReleaseFile = {
    kind: RELEASE_KIND,
    version: RELEASE_VERSION,
    format: 2,
    place: 'test',
    frame: geo,
    grid,
    builder: 'b',
    osm: { snapshot: null },
    terrain: false,
    levels: [16, 14, 12, 10, 8],
    layers: {},
    meshes: { kinds: { near: 'n', far: 'f' }, near: [], far: [] },
    view: { zoom: 16, first: [0, 0], cols: 1, rows: 1, origin: { x: corner.minX, z: corner.minY } },
    packs: [],
    join: {
      traffic: join.traffic ? { path: join.traffic, sha256: '', files: 2 } : null,
      ...(join.trains && { trains: { path: join.trains, sha256: '', files: 1 } }),
      ...(join.airport && { airport: { path: join.airport, sha256: '', files: 1 } }),
    },
  };
  return new Map([
    ['current.json', json({ release: 'releases/r.json' })],
    ['releases/r.json', json(rel)],
  ]);
}

describe('T709: Frankfurt on the shared release reader', () => {
  it('reads the traffic, trains and airport from their join folders, the side files once', async () => {
    const files = release({ traffic: 'traffic/t/', trains: 'trains/r/', airport: 'airport/a/' });
    files.set('traffic/t/core.bin.gz', gzip(json({ core: 1 })));
    files.set(
      'traffic/t/manifest.json',
      json({ place: 'test', credits: [{ text: 'c', url: 'u' }] }),
    );
    files.set('traffic/t/day/30.bin.gz', gzip(json({ day: 30 })));
    files.set('trains/r/index.bin.gz', gzip(json({ index: 1 })));
    files.set('airport/a/07.bin.gz', gzip(json({ hour: 7 })));
    const asked = host(files);
    const source = await openA2Source(BASE);
    expect(['traffic', 'trains', 'airport'].map((n) => source.joined(n))).toEqual([
      true,
      true,
      true,
    ]);
    // TASK-726: they wait for the 3D view's own tiles (or the 2D map): nothing asked till then.
    const core = source.bytes('core.bin.gz');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked.get('traffic/t/core.bin.gz')).toBeUndefined();
    source.openExtras();
    expect(await core).toEqual(files.get('traffic/t/core.bin.gz'));
    expect(await source.bytes('day/30.bin.gz')).toEqual(files.get('traffic/t/day/30.bin.gz'));
    expect(await source.json('manifest.json')).toMatchObject({ place: 'test' });
    // The release names no notices: the traffic manifest's.
    expect(await source.credits()).toEqual([{ text: 'c', url: 'u' }]);
    for (let k = 0; k < 2; k++) {
      expect(await source.bytes('trains/index.bin.gz')).toEqual(files.get('trains/r/index.bin.gz'));
      expect(await source.bytes('airport/07.bin.gz')).toEqual(files.get('airport/a/07.bin.gz'));
    }
    expect(asked.get('trains/r/index.bin.gz')).toBe(1);
    expect(asked.get('airport/a/07.bin.gz')).toBe(1);
    expect(source.stats().files).toMatchObject({ hits: 2, files: 2 });
    // The trains' and the airport's files share the 8 MB kept before.
    expect(EXTENSIONS.reduce((n, e) => n + (e.keepBytes ?? 0), 0)).toBe(SIDE_FILE_BYTES);
  });

  it('opens without traffic where the release has none; its frame is the place’s', async () => {
    host(release({ trains: 'trains/r/' }));
    const source = await openA2Source(BASE);
    expect(source.joined('traffic')).toBe(false);
    expect(source.joined('airport')).toBe(false);
    await expect(source.bytes('airport/07.bin.gz')).rejects.toMatchObject({ status: 404 });
    const frame = source.frame!;
    expect(frame.id).toMatchObject({ kind: 'local-mercator', origin: geo.origin });
    for (const p of [
      { lon: 8.57, lat: 50.04 },
      { lon: 9.1, lat: 50.3 },
    ])
      expect(frame.fromLonLat(p)).toEqual(lonLatToLocal(geo, p));
  });

  it('opens a place folder with every extension, the traffic at its root', async () => {
    const files = new Map([
      ['manifest.json', json({ place: 'folder', credits: [{ text: 'f', url: 'v' }] })],
      ['trains/index.bin.gz', gzip(json({ index: 2 }))],
    ]);
    host(files);
    const source = await openA2Source(BASE);
    expect(source.lazy).toBe(false);
    expect(source.joined('traffic')).toBe(true);
    expect(await source.credits()).toEqual([{ text: 'f', url: 'v' }]);
    expect(await source.bytes('trains/index.bin.gz')).toEqual(files.get('trains/index.bin.gz'));
  });

  it('opens the airfield with the coarse levels, at the page and in the packer', () => {
    expect(archiveGroup('airfield', 'ground', EVERY_LEVEL_GROUP)).toBe('coarse');
    expect(archiveGroup('coarse', undefined, EVERY_LEVEL_GROUP)).toBe('coarse');
  });
});
