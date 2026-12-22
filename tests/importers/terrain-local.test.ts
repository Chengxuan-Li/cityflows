import { zlibSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import { frameLonLat, terrainFrame } from '../../src/importers/terrain';
import { dgmHessenSource, fetchDgmHessen } from '../../src/importers/terrain-dgm-hessen';
import {
  dgmLocalSources,
  dgmTile,
  fetchDgmLocal,
  fetchGlo30Local,
  glo30Source,
} from '../../src/importers/terrain-local';
import { placeCredits } from '../../src/importers/terrain-sources';
import { geoTiffHeader, lzwDecode, readGeoTiff } from '../../src/importers/terrain-tiff';
import { lonLatToUtm } from '../../src/importers/terrain-utm';
import type { City } from '../../src/schema/city';

/** TIFF LZW as libtiff writes it: 9 to 12 bit codes, MSB first, a clear code when full. */
function lzwEncode(data: Uint8Array): Uint8Array {
  const bits: number[] = [];
  let width = 9,
    next = 258;
  const put = (code: number) => {
    for (let k = width - 1; k >= 0; k--) bits.push((code >> k) & 1);
  };
  const table = new Map<string, number>();
  const codeOf = (s: string) => (s.length === 1 ? s.charCodeAt(0) : table.get(s)!);
  const added = () => {
    next++;
    if (next >= 1 << width && width < 12) width++;
  };
  put(256);
  let w = String.fromCharCode(data[0]!);
  for (let i = 1; i < data.length; i++) {
    const c = String.fromCharCode(data[i]!);
    if (table.has(w + c)) {
      w += c;
      continue;
    }
    put(codeOf(w));
    table.set(w + c, next);
    added();
    if (next === 4094) {
      put(256);
      table.clear();
      width = 9;
      next = 258;
    }
    w = c;
  }
  put(codeOf(w));
  added();
  put(257);
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => (out[i >> 3]! |= b << (7 - (i & 7))));
  return out;
}

interface TiffSpec {
  width: number;
  height: number;
  value: (col: number, row: number) => number;
  compression: 1 | 5 | 8;
  predictor: 1 | 2 | 3;
  /** Tiles of this size, else strips of `rowsPerStrip` rows. */
  tile?: number;
  rowsPerStrip?: number;
  scale: [number, number];
  tie: [number, number];
  pixelIsPoint?: boolean;
  noData?: string;
  /** No GeoKey directory (no embedded CRS), as some of Hesse's files. */
  noGeoKeys?: boolean;
}

/** A little-endian GeoTIFF of one float band, written as the readers' sources write theirs. */
function geoTiff(spec: TiffSpec): Uint8Array {
  const { width, height, tile } = spec;
  const blockW = tile ?? width,
    blockH = tile ?? spec.rowsPerStrip ?? height;
  const across = Math.ceil(width / blockW),
    down = Math.ceil(height / blockH);
  const blocks: Uint8Array[] = [];
  for (let by = 0; by < down; by++)
    for (let bx = 0; bx < across; bx++) {
      const rows = tile ? blockH : Math.min(blockH, height - by * blockH);
      const floats = new Float32Array(blockW * rows);
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < blockW; c++) {
          const col = bx * blockW + c,
            row = by * blockH + r;
          floats[r * blockW + c] = col < width && row < height ? spec.value(col, row) : 0;
        }
      let raw = new Uint8Array(floats.buffer);
      if (spec.predictor === 2) {
        const u = new Uint32Array(floats.buffer.slice(0));
        for (let r = 0; r < rows; r++)
          for (let c = blockW - 1; c > 0; c--)
            u[r * blockW + c] = (u[r * blockW + c]! - u[r * blockW + c - 1]!) >>> 0;
        raw = new Uint8Array(u.buffer);
      } else if (spec.predictor === 3) {
        const bytes = new Uint8Array(floats.length * 4),
          src = new Uint8Array(floats.buffer);
        for (let r = 0; r < rows; r++) {
          const row = bytes.subarray(r * blockW * 4, (r + 1) * blockW * 4);
          for (let c = 0; c < blockW; c++)
            for (let b = 0; b < 4; b++) row[b * blockW + c] = src[(r * blockW + c) * 4 + 3 - b]!;
          for (let i = row.length - 1; i > 0; i--) row[i] = (row[i]! - row[i - 1]!) & 255;
        }
        raw = bytes;
      }
      blocks.push(
        spec.compression === 5 ? lzwEncode(raw) : spec.compression === 8 ? zlibSync(raw) : raw,
      );
    }
  // Tags: [tag, type, values]; type 3 short, 4 long, 12 double, 2 ascii.
  const tags: [number, number, number[] | string][] = [
    [256, 3, [width]],
    [257, 3, [height]],
    [258, 3, [32]],
    [259, 3, [spec.compression]],
    [262, 3, [1]],
    [277, 3, [1]],
    [284, 3, [1]],
    [317, 3, [spec.predictor]],
    [339, 3, [3]],
    [33550, 12, [spec.scale[0], spec.scale[1], 0]],
    [33922, 12, [0, 0, 0, spec.tie[0], spec.tie[1], 0]],
    [34735, 3, [1, 1, 0, 1, 1025, 0, 1, spec.pixelIsPoint ? 2 : 1]],
  ];
  if (tile)
    tags.push(
      [322, 3, [tile]],
      [323, 3, [tile]],
      [324, 4, blocks.map(() => 0)],
      [325, 4, blocks.map((b) => b.length)],
    );
  else
    tags.push(
      [273, 4, blocks.map(() => 0)],
      [278, 3, [blockH]],
      [279, 4, blocks.map((b) => b.length)],
    );
  if (spec.noData) tags.push([42113, 2, spec.noData + '\0']);
  if (spec.noGeoKeys)
    tags.splice(
      tags.findIndex(([tag]) => tag === 34735),
      1,
    );
  tags.sort((a, b) => a[0] - b[0]);
  const size = (type: number, v: number[] | string) =>
    (type === 3 ? 2 : type === 4 ? 4 : type === 12 ? 8 : 1) * v.length;
  const ifdAt = 8,
    ifdSize = 2 + tags.length * 12 + 4;
  let at = ifdAt + ifdSize;
  const extraAt = tags.map(([, type, v]) => {
    const n = size(type, v);
    if (n <= 4) return -1;
    const here = at;
    at += n + (n & 1);
    return here;
  });
  const blockAt = blocks.map((b) => {
    const here = at;
    at += b.length;
    return here;
  });
  const out = new Uint8Array(at),
    view = new DataView(out.buffer);
  out.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, ifdAt, true);
  view.setUint16(ifdAt, tags.length, true);
  tags.forEach(([tag, type, v], i) => {
    if (tag === 273 || tag === 324) v = blockAt;
    const entry = ifdAt + 2 + i * 12;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, v.length, true);
    const base = extraAt[i]! >= 0 ? extraAt[i]! : entry + 8;
    if (extraAt[i]! >= 0) view.setUint32(entry + 8, base, true);
    for (let k = 0; k < v.length; k++)
      if (typeof v === 'string') out[base + k] = v.charCodeAt(k);
      else if (type === 3) view.setUint16(base + 2 * k, v[k]!, true);
      else if (type === 4) view.setUint32(base + 4 * k, v[k]!, true);
      else view.setFloat64(base + 8 * k, v[k]!, true);
  });
  blocks.forEach((b, i) => out.set(b, blockAt[i]!));
  return out;
}

const surface = (col: number, row: number) =>
  100 + Math.sin(col / 7) * 30 + row * 0.37 + (col % 3) / 8;

test('a place credits OSM and each terrain model its source names, in order', () => {
  const osm = '© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)';
  const source = (terrain: string) =>
    placeCredits({
      geo: {
        ...createGeoReference({ lon: 8, lat: 50 }),
        bbox: [8, 50, 8.1, 50.1],
        source: {
          kind: 'file',
          snapshotDate: null,
          attribution: osm,
          importerVersion: 't',
          inferredCount: 0,
        },
      },
      terrain: {
        source: terrain,
        originM: { x: 0, y: 0 },
        cellM: 10,
        cols: 1,
        rows: 1,
        baseM: 0,
        heights: '',
      },
    });
  const all = source(
    [dgmLocalSources['dgm1-hessen'], dgmLocalSources['dgm1-rlp'], glo30Source].join('; '),
  );
  expect(all.map((c) => c.text)).toEqual([
    osm,
    dgmLocalSources['dgm1-hessen'],
    dgmLocalSources['dgm1-rlp'],
    glo30Source,
  ]);
  expect(all.map((c) => c.url)).toEqual([
    'https://www.openstreetmap.org/copyright',
    'https://www.govdata.de/dl-de/zero-2-0',
    'https://www.govdata.de/dl-de/by-2-0',
    expect.stringContaining('License-COPDEM-30.pdf'),
  ]);
  // The licences' own words (Copernicus WorldDEM-30 licence art. 6 b; the RLP terms).
  expect(glo30Source).toMatch(/^produced using Copernicus WorldDEM-30 © DLR e\.V\. 2010-2014/);
  expect(dgmLocalSources['dgm1-rlp']).toBe(
    '©GeoBasis-DE / LVermGeoRP2026, dl-de/by-2-0, www.lvermgeo.rlp.de [Daten bearbeitet]',
  );
  expect(source('Some survey').at(-1)).toEqual({ text: 'Some survey', url: '' });
});

describe('the states’ tiles as delivered', () => {
  const plane = (x: number, y: number) => 200 + 0.03 * (x - 420000) + 0.02 * (y - 5550000);
  // A tile as most are: 1000 × 1000 from the corner (PixelIsArea), here with no GeoKeys and no
  // NoData tag (78 of Hesse's zips), its empty cells -9999.
  const standard = (blank: (c: number, r: number) => boolean) =>
    geoTiff({
      width: 1000,
      height: 1000,
      value: (c, r) => (blank(c, r) ? -9999 : plane(420000.5 + c, 5550999.5 - r)),
      compression: 5,
      predictor: 2,
      rowsPerStrip: 20,
      scale: [1, 1],
      tie: [420000, 5551000],
      noGeoKeys: true,
    });

  test('a tile without GeoKeys or NoData tag reads at its place, -9999 as no data', () => {
    const t = dgmTile(
      standard((c, r) => c === 3 && r === 7),
      'dgm1-hessen/420_5550',
      420000,
      5550000,
    );
    expect([t.x0, t.y0, t.dx, t.dy]).toEqual([420000.5, 5550999.5, 1, -1]);
    expect(t.values[0]).toBe(Math.fround(plane(420000.5, 5550999.5)));
    expect(Number.isNaN(t.values[7 * 1000 + 3]!)).toBe(true);
  });

  test('a 1001 × 1001 tile on whole metres (nine of RLP’s) lands on the same half-metre cells', () => {
    // Cell centres from (420000, 5551000) to (421000, 5550000), no data -1e10 (named in the file).
    const bytes = geoTiff({
      width: 1001,
      height: 1001,
      value: (c, r) => (c === 500 && r === 500 ? -1e10 : plane(420000 + c, 5551000 - r)),
      compression: 1,
      predictor: 1,
      rowsPerStrip: 2,
      scale: [1, 1],
      tie: [419999.5, 5551000.5],
      noData: '-10000000000',
    });
    const t = dgmTile(bytes, 'dgm1-rlp/420_5550', 420000, 5550000);
    const ref = dgmTile(
      standard(() => false),
      'dgm1-hessen/420_5550',
      420000,
      5550000,
    );
    expect([t.x0, t.y0, t.values.length]).toEqual([ref.x0, ref.y0, ref.values.length]);
    // A plane's mean of four is the plane at their middle: the same heights, no half-metre shift.
    for (const [c, r] of [
      [0, 0],
      [999, 999],
      [123, 456],
    ] as const)
      expect(t.values[r * 1000 + c]).toBeCloseTo(ref.values[r * 1000 + c]!, 3);
    // The -1e10 cell is left out of its four neighbours' means, never in a height.
    let lowest = Infinity;
    for (const v of t.values) if (!Number.isNaN(v)) lowest = Math.min(lowest, v);
    expect(lowest).toBeGreaterThan(100);
    expect(t.values[499 * 1000 + 499]).toBeCloseTo(
      (plane(420499, 5550501) + plane(420499, 5550500) + plane(420500, 5550501)) / 3,
      3,
    );
  });

  test('a tile at another place than its name is refused', () => {
    expect(() =>
      dgmTile(
        standard(() => false),
        'dgm1-hessen/421_5550',
        421000,
        5550000,
      ),
    ).toThrow(/expected 1000 × 1000 cells of 1 m from 421000.5/);
  });
});

describe('GeoTIFF reader', () => {
  test('LZW strips with horizontal differencing, as the states write their DGM1', () => {
    const bytes = geoTiff({
      width: 70,
      height: 45,
      value: surface,
      compression: 5,
      predictor: 2,
      rowsPerStrip: 20,
      scale: [1, 1],
      tie: [453000, 5562000],
      noData: '-9999',
    });
    const r = readGeoTiff(bytes);
    expect({ ...r, values: undefined }).toEqual({
      width: 70,
      height: 45,
      x0: 453000.5,
      y0: 5561999.5,
      dx: 1,
      dy: -1,
      noData: -9999,
      values: undefined,
    });
    for (let row = 0; row < 45; row++)
      for (let col = 0; col < 70; col++)
        expect(r.values[row * 70 + col]).toBe(Math.fround(surface(col, row)));
  });

  test('LZW past a full table and its clear code', () => {
    const data = Uint8Array.from({ length: 60_000 }, (_, i) => ((i * 7919) % 251) ^ (i >> 9));
    expect(lzwDecode(lzwEncode(data), data.length)).toEqual(data);
  });

  test('Deflate tiles with the floating-point predictor, read in a window, as GLO-30', () => {
    const bytes = geoTiff({
      width: 50,
      height: 40,
      value: surface,
      compression: 8,
      predictor: 3,
      tile: 16,
      scale: [1 / 2400, 1 / 3600],
      tie: [8, 51],
      pixelIsPoint: true,
    });
    expect(geoTiffHeader(bytes)).toMatchObject({ x0: 8, y0: 51, width: 50, height: 40 });
    const r = readGeoTiff(bytes, { col0: 13, row0: 30, col1: 40, row1: 60 });
    expect([r.width, r.height, r.x0, r.y0]).toEqual([27, 10, 8 + 13 / 2400, 51 - 30 / 3600]);
    for (let row = 0; row < r.height; row++)
      for (let col = 0; col < r.width; col++)
        expect(r.values[row * r.width + col]).toBe(Math.fround(surface(col + 13, row + 30)));
  });

  test('refuses what it cannot read', () => {
    expect(() => readGeoTiff(new TextEncoder().encode('<?xml version="1.0"?>'))).toThrow(
      'Not a TIFF file',
    );
    const big = new Uint8Array(16);
    big.set([0x49, 0x49, 43, 0]);
    expect(() => readGeoTiff(big)).toThrow('BigTIFF');
  });
});

describe('local DGM1 and GLO-30', () => {
  const geo: NonNullable<City['geo']> = {
    ...createGeoReference({ lon: 8.4577, lat: 50.2325 }),
    bbox: [8.4557, 50.2312, 8.4597, 50.2338],
    source: {
      kind: 'file',
      snapshotDate: null,
      attribution: 'Test',
      importerVersion: 'test',
      inferredCount: 0,
    },
  };
  const plane = (e: number, n: number) => 300 + 0.05 * (e - 460000) - 0.03 * (n - 5563000);
  /** A state's 1 km tile, each 1 m cell `height` at its centre. */
  const tileFrom = (key: string, height: (e: number, n: number) => number) => {
    const [e, n] = key
      .split('/')[1]!
      .split('_')
      .map((v) => Number(v) * 1000) as [number, number];
    return geoTiff({
      width: 1000,
      height: 1000,
      value: (c, r) => height(e + c + 0.5, n + 999.5 - r),
      compression: 1,
      predictor: 1,
      rowsPerStrip: 1000,
      scale: [1, 1],
      tie: [e, n + 1000],
      noData: '-9999',
    });
  };
  /** A state's 1 km tile of the plane, `blank` cells -9999. */
  const tileOf = (key: string, blank: (e: number, n: number) => boolean = () => false) => {
    return tileFrom(key, (e, n) => (blank(e, n) ? -9999 : plane(e, n)));
  };
  /** The same plane as the WCS serves it (Surfer grid, rows south first). */
  const gsbg = (e0: number, n0: number) => {
    const bytes = new Uint8Array(56 + 4e6),
      view = new DataView(bytes.buffer);
    bytes.set([68, 83, 66, 66]);
    view.setInt16(4, 1000, true);
    view.setInt16(6, 1000, true);
    [e0 + 0.5, e0 + 999.5, n0 + 0.5, n0 + 999.5, 0, 0].forEach((v, i) =>
      view.setFloat64(8 + 8 * i, v, true),
    );
    for (let r = 0; r < 1000; r++)
      for (let c = 0; c < 1000; c++)
        view.setFloat32(56 + 4 * (r * 1000 + c), plane(e0 + c + 0.5, n0 + r + 0.5), true);
    return bytes;
  };

  test('Hesse tiles give the heights the WCS gives for the same cells', async () => {
    const read: string[] = [];
    const local = await fetchDgmLocal(geo, {
      files: async (key) => {
        read.push(key);
        return /^dgm1-hessen\/\d+_\d+$/.test(key) ? tileOf(key) : undefined;
      },
    });
    const wcs = await fetchDgmHessen(geo, {
      fetch: async (url) => {
        const [, e0, , n0] = /E\((\d+),(\d+)\)&SUBSET=N\((\d+),(\d+)\)/.exec(String(url))!;
        return new Response(gsbg(Number(e0), Number(n0)));
      },
    });
    expect({ ...local, source: '' }).toEqual({ ...wcs, source: '' });
    expect(local.source).toBe(dgmLocalSources['dgm1-hessen']);
    expect(wcs.source).toBe(dgmHessenSource);
    // The outlines, then only the kilometres under the grid (and one block round it).
    expect(read).toEqual([
      'dgm1-hessen/outline',
      'dgm1-rlp/outline',
      'dgm1-bayern/outline',
      'dgm1-hessen/461_5564',
      'dgm1-rlp/461_5564',
      'dgm1-bayern/461_5564',
    ]);
  });

  test('with the outlines each cell comes from the state it lies in, neither from GLO-30', async () => {
    const { lon, lat } = geo.origin;
    const box = (w: number, e: number) =>
      new TextEncoder().encode(
        JSON.stringify({
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [w, lat - 1],
                [e, lat - 1],
                [e, lat + 1],
                [w, lat + 1],
                [w, lat - 1],
              ],
            ],
          },
        }),
      );
    const glo = geoTiff({
      width: 240,
      height: 360,
      value: () => 555,
      compression: 1,
      predictor: 1,
      rowsPerStrip: 360,
      scale: [1 / 240, 1 / 360],
      tie: [8, 51],
      pixelIsPoint: true,
    });
    // Hesse west of the origin, Rhineland-Palatinate east of it but for a strip in neither.
    // Hesse's tile holds a fill (999 m) east of its border; the other's is the plane throughout.
    const centre = lonLatToUtm(geo.origin, 32);
    const files = async (key: string) =>
      key === 'dgm1-hessen/outline'
        ? box(lon - 1, lon)
        : key === 'dgm1-rlp/outline'
          ? box(lon, lon + 0.001)
          : key.startsWith('dgm1-hessen/')
            ? tileFrom(key, (e, n) => (e < centre.e ? plane(e, n) : 999))
            : key.startsWith('dgm1-rlp/')
              ? tileOf(key)
              : key === 'glo30/N50_E008'
                ? glo
                : undefined;
    const t = await fetchDgmLocal(geo, { files });
    expect(t.source).toBe(
      `${dgmLocalSources['dgm1-hessen']}; ${dgmLocalSources['dgm1-rlp']}; ${glo30Source}`,
    );
    const frame = terrainFrame(geo, 10);
    const height = (col: number, row: number) =>
      t.baseM + Buffer.from(t.heights, 'base64').readInt16LE((row * t.cols + col) * 2) / 10;
    const row = Math.round(-frame.originM.y / 10);
    const lon0 = frameLonLat(frame, 0, row).lon,
      step = frameLonLat(frame, 1, row).lon - lon0;
    const at = (lonAt: number) => {
      const col = Math.round((lonAt - lon0) / step);
      const p = lonLatToUtm(frameLonLat(frame, col, row), 32);
      return { h: height(col, row), plane: plane(p.e, p.n) };
    };
    const west = at(lon - 0.0012),
      east = at(lon + 0.0005),
      beyond = at(lon + 0.0018);
    expect(Math.abs(west.h - west.plane)).toBeLessThanOrEqual(0.051);
    expect(Math.abs(east.h - east.plane)).toBeLessThanOrEqual(0.051);
    expect(beyond.h).toBe(555);
  });

  test('Rhineland-Palatinate fills cells Hesse lacks, GLO-30 the rest, all named', async () => {
    const centre = lonLatToUtm(geo.origin, 32);
    const westOfCentre = (e: number) => e < centre.e;
    const glo = geoTiff({
      width: 2400,
      height: 3600,
      value: () => 555,
      compression: 8,
      predictor: 3,
      tile: 256,
      scale: [1 / 2400, 1 / 3600],
      tie: [8, 51],
      pixelIsPoint: true,
    });
    // Hesse covers the west half only; Rhineland-Palatinate nothing: GLO-30 takes the east.
    const files = (rlp: boolean) => async (key: string) =>
      key.endsWith('/outline')
        ? undefined
        : key.startsWith('dgm1-hessen/')
          ? tileOf(key, (e) => !westOfCentre(e))
          : key.startsWith('dgm1-rlp/') && rlp
            ? tileOf(key)
            : key === 'glo30/N50_E008'
              ? glo
              : undefined;
    const withRlp = await fetchDgmLocal(geo, { files: files(true) });
    expect(withRlp.source).toBe(
      `${dgmLocalSources['dgm1-hessen']}; ${dgmLocalSources['dgm1-rlp']}`,
    );
    const withGlo = await fetchDgmLocal(geo, { files: files(false) });
    expect(withGlo.source).toBe(`${dgmLocalSources['dgm1-hessen']}; ${glo30Source}`);
    const frame = terrainFrame(geo, 10);
    const height = (t: NonNullable<City['terrain']>, col: number, row: number) =>
      t.baseM + Buffer.from(t.heights, 'base64').readInt16LE((row * t.cols + col) * 2) / 10;
    const east = frame.cols - 1,
      row = 5;
    const p = lonLatToUtm(frameLonLat(frame, east, row), 32);
    expect(Math.abs(height(withRlp, east, row) - plane(p.e, p.n))).toBeLessThanOrEqual(0.051);
    expect(height(withGlo, east, row)).toBe(555);
    const gloOnly = await fetchGlo30Local(geo, { files: files(false) });
    expect(gloOnly.source).toBe(glo30Source);
    expect(height(gloOnly, 0, 0)).toBe(555);
    await expect(fetchDgmLocal(geo)).rejects.toThrow('need `files`');
    await expect(fetchDgmLocal(geo, { files: async () => undefined })).rejects.toThrow(
      /has no data for 100\.0%/,
    );
  });
});
