import { createHash } from 'node:crypto';
import { encode } from 'fast-png';
import { describe, expect, test } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import {
  encodeTerrain,
  fetchTerrain,
  frameLonLat,
  terrainFrame,
  type TerrainCache,
} from '../../src/importers/terrain';
import { dgmBlockM, dgmHessenSource, fetchDgmHessen } from '../../src/importers/terrain-dgm-hessen';
import { BlockMosaic, parseGsbg } from '../../src/importers/terrain-raster';
import {
  fetchTerrainFrom,
  isTerrainSourceName,
  terrainSources,
} from '../../src/importers/terrain-sources';
import { lonLatToUtm, utmToLonLat } from '../../src/importers/terrain-utm';
import type { City } from '../../src/schema/city';

// A synthetic Terrarium surface over several z15 tiles near the Feldberg: smooth relief plus a
// fractional component so bilinear weights, the base height and rounding all show in the bytes.
function syntheticTile(tx: number, ty: number): Uint8Array {
  const pixels = new Uint8Array(256 * 256 * 3);
  for (let py = 0; py < 256; py++)
    for (let px = 0; px < 256; px++) {
      const gx = tx * 256 + px,
        gy = ty * 256 + py;
      const height =
        600 + 120 * Math.sin(gx / 53) * Math.cos(gy / 71) + ((gx * 7 + gy * 3) % 13) / 7;
      const encoded = Math.round((height + 32768) * 256),
        i = (py * 256 + px) * 3;
      pixels[i] = encoded >> 16;
      pixels[i + 1] = (encoded >> 8) & 255;
      pixels[i + 2] = encoded & 255;
    }
  return encode({ width: 256, height: 256, channels: 3, data: pixels });
}

function geoAround(lon: number, lat: number, halfDeg: number): NonNullable<City['geo']> {
  return {
    ...createGeoReference({ lon, lat }),
    bbox: [lon - halfDeg, lat - halfDeg * 0.64, lon + halfDeg, lat + halfDeg * 0.64],
    source: {
      kind: 'file',
      snapshotDate: null,
      attribution: 'Test',
      importerVersion: 'test',
      inferredCount: 0,
    },
  };
}

const syntheticGeo = (): NonNullable<City['geo']> => ({
  ...geoAround(8.4577, 50.2325, 0.01375),
  bbox: [8.444, 50.2235, 8.4715, 50.2415],
});

const decode = (t: NonNullable<City['terrain']>) => {
  const bytes = Buffer.from(t.heights, 'base64');
  return (col: number, row: number) => t.baseM + bytes.readInt16LE((row * t.cols + col) * 2) / 10;
};

test('AWS terrain output is byte-identical to the output before the shared grid function is byte-identical to the output before the shared grid function', async () => {
  const urls: string[] = [];
  const terrain = await fetchTerrain(syntheticGeo(), {
    cache: async () => undefined,
    fetch: async (url) => {
      urls.push(String(url));
      const [, x, y] = /\/15\/(\d+)\/(\d+)\.png$/.exec(String(url))!;
      return new Response(new Uint8Array(syntheticTile(Number(x), Number(y))));
    },
  });
  const json = JSON.stringify(terrain);
  expect(urls.length).toBeGreaterThan(2);
  expect({ cols: terrain.cols, rows: terrain.rows, baseM: terrain.baseM }).toMatchInlineSnapshot(`
    {
      "baseM": 600,
      "cols": 218,
      "rows": 223,
    }
  `);
  expect(createHash('sha256').update(json).digest('hex')).toMatchInlineSnapshot(
    `"64230aa96d64544c8217ce7d6714463f106b830d8869fd2ecfece3bc4d179255"`,
  );
});

/** A Surfer 6 binary grid with nodes from (xlo, ylo) at the given spacing, rows south first. */
function gsbg(
  nx: number,
  ny: number,
  xlo: number,
  ylo: number,
  step: number,
  height: (x: number, y: number) => number,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(56 + 4 * nx * ny),
    view = new DataView(bytes.buffer);
  bytes.set([68, 83, 66, 66]);
  view.setInt16(4, nx, true);
  view.setInt16(6, ny, true);
  const xhi = xlo + (nx - 1) * step,
    yhi = ylo + (ny - 1) * step;
  [xlo, xhi, ylo, yhi, 0, 0].forEach((v, i) => view.setFloat64(8 + 8 * i, v, true));
  for (let r = 0; r < ny; r++)
    for (let c = 0; c < nx; c++)
      view.setFloat32(56 + 4 * (r * nx + c), height(xlo + c * step, ylo + r * step), true);
  return bytes;
}

const blank = 1.70141e38;

describe('Golden Software binary grid', () => {
  test('reads the header, node spacing and south-first rows', () => {
    const raster = parseGsbg(gsbg(3, 2, 1000.5, 2000.5, 1, (x, y) => (x - 1000.5) * 10 + y));
    expect(raster).toMatchObject({ nx: 3, ny: 2, x0: 1000.5, y0: 2000.5, dx: 1, dy: 1 });
    expect(Array.from(raster.values)).toEqual([2000.5, 2010.5, 2020.5, 2001.5, 2011.5, 2021.5]);
  });

  test('rejects other formats and truncated grids', () => {
    expect(() => parseGsbg(new TextEncoder().encode('<?xml version="1.0"?>'.padEnd(80)))).toThrow(
      /Not a Golden Software binary grid/,
    );
    expect(() => parseGsbg(gsbg(3, 2, 0, 0, 1, () => 1).subarray(0, 70))).toThrow(/does not match/);
  });

  test('blocks average valid cells and skip the blank and -9999', () => {
    const mosaic = new BlockMosaic(0, 0, 4, 2, 2);
    const values = [1, 3, 5, blank, 3, 5, -9999, blank];
    mosaic.add({ nx: 4, ny: 2, x0: 0.5, y0: 0.5, dx: 1, dy: 1, values: Float32Array.from(values) });
    // Block centres at (1, 1) and (3, 1): means 3 and 5.
    expect(mosaic.sample(1, 1)).toBe(3);
    expect(mosaic.sample(3, 1)).toBe(5);
    expect(mosaic.sample(2, 1)).toBe(4);
    const empty = new BlockMosaic(0, 0, 4, 2, 2);
    empty.add({ nx: 2, ny: 1, x0: 0.5, y0: 0.5, dx: 1, dy: 0, values: Float32Array.from([7, 9]) });
    expect(empty.sample(1, 1)).toBe(8);
    // Only the western block has data: the eastern half takes it, nothing is invented.
    expect(empty.sample(2.5, 1)).toBe(8);
    expect(Number.isNaN(new BlockMosaic(0, 0, 4, 2, 2).sample(1, 1))).toBe(true);
  });
});

describe('ETRS89 / UTM', () => {
  // Reference values: PROJ 9.4.1 (pyproj 3.7), EPSG:4258 to EPSG:25832, printed to 0.1 mm.
  const references: [number, number, number, number][] = [
    [9, 0, 500000.0, 0.0],
    [9, 50, 500000.0, 5538630.7027],
    [8.4577, 50.2325, 461322.8014, 5564622.33],
    [8.6625, 50.107, 475866.1118, 5550582.0983],
    [7.7731704, 49.3948229, 410979.0328, 5472071.5102],
    [10.2340156, 51.6540496, 585365.804, 5723282.7904],
    [6, 47.5, 274068.608, 5265092.549],
    [12, 54.5, 694255.7214, 6043296.084],
    [3, 60, 165640.3321, 6666593.572],
  ];

  test('matches PROJ to the millimetre and inverts to under 0.1 mm', () => {
    for (const [lon, lat, e, n] of references) {
      const p = lonLatToUtm({ lon, lat }, 32);
      expect(Math.abs(p.e - e)).toBeLessThan(0.001);
      expect(Math.abs(p.n - n)).toBeLessThan(0.001);
      const back = utmToLonLat(p, 32);
      expect(Math.abs(back.lon - lon)).toBeLessThan(1e-9);
      expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
    }
    // PROJ's inverse of the service origin corner, EPSG:25832 to EPSG:4258.
    const corner = utmToLonLat({ e: 411000, n: 5471000 }, 32);
    expect(corner.lon).toBeCloseTo(7.7736992013, 9);
    expect(corner.lat).toBeCloseTo(49.3851899357, 9);
  });
});

describe('Hessian DGM1', () => {
  const plane = (e: number, n: number) => 300 + 0.05 * (e - 460000) - 0.03 * (n - 5563000);

  /** An offline WCS: every 1 km chunk is the plane, optionally blank over a region. */
  function service(blankWhere: (e: number, n: number) => boolean = () => false) {
    const urls: string[] = [];
    const serve: typeof fetch = async (url) => {
      urls.push(String(url));
      const [, e0, , n0] = /E\((\d+),(\d+)\)&SUBSET=N\((\d+),(\d+)\)/
        .exec(String(url))!
        .slice(0, 4);
      const bytes = gsbg(1000, 1000, Number(e0) + 0.5, Number(n0) + 0.5, 1, (e, n) =>
        blankWhere(e, n) ? blank : plane(e, n),
      );
      return new Response(bytes);
    };
    return { urls, serve };
  }

  const memoryCache = () => {
    const store = new Map<string, Uint8Array>();
    const cache: TerrainCache = async (key, bytes) => {
      if (bytes) store.set(key, bytes);
      return bytes ?? store.get(key);
    };
    return { store, cache };
  };

  test('resamples the 1 m chunks onto the same grid and encoding as AWS', async () => {
    const geo = geoAround(8.4577, 50.2325, 0.002);
    const { urls, serve } = service();
    const { store, cache } = memoryCache();
    const dgm = await fetchDgmHessen(geo, { fetch: serve, cache });
    expect(urls.every((u) => u.startsWith('https://inspire-hessen.de/raster/dgm1/ows?'))).toBe(
      true,
    );
    expect(urls[0]).toContain('COVERAGEID=he_dgm1');
    expect([...store.keys()].every((k) => /^dgm1-hessen\/1m\/46\d_556\d$/.test(k))).toBe(true);
    expect(store.size).toBe(urls.length);
    // A plane survives block averaging and bilinear sampling, up to the decimetre rounding.
    const at = decode(dgm);
    const frame = terrainFrame(geo, 10);
    for (const [col, row] of [
      [0, 0],
      [7, 3],
      [dgm.cols - 1, dgm.rows - 1],
    ] as const) {
      const p = lonLatToUtm(frameLonLat(frame, col, row), 32);
      expect(Math.abs(at(col, row) - plane(p.e, p.n))).toBeLessThanOrEqual(0.051);
    }
    // The same frame, keys, key order and encoding as the AWS source.
    const aws = await fetchTerrain(geo, {
      cache: async () => undefined,
      fetch: async () => new Response(new Uint8Array(syntheticTile(17154, 11185))),
    });
    expect(Object.keys(dgm)).toEqual(Object.keys(aws));
    expect({ ...dgm, heights: '', baseM: 0, source: '' }).toEqual({
      ...aws,
      heights: '',
      baseM: 0,
      source: '',
    });
    expect(Buffer.from(dgm.heights, 'base64')).toHaveLength(dgm.cols * dgm.rows * 2);
    expect(Buffer.from(dgm.heights, 'base64').toString('base64')).toBe(dgm.heights);
    expect(dgm.source).toBe(dgmHessenSource);
    // Cached chunks are not fetched again.
    const again = await fetchDgmHessen(geo, { fetch: serve, cache });
    expect(urls.length).toBe(store.size);
    expect(again).toEqual(dgm);
  });

  test('fills a small gap from neighbours and fails clearly outside the coverage', async () => {
    const geo = geoAround(8.4577, 50.2325, 0.002);
    const centre = lonLatToUtm(geo.origin, 32);
    // A 40 m hole: the blocks inside it and the grid cells between them have no data.
    const gap = service((e, n) => Math.hypot(e - centre.e, n - centre.n) < 40);
    await expect(fetchDgmHessen(geo, { fetch: gap.serve, maxMissing: 0 })).rejects.toThrow(
      /has no data for 0\.\d% of the terrain grid/,
    );
    const filled = await fetchDgmHessen(geo, { fetch: gap.serve });
    const at = decode(filled);
    const frame = terrainFrame(geo, 10);
    const col = Math.round(-frame.originM.x / 10),
      row = Math.round(-frame.originM.y / 10);
    expect(Math.abs(at(col, row) - plane(centre.e, centre.n))).toBeLessThan(3);
    const outside = service(() => true);
    await expect(fetchDgmHessen(geo, { fetch: outside.serve })).rejects.toThrow(
      /Hessian DGM1 .*has no data for 100\.0% of the terrain grid/,
    );
    const half = service((e) => e < centre.e);
    await expect(fetchDgmHessen(geo, { fetch: half.serve })).rejects.toThrow(/allowed 1\.0%/);
    await expect(
      fetchDgmHessen(geo, { fetch: half.serve, maxMissing: 0.6 }),
    ).resolves.toMatchObject({ source: dgmHessenSource });
  });

  test('rejects service errors and grids other than the requested 1 m chunk', async () => {
    const geo = geoAround(8.4577, 50.2325, 0.002);
    const error: typeof fetch = async () =>
      new Response(
        '<ows:ExceptionReport><ows:Exception><ows:ExceptionText>subsetting is not within bounds</ows:ExceptionText></ows:Exception></ows:ExceptionReport>',
        { status: 404 },
      );
    await expect(fetchDgmHessen(geo, { fetch: error })).rejects.toThrow(
      /DGM1 Hessen chunk dgm1-hessen\/1m\/\d+_\d+: subsetting is not within bounds/,
    );
    const scaled: typeof fetch = async () => new Response(gsbg(500, 500, 0, 0, 2, () => 1));
    await expect(fetchDgmHessen(geo, { fetch: scaled })).rejects.toThrow(/expected 1000 × 1000/);
  });

  test('averages over the grid spacing, rounded to a divisor of 1 km', () => {
    expect([1, 2, 5, 7, 10, 15, 30, 0.5].map(dgmBlockM)).toEqual([1, 2, 5, 5, 10, 10, 25, 1]);
  });
});

test('the shared grid function fills missing samples ring by ring, independent of scan order', () => {
  const frame = terrainFrame(geoAround(8.4577, 50.2325, 0.0005), 10);
  const calls: number[] = [];
  const terrain = encodeTerrain(
    frame,
    'Test',
    (p) => {
      calls.push(p.lon);
      return calls.length === 1 ? NaN : 100;
    },
    { maxMissing: 0.5 },
  );
  expect(calls).toHaveLength(frame.cols * frame.rows);
  expect(decode(terrain)(0, 0)).toBe(100);
  expect(() => encodeTerrain(frame, 'Test', () => NaN, { maxMissing: 1 })).toThrow(
    /Test has no data for 100\.0%/,
  );
});

test('sources are chosen by name', async () => {
  expect(Object.keys(terrainSources)).toEqual(['aws', 'dgm1-hessen', 'dgm1-local', 'glo30-local']);
  expect(isTerrainSourceName('dgm1-hessen')).toBe(true);
  expect(isTerrainSourceName('toString')).toBe(false);
  const geo = geoAround(8.4577, 50.2325, 0.002);
  const fetched: string[] = [];
  const serve: typeof fetch = async (url) => {
    fetched.push(String(url));
    throw new Error('Offline');
  };
  await expect(
    fetchTerrainFrom('aws', geo, { fetch: serve, cache: async () => undefined }),
  ).rejects.toThrow('Offline');
  await expect(fetchTerrainFrom('dgm1-hessen', geo, { fetch: serve })).rejects.toThrow('Offline');
  expect(fetched[0]).toContain('elevation-tiles-prod');
  expect(fetched.at(-1)).toContain('inspire-hessen.de');
  await expect(fetchTerrainFrom('nope' as 'aws', geo)).rejects.toThrow(
    /Unknown terrain source nope/,
  );
});
