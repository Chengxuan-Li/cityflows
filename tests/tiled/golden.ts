import type * as Coarse from '../../src/tiled/coarse';
import type * as FarRoofs from '../../src/tiled/far-roofs';
import type * as Format from '../../src/tiled/format';
import type * as Geometry3d from '../../src/tiled/geometry3d';
import type * as LayerFormat from '../../src/tiled/layers/format';
import type * as Heights from '../../src/tiled/layers/terrain/heights';
import type * as PackOpen from '../../src/tiled/pack-open';
import type * as PlaceNames from '../../src/tiled/place-names';
import type * as Pmtiles from '../../src/tiled/pmtiles';

/**
 * TASK-703 golden vectors (docs/decisions/2026-12-28-shared-basis.md, "Formats and versions"): a
 * small fixed input for each format, encoded by the encoders it is given, so the same cases run on
 * this copy (T703-golden.test.ts pins their bytes) and, outside the repository, on the encoders
 * that built the live A2 release (claude/a2-round2 at 2fcfa04f), which must give the same bytes.
 * The cases use only what both have, by the same names; `shrinkGround` is a2's coarse-ground.ts's.
 * Imports nothing but types.
 */
export interface GoldenLib {
  format: Pick<typeof Format, 'encodeTiled'>;
  geometry3d: Pick<typeof Geometry3d, 'encodeTile3d' | 'TILE3D_KIND' | 'FAR3D_KIND'>;
  layers: Pick<typeof LayerFormat, 'encodeLayerTile'>;
  coarse: Pick<
    typeof Coarse,
    'coarseContent' | 'mergeCoarse' | 'splitCoarse' | 'thinCoarse' | 'coarseLevels' | 'CELLS'
  > & { shrinkGround: typeof Coarse.shrinkGround; GROUND_TEX: number };
  farRoofs: Pick<typeof FarRoofs, 'addRoofFaces' | 'farRoofAttributes' | 'roofFaces'>;
  placeNames: Pick<typeof PlaceNames, 'placeNamesOf' | 'placeNameCandidates'>;
  heights: Pick<typeof Heights, 'heightsBlock' | 'decodeHeights'>;
  pmtiles: Pick<typeof Pmtiles, 'writeArchive' | 'FIRST_BYTES'>;
  packOpen: Pick<typeof PackOpen, 'encodeOpenBundle' | 'openingRanges'>;
}

/** A seeded stream of numbers in [0, 1) (xorshift32). */
function stream(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 2 ** 32;
  };
}

const text = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

/** Frankfurt's z16 tile 34348/22195 corner, as a2's grid lays it (grid.test.ts). */
const ORIGIN = { x: -57.1689453125, z: -1.1923828125 };

/** A mesh of `quads` quads in a 392 m square from ORIGIN, each written as six vertices (so the
 * welding joins four of them), with the attributes named, their values from `seed`. */
function mesh(seed: number, quads: number, attributes: Record<string, number>) {
  const r = stream(seed);
  const n = quads * 6;
  const out: Geometry3d.MeshSource = { attributes: {}, index: null };
  const position = new Float32Array(n * 3);
  for (let q = 0; q < quads; q++) {
    const x = ORIGIN.x + Math.round(r() * 380 * 1024) / 1024,
      z = ORIGIN.z + Math.round(r() * 380 * 1024) / 1024,
      y = Math.round(r() * 40 * 1024) / 1024;
    const corners = [
      [x, y, z],
      [x + 8, y, z],
      [x, y + 3, z + 8],
      [x + 8, y, z],
      [x + 8, y + 3, z + 8],
      [x, y + 3, z + 8],
    ];
    corners.forEach((c, k) => position.set(c, (q * 6 + k) * 3));
  }
  out.attributes.position = { array: position, itemSize: 3, normalized: false };
  for (const [name, size] of Object.entries(attributes)) {
    const array = new Float32Array(n * size);
    // One value a quad's corner (equal corners weld), per attribute.
    for (let q = 0; q < quads; q++) {
      const values = Array.from({ length: 4 * size }, () => r() * 2 - 1);
      [0, 1, 2, 1, 3, 2].forEach((c, k) =>
        array.set(values.slice(c * size, (c + 1) * size), (q * 6 + k) * size),
      );
    }
    out.attributes[name] = { array, itemSize: size, normalized: false };
  }
  return out;
}

/** A grid of `side` by `side` vertices, each distinct (no welding): an index of Uint32 past 65,536. */
function wide(side: number): Geometry3d.MeshSource {
  const n = side * side;
  const position = new Float32Array(n * 3),
    color = new Float32Array(n * 3),
    centre = new Float32Array(n * 2);
  for (let v = 0; v < n; v++) {
    const x = ORIGIN.x + (v % side) * 0.25,
      z = ORIGIN.z + Math.floor(v / side) * 0.25;
    position.set([x, (v % 7) * 0.5, z], v * 3);
    color.set([(v % 255) / 255, ((v >> 8) % 255) / 255, 0.5], v * 3);
    centre.set([x, z], v * 2);
  }
  const index: number[] = [];
  for (let j = 0; j + 1 < side; j++)
    for (let i = 0; i + 1 < side; i++) {
      const a = j * side + i;
      index.push(a, a + 1, a + side, a + 1, a + side + 1, a + side);
    }
  return {
    attributes: {
      position: { array: position, itemSize: 3, normalized: false },
      color: { array: color, itemSize: 3, normalized: false },
      farCentre: { array: centre, itemSize: 2, normalized: false },
    },
    index: { array: Uint32Array.from(index) },
  };
}

/** A coarse tile (z12) of `seed`, as coarse.test.ts makes them. */
function coarseTile(lib: GoldenLib, i: number, j: number, seed: number): Coarse.CoarseTile {
  const { CELLS, GROUND_TEX } = lib.coarse;
  const r = stream(seed);
  const n = CELLS + 1;
  const size = 6274.59375;
  const heights = Float32Array.from({ length: n * n }, () => Math.round(r() * 4000) / 10);
  const colours = Uint8Array.from({ length: CELLS * CELLS * 4 }, (_, k) =>
    k % 4 === 3 ? (r() < 0.1 ? 0 : 255) : Math.floor(r() * 256),
  );
  const ground = Uint8Array.from(
    { length: GROUND_TEX * GROUND_TEX * 4 },
    () => Math.floor(r() * 64) * 4,
  );
  const count = 40;
  const pick = (k: number, scale: number) =>
    Float32Array.from({ length: count * k }, () => Math.round(r() * scale * 100) / 100);
  return {
    z: 12,
    x: 2146 + i,
    y: 1386 + j,
    corner: { x: -4763.1142578125 + i * size, z: -1177.6787109375 + j * size },
    size,
    heights,
    colours,
    ground,
    buildings: {
      at: pick(2, size),
      sides: pick(2, 120),
      turn: pick(1, 3),
      rise: pick(2, 60),
      colour: Uint8Array.from({ length: count * 3 }, () => Math.floor(r() * 256)),
      area: pick(1, 9000),
      roof: new Uint8Array(count * 4),
    },
    roads: {
      first: Uint32Array.from([0, 4, 9]),
      cls: Uint8Array.from([0, 2, 3]),
      points: pick(3 * 4, size).subarray(0, 14 * 3),
    },
  };
}

/** The terrain grid of a hill (tiled-terrain-heights.test.ts's). */
function hill(): Heights.TerrainGrid {
  const cols = 41,
    rows = 37,
    cellM = 25;
  const originM = { x: -503, y: -447 };
  let binary = '';
  for (let k = 0; k < cols * rows; k++) {
    const x = originM.x + (k % cols) * cellM,
      y = originM.y + Math.floor(k / cols) * cellM;
    const v = Math.round((180 * Math.exp(-(x * x + y * y) / (2 * 450 ** 2)) - 20) * 10);
    binary += String.fromCharCode(v & 0xff, (v >> 8) & 0xff);
  }
  return { originM, cellM, cols, rows, baseM: 600, heights: btoa(binary) };
}

/** Each case's bytes, by name. `gzip` compresses as the benches do (node's, level 9). */
export function goldenCases(
  lib: GoldenLib,
  gzip: (bytes: Uint8Array) => Uint8Array,
): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};

  // The container: every array type, an empty one, a meta.
  out.container = lib.format.encodeTiled(
    'cityflows-golden',
    { note: 'golden', n: [1, 2.5, -3] },
    {
      a: Int8Array.from([-128, 0, 127]),
      b: Uint8Array.from([0, 255, 7]),
      c: Int16Array.from([-32768, 32767]),
      d: Uint16Array.from([65535, 1]),
      e: Int32Array.from([-(2 ** 31), 2 ** 31 - 1, 5]),
      f: Uint32Array.from([2 ** 32 - 1]),
      g: Float32Array.from([0.1, -3.5e7, 1 / 1024]),
      h: Float64Array.from([Math.PI, -0, Infinity]),
      empty: new Float64Array(0),
    },
  );

  // A near 3D tile: the surfaces, paint and both building kinds' attributes, piers.
  const { encodeTile3d, TILE3D_KIND, FAR3D_KIND } = lib.geometry3d;
  const buildingAttributes = {
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
    uv: 2,
  };
  out.near3d = encodeTile3d(
    TILE3D_KIND,
    [3, 4],
    ORIGIN,
    {
      surfaces: mesh(1, 60, { normal: 3, uv: 2 }),
      markings: mesh(2, 20, { normal: 3, color: 3, paintLine: 3 }),
      buildings: mesh(3, 120, buildingAttributes),
      detailedBuildings: mesh(4, 30, buildingAttributes),
    },
    [
      { x: 10.5, y: 20.25, height: 6, base: 1.5 },
      { x: -3, y: 7, height: 4.75, base: 0 },
    ],
  ).bytes;

  // A far 3D tile: prisms with their middles, and roads past 65,536 vertices (a Uint32 index).
  const farBuildings = mesh(5, 80, { color: 3, windowSeed: 1, facade: 1 });
  // Each prism's vertices carry its middle (its quad's), its height and a seed.
  const p = farBuildings.attributes.position!.array;
  const centre = new Float32Array((p.length / 3) * 4);
  for (let v = 0; v < p.length / 3; v++) {
    const q = Math.floor(v / 6) * 18;
    centre.set([p[q]! + 4, p[q + 2]! + 4, 10, v % 3], v * 4);
  }
  farBuildings.attributes.farCentre = { array: centre, itemSize: 4, normalized: false };
  out.far3d = encodeTile3d(FAR3D_KIND, [0, 1], ORIGIN, {
    farBuildings,
    farRoads: wide(260),
  }).bytes;

  // A layer tile: meshes, instances of several types, its own JSON.
  const encoded = lib.layers.encodeLayerTile('golden', '3_4', ORIGIN, {
    meshes: { flat: mesh(6, 40, { normal: 3, color: 3 }), lines: mesh(7, 10, { uv: 2 }) },
    instances: {
      trees: {
        p: { array: Float32Array.from({ length: 30 }, (_, k) => k * 1.25 - 7), itemSize: 3 },
        k: { array: Uint8Array.from({ length: 10 }, (_, k) => k * 25), itemSize: 1 },
      },
      signs: { h: { array: Int16Array.from([-300, 0, 2047]), itemSize: 1 } },
      ids: { id: { array: Uint32Array.from([7, 70_000, 2 ** 31]), itemSize: 1 } },
    },
    extra: { names: ['Römer', 'Hauptwache'], version: 2 },
  });
  out.layer = encoded!.bytes;

  // The coarse levels: a tile through the layer format, and the join's merge, split, thinning and
  // picture taken down.
  const children = [0, 1, 2, 3].map((k) => coarseTile(lib, k % 2, k >> 1, 10 + k));
  const { coarseContent, mergeCoarse, splitCoarse, thinCoarse, coarseLevels } = lib.coarse;
  const coarse = (tile: Coarse.CoarseTile) =>
    lib.layers.encodeLayerTile(
      'coarse',
      `${tile.z}/${tile.x}/${tile.y}`,
      tile.corner,
      coarseContent(tile),
    )!.bytes;
  out.coarse = coarse(children[0]!);
  const merged = mergeCoarse(11, 1073, 693, children[0]!.corner, 2 * children[0]!.size, children);
  out.coarseMerge = coarse(merged!);
  out.coarseSplit = coarse(splitCoarse(children[1]!, 1, 0, null, null));
  out.coarseThin = coarse(thinCoarse(children[2]!));
  out.coarseShrink = lib.coarse.shrinkGround(
    children.map((c, k) => ({ i: k % 2, j: k >> 1, ground: c.ground! })),
    merged!.colours,
    2,
  );
  out.coarseLevels = text(coarseLevels({ tileM: 392.162109375, origin: { x: 0, y: 0 } }));

  // The far roofs: near roofs (the far prisms' quads, the same seed) under the prisms' middles.
  const faces = lib.farRoofs.roofFaces();
  const nearRoofs = mesh(5, 80, { facade: 4, color: 3, windowInfo: 3, uv: 2 });
  const plain = (m: Geometry3d.MeshSource): Geometry3d.PlainMesh => ({
    attributes: m.attributes as Geometry3d.PlainMesh['attributes'],
    index: Uint32Array.from({ length: m.attributes.position!.array.length / 3 }, (_, k) => k),
  });
  lib.farRoofs.addRoofFaces(plain(nearRoofs), { x: 0, z: 0 }, faces);
  const roofs = lib.farRoofs.farRoofAttributes(plain(farBuildings), faces);
  out.farRoofs = new Uint8Array([...roofs.roof, ...roofs.colour, roofs.buildings, roofs.roofed]);

  // The place names: from OSM nodes in a box, and as label candidates.
  const nodes = [
    {
      lon: 8.68,
      lat: 50.11,
      tag: { place: 'city', name: 'Frankfurt am Main', population: '773068' },
    },
    { lon: 8.66, lat: 50.107, tag: { railway: 'station', name: 'Frankfurt (Main) Hauptbahnhof' } },
    { lon: 8.7, lat: 50.12, tag: { place: 'suburb', name: 'Nordend-Ost' } },
    { lon: 8.45, lat: 50.22, tag: { natural: 'peak', name: 'Großer Feldberg', ele: '881.5' } },
    { lon: 8.6, lat: 50.05, tag: { place: 'village', name: 'Zeppelinheim', population: 'x' } },
    { lon: 8.64, lat: 50.13, tag: { railway: 'station', station: 'subway', name: 'Westend' } },
    { lon: 8.71, lat: 50.1, tag: { place: 'hamlet', name: '  ' } },
    { lon: 9.9, lat: 50.11, tag: { place: 'town', name: 'Outside' } },
  ];
  const toLocal = (lon: number, lat: number) => ({
    x: (lon - 8.68) * 71_500.25,
    y: (50.11 - lat) * 111_200.75,
  });
  const names = lib.placeNames.placeNamesOf(nodes, toLocal, {
    minX: -30_000,
    minY: -30_000,
    maxX: 30_000,
    maxY: 30_000,
  });
  out.placeNames = text(names);
  out.placeNameCandidates = text(lib.placeNames.placeNameCandidates(names));

  // The terrain heights: a block of the hill's grid through the layer format.
  const grid = hill();
  const block = lib.heights.heightsBlock(grid, lib.heights.decodeHeights(grid), -400, -300, 500)!;
  out.terrainHeights = lib.layers.encodeLayerTile('terrain-heights', '0-0', ORIGIN, {
    instances: { heights: { h: { array: block.h, itemSize: 1 } } },
    extra: block.extra,
  })!.bytes;

  // A pack's archive (PMTiles) of tiles, and its opening bundle.
  const tiles = Array.from({ length: 50 }, (_, k) => ({
    z: 16,
    x: 34348 + (k % 10),
    y: 22195 + Math.floor(k / 10),
    data: gzip(text({ tile: k, pad: 'x'.repeat(k * 7) })),
  }));
  tiles.push({ z: 16, x: 34400, y: 22200, data: tiles[0]!.data.slice() });
  out.pmtiles = lib.pmtiles.writeArchive(
    tiles,
    {
      layer: '3d',
      grid: 'near',
      zoom: 16,
      tiles: Object.fromEntries(tiles.map((t) => [`${t.x}_${t.y}`, { bytes: t.data.length }])),
    },
    gzip,
    [8.6, 50.05, 8.75, 50.15],
  );
  const archive = out.pmtiles;
  const parts = lib.packOpen
    .openingRanges(archive.subarray(0, lib.pmtiles.FIRST_BYTES), archive.length)
    .map(([o, l]) => [o, archive.slice(o, o + l)] as [number, Uint8Array]);
  out.openBundle = lib.packOpen.encodeOpenBundle({
    '3d': { file: '3d.pmtiles', size: archive.length, parts },
  });
  return out;
}

/**
 * TASK-712: the near 3D tile with its table ref -> triangle runs (geometry3d.ts `Tile3dMeta.ids`,
 * additive), apart from `goldenCases` so those still run on the encoders of the live release, which
 * have no table. The same meshes and piers as `near3d`; runs on both building kinds, a ref in both,
 * a part's ref with its `#` suffix, and triangles in no run.
 */
export function goldenIdsCases(lib: Pick<GoldenLib, 'geometry3d'>): Record<string, Uint8Array> {
  const { encodeTile3d, TILE3D_KIND } = lib.geometry3d;
  const buildingAttributes = {
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
    uv: 2,
  };
  // 120 quads (240 triangles) and 30 quads (60 triangles), as `near3d`'s.
  const runs = (refs: string[], quads: number) => {
    const out: { ref: string; first: number; count: number }[] = [];
    for (let q = 0, k = 0; q < quads; k++) {
      const n = Math.min(1 + (k % 5), quads - q);
      // Every seventh building's triangles are no object's (a city wall, a plinth with no ref).
      if (k % 7 !== 6) out.push({ ref: refs[k % refs.length]!, first: 2 * q, count: 2 * n });
      q += n;
    }
    return out;
  };
  const refs = Array.from({ length: 23 }, (_, k) =>
    k % 6 === 5 ? `osm:way/${4000 + k}#part/${k}` : `osm:way/${1000 + 37 * k}`,
  );
  return {
    near3dIds: encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      ORIGIN,
      {
        surfaces: mesh(1, 60, { normal: 3, uv: 2 }),
        markings: mesh(2, 20, { normal: 3, color: 3, paintLine: 3 }),
        buildings: mesh(3, 120, buildingAttributes),
        detailedBuildings: mesh(4, 30, buildingAttributes),
      },
      [
        { x: 10.5, y: 20.25, height: 6, base: 1.5 },
        { x: -3, y: 7, height: 4.75, base: 0 },
      ],
      { buildings: runs(refs, 120), detailedBuildings: runs(refs.slice(3, 9), 30) },
    ).bytes,
  };
}

/**
 * TASK-722: the near 3D tile with its building palette (geometry3d.ts `Tile3dMeta.palette`,
 * additive) beside its ref table, apart from the other cases as `near3dIds` is. The same meshes
 * and piers as `near3dIds`, the building meshes' `color` replaced by a `colourIndex` into a
 * palette of 40 owners, some without a ref and some with entries no written mesh uses (dropped).
 */
export function goldenPaletteCases(lib: Pick<GoldenLib, 'geometry3d'>): Record<string, Uint8Array> {
  const { encodeTile3d, TILE3D_KIND } = lib.geometry3d;
  const buildingAttributes = {
    normal: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
    uv: 2,
  };
  const r = stream(722);
  // 40 owners of 1 to 6 entries each (entry 0 none); every fifth without a ref.
  const owners: { ref?: string; first: number; count: number }[] = [];
  let entries = 1;
  for (let k = 0; k < 40; k++) {
    const count = 1 + (k % 6);
    owners.push({ ...(k % 5 !== 4 && { ref: `osm:way/${2000 + 13 * k}` }), first: entries, count });
    entries += count;
  }
  const colours = Float32Array.from({ length: 4 * entries }, (_, i) =>
    i < 4 ? 0 : i % 4 === 3 ? 1 : Math.round(r() * 4096) / 4096,
  );
  /** A building mesh whose quads are owners' in turn, each quad one of its owner's entries (the
   * last entry of every third owner is never used). */
  const indexed = (seed: number, quads: number, from: number) => {
    const m = mesh(seed, quads, buildingAttributes);
    const index = new Uint16Array(quads * 6);
    for (let q = 0; q < quads; q++) {
      const o = owners[(from + Math.floor(q / 3)) % owners.length]!;
      const usable = o.count > 1 && (from + Math.floor(q / 3)) % 3 === 0 ? o.count - 1 : o.count;
      index.fill(o.first + (q % usable), q * 6, q * 6 + 6);
    }
    m.attributes.colourIndex = { array: index, itemSize: 1, normalized: false };
    return m;
  };
  const runs = (quads: number) =>
    Array.from({ length: quads / 3 }, (_, k) => ({
      ref: `osm:way/${2000 + 13 * (k % owners.length)}`,
      first: 6 * k,
      count: 6,
    }));
  return {
    near3dPalette: encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      ORIGIN,
      {
        surfaces: mesh(1, 60, { normal: 3, uv: 2 }),
        markings: mesh(2, 20, { normal: 3, color: 3, paintLine: 3 }),
        buildings: indexed(3, 120, 0),
        detailedBuildings: indexed(4, 30, 7),
      },
      [
        { x: 10.5, y: 20.25, height: 6, base: 1.5 },
        { x: -3, y: 7, height: 4.75, base: 0 },
      ],
      { buildings: runs(120), detailedBuildings: runs(30) },
      { colours, owners },
    ).bytes,
  };
}

/**
 * TASK-731 (docs/decisions/2026-12-30-mesh-steps.md): the tiles of format 3, their meshes stored by
 * steps with octahedral normals, apart from the other cases as `near3dIds` is: `near3d`'s meshes and
 * piers to 1/64 m (the near step), `far3d`'s to 1/16 m (the far step), `layer`'s to 1/64 m, and the
 * ground's terrain mesh (zero normals among its normals) to 1/256 m. The steps are given as numbers
 * (the encoders before have no names for them).
 */
export function goldenStepsCases(
  lib: Pick<GoldenLib, 'geometry3d' | 'layers'>,
): Record<string, Uint8Array> {
  const { encodeTile3d, TILE3D_KIND, FAR3D_KIND } = lib.geometry3d;
  const buildingAttributes = {
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
    uv: 2,
  };
  const farBuildings = mesh(5, 80, { color: 3, windowSeed: 1, facade: 1 });
  const p = farBuildings.attributes.position!.array;
  const centre = new Float32Array((p.length / 3) * 4);
  for (let v = 0; v < p.length / 3; v++) {
    const q = Math.floor(v / 6) * 18;
    centre.set([p[q]! + 4, p[q + 2]! + 4, 10, v % 3], v * 4);
  }
  farBuildings.attributes.farCentre = { array: centre, itemSize: 4, normalized: false };
  const terrain = mesh(8, 50, { normal: 3, color: 3, coverAxis: 1 });
  // Every ninth quad's normals zero (a degenerate triangle's).
  terrain.attributes.normal!.array = Float32Array.from(terrain.attributes.normal!.array, (v, i) =>
    Math.floor(i / 18) % 9 === 4 ? 0 : v,
  );
  return {
    near3dSteps: encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      ORIGIN,
      {
        surfaces: mesh(1, 60, { normal: 3, uv: 2 }),
        markings: mesh(2, 20, { normal: 3, color: 3, paintLine: 3 }),
        buildings: mesh(3, 120, buildingAttributes),
        detailedBuildings: mesh(4, 30, buildingAttributes),
      },
      [
        { x: 10.5, y: 20.25, height: 6, base: 1.5 },
        { x: -3, y: 7, height: 4.75, base: 0 },
      ],
      undefined,
      undefined,
      1 / 64,
    ).bytes,
    far3dSteps: encodeTile3d(
      FAR3D_KIND,
      [0, 1],
      ORIGIN,
      { farBuildings, farRoads: wide(260) },
      [],
      undefined,
      undefined,
      1 / 16,
    ).bytes,
    layerSteps: lib.layers.encodeLayerTile(
      'golden',
      '3_4',
      ORIGIN,
      {
        meshes: { flat: mesh(6, 40, { normal: 3, color: 3 }), lines: mesh(7, 10, { uv: 2 }) },
        instances: {
          trees: {
            p: { array: Float32Array.from({ length: 30 }, (_, k) => k * 1.25 - 7), itemSize: 3 },
          },
        },
        extra: { names: ['Römer'] },
      },
      1 / 64,
    )!.bytes,
    groundSteps: lib.layers.encodeLayerTile(
      'ground',
      '0-0',
      ORIGIN,
      { meshes: { terrain } },
      1 / 256,
    )!.bytes,
  };
}

/** What a page reads of a release through a source: the shape both copies' sources share. */
interface SourceLike {
  json<T>(path: string): Promise<T | null>;
  bytes(path: string, priority?: () => number): Promise<Uint8Array>;
  want(x: number, z: number, reachM: number): void;
  onChange(listener: () => void): void;
  coarseKeys(): ReadonlySet<string>;
  coarseTile(z: number, x: number, y: number): Promise<Uint8Array>;
  placeNames(): Promise<unknown[]>;
  credits(): Promise<unknown[]>;
}

/**
 * A release of two shards (version 2, as the live A2 release: a GeoReference frame, opening
 * bundles, the typed `join.traffic` and `join.trains`), its files by path: each pack a `3d`
 * archive and a `ground` one, the join's coarse levels and place names.
 */
export function goldenRelease(lib: GoldenLib, gzip: (bytes: Uint8Array) => Uint8Array) {
  const files = new Map<string, Uint8Array>();
  const frame = { origin: { lon: 8.68, lat: 50.11 }, scale: Math.cos((50.11 * Math.PI) / 180) };
  const grid = { tileM: 392.162109375, origin: { x: -13793322293 / 1024, y: -8912936151 / 1024 } };
  const square = (z: number, x: number, y: number) => {
    const s = grid.tileM * 2 ** (16 - z);
    return { minX: grid.origin.x + x * s, minY: grid.origin.y + y * s, s };
  };
  const shards = [
    { z: 10, x: 536, y: 346 },
    { z: 10, x: 537, y: 346 },
  ];
  const packs: unknown[] = [];
  for (const shard of shards) {
    const x16 = shard.x * 64,
      y16 = shard.y * 64;
    const near = [0, 1, 2].map((k) => ({
      z: 16,
      x: x16 + 10 + k,
      y: y16 + 20,
      data: gzip(text({ near: k, shard: shard.x })),
    }));
    const ground = [{ z: 14, x: x16 / 4 + 2, y: y16 / 4 + 5, data: gzip(text({ ground: 1 })) }];
    const meta = (layer: string, kind: string, list: typeof near, sep: string) => ({
      layer,
      grid: kind,
      zoom: list[0]!.z,
      tiles: Object.fromEntries(
        list.map((t) => {
          const s = square(t.z, t.x, t.y);
          const box = { min: [s.minX, -2, s.minY], max: [s.minX + s.s, 30, s.minY + s.s] };
          return [`${t.x}${sep}${t.y}`, { bytes: t.data.length, box }];
        }),
      ),
    });
    const dir = `packs/${shard.z}-${shard.x}-${shard.y}.golden/`;
    const archives = {
      '3d': lib.pmtiles.writeArchive(near, meta('3d', 'near', near, '_'), gzip, [8, 50, 9, 51]),
      ground: lib.pmtiles.writeArchive(
        ground,
        meta('ground', 'ground', ground, '-'),
        gzip,
        [8, 50, 9, 51],
      ),
    };
    const entry = (name: string, zoom: number, kind: string) => ({
      file: `${name}.pmtiles`,
      grid: kind,
      zoom,
      level: zoom === 16 ? 0 : 1,
      tiles: 1,
      missing: 0,
      bytes: 0,
      tileBytes: 0,
      sha256: '',
    });
    const open: Record<string, string> = {};
    for (const [name, bytes] of Object.entries(archives)) {
      files.set(`${dir}${name}.pmtiles`, bytes);
      const group = name === '3d' ? 'near' : 'detail';
      const parts = lib.packOpen
        .openingRanges(bytes.subarray(0, lib.pmtiles.FIRST_BYTES), bytes.length)
        .map(([o, l]) => [o, bytes.slice(o, o + l)] as [number, Uint8Array]);
      files.set(
        `${dir}open-${group}.bin`,
        lib.packOpen.encodeOpenBundle({
          [name]: { file: `${name}.pmtiles`, size: bytes.length, parts },
        }),
      );
      open[group] = `open-${group}.bin`;
    }
    files.set(
      `${dir}pack.json`,
      text({
        kind: 'cityflows-pack',
        version: 2,
        format: 2,
        shard: `${shard.z}/${shard.x}/${shard.y}`,
        place: 'golden',
        frame,
        grid,
        range: { x0: x16, y0: y16, x1: x16 + 63, y1: y16 + 63 },
        builder: 'b',
        input: 'i',
        osm: { snapshot: '2026-12-15' },
        terrain: false,
        complete: true,
        archives: { '3d': entry('3d', 16, 'near'), ground: entry('ground', 14, 'ground') },
        interfaces: null,
      }),
    );
    packs.push({
      shard: `${shard.z}/${shard.x}/${shard.y}`,
      path: dir,
      sha256: '',
      complete: true,
      open,
    });
  }
  const coarse = [{ z: 10, x: 536, y: 346, data: gzip(text({ coarse: 10 })) }];
  files.set(
    'join/coarse.golden.pmtiles',
    lib.pmtiles.writeArchive(
      coarse,
      { layer: 'coarse', grid: 'coarse', zoom: 10, tiles: { '10/536/346': { bytes: 1 } } },
      gzip,
      [8, 50, 9, 51],
    ),
  );
  files.set(
    'join/place-names.golden.json.gz',
    gzip(text([{ name: 'Frankfurt am Main', kind: 'city', pos: [0, 0], size: 773068 }])),
  );
  files.set('traffic/t/manifest.json', text({ credits: [{ text: 'traffic', url: '' }] }));
  files.set('traffic/t/core.bin.gz', gzip(text({ core: 1 })));
  files.set('trains/r/index.bin.gz', gzip(text({ trains: 1 })));
  const first: [number, number] = [shards[0]!.x * 32, shards[0]!.y * 32];
  const corner = square(15, first[0], first[1]);
  files.set(
    'releases/golden.json',
    text({
      kind: 'cityflows-release',
      version: 2,
      format: 2,
      place: 'golden',
      frame,
      grid,
      builder: 'b',
      osm: { snapshot: '2026-12-15' },
      terrain: false,
      levels: [16, 14, 12, 10, 8],
      layers: {
        '3d': { grid: 'near', zoom: 16, level: 0 },
        ground: { grid: 'ground', zoom: 14, level: 1 },
        coarse: { grid: 'coarse', zoom: 12, level: 2 },
      },
      meshes: {
        kinds: { near: 'cityflows-tiled-3d', far: 'cityflows-tiled-far' },
        near: ['surfaces'],
        far: ['farRoads'],
      },
      view: {
        zoom: 16,
        first: [shards[0]!.x * 64, shards[0]!.y * 64],
        cols: 128,
        rows: 64,
        origin: { x: corner.minX, z: corner.minY },
      },
      packs,
      join: {
        traffic: { path: 'traffic/t/', sha256: '', files: 2 },
        coarse: {
          path: 'join/coarse.golden.pmtiles',
          sha256: '',
          tiles: 1,
          levels: { 10: { errorM: 98.04 } },
        },
        placeNames: { path: 'join/place-names.golden.json.gz', sha256: '', names: 1 },
        trains: { path: 'trains/r/', sha256: '', files: 1 },
      },
    }),
  );
  files.set('current.json', text({ release: 'releases/golden.json' }));
  return { files, at: { x: corner.minX + 4000, z: corner.minY + 4000 } };
}

/** What a page reads of the golden release, as JSON (tiles and files by their bytes). */
export async function readGoldenRelease(source: SourceLike, at: { x: number; z: number }) {
  const m = (await source.json<{ near: Record<string, unknown> }>('3d-manifest.json'))!;
  const ground = (await source.json<{ tiles: Record<string, unknown> }>(
    'layers/ground/manifest.json',
  ))!;
  const opened = new Promise<void>((resolve) =>
    source.onChange(() => {
      if (Object.keys(m.near).length && Object.keys(ground.tiles).length) resolve();
    }),
  );
  source.want(at.x, at.z, 3000);
  await opened;
  const list = (b: Uint8Array) => Array.from(b);
  return text({
    manifest3d: m,
    ground,
    near: list(await source.bytes('3d/11_20.bin.gz')),
    other: list(await source.bytes('3d/74_20.bin.gz')),
    groundTile: list(await source.bytes('layers/ground/18-5.bin.gz')),
    coarseKeys: [...source.coarseKeys()].sort(),
    coarse: list(await source.coarseTile(10, 536, 346)),
    names: await source.placeNames(),
    traffic: await source.json('manifest.json'),
    core: list(await source.bytes('core.bin.gz')),
    trains: list(await source.bytes('trains/index.bin.gz')),
    credits: await source.credits(),
  });
}

/** TASK-736: line segments (a mesh's vertices in pairs) for `goldenMeshoptCases`. */
export const goldenWires = (): Geometry3d.MeshSource => ({
  ...mesh(9, 12, { color: 3 }),
  lines: true,
});

/**
 * TASK-736 (docs/decisions/2026-12-30-mesh-meshopt-index.md): the tiles of format 4, the stepped
 * cases above with their indices as meshoptimizer's (`setEncoder`, geometry3d.ts
 * `setMeshoptEncoder`, given its encoder, then unset), and a layer of line segments (an index
 * sequence).
 */
export function goldenMeshoptCases(
  lib: Pick<GoldenLib, 'geometry3d' | 'layers'>,
  setEncoder: typeof Geometry3d.setMeshoptEncoder,
  encoder: NonNullable<Parameters<typeof Geometry3d.setMeshoptEncoder>[0]>,
): Record<string, Uint8Array> {
  setEncoder(encoder);
  try {
    const steps = goldenStepsCases(lib);
    const wires = goldenWires();
    return {
      ...Object.fromEntries(
        Object.entries(steps).map(([k, v]) => [k.replace('Steps', 'Meshopt'), v]),
      ),
      linesMeshopt: lib.layers.encodeLayerTile(
        'golden',
        '3_4',
        ORIGIN,
        { meshes: { wires } },
        1 / 64,
      )!.bytes,
    };
  } finally {
    setEncoder(undefined);
  }
}
