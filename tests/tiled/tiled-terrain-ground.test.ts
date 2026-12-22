import { BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { pointInPolygon } from '../../src/geo/polyline';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { withAllotmentAreas } from '../../src/render/allotments';
import { mapPalettes } from '../../src/render/style';
import { buildTerrainGround } from '../../src/render3d/context';
import { cityHeights } from '../../src/render3d/heights';
import type { ContextFeature } from '../../src/schema';
import type { RailNode, RailTrack } from '../../src/schema/rail';
import {
  builders,
  earthworksTile,
  groundFeaturesNear,
  terrainGround,
  terrainGroundTile,
} from '../../src/tiled/layers/ground/build';
import { railOf } from '../../src/tiled/layers/transit/prepare';
import type { LayerBuildContext } from '../../src/tiled/layers/types';

// Tiled region, step 3: the terrain's ground made a tile at a time (the ground areas within 22 m,
// the rail cuttings opened once for the place) reproduces the app's whole ground at its seams.
// A railway descends in a cutting into a hillside (render3d/rail.test.ts `portalCity`), under
// fields, a meadow and a wood whose soft edges blend across the tiles' edges; tiles of 200 m.

const TILE = 200;

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const features: ContextFeature[] = [
  { kind: 'area', class: 'landuse', sub: 'meadow', rings: [square(-480, -180, -95, 170)] },
  { kind: 'area', class: 'landuse', sub: 'farmland', rings: [square(-95, -190, 230, 35)] },
  { kind: 'area', class: 'landuse', sub: 'farmland', rings: [square(-95, 35, 230, 190)] },
  {
    kind: 'area',
    class: 'landuse',
    sub: 'forest',
    rings: [
      [
        { x: 230, y: -190 },
        { x: 480, y: -150 },
        { x: 470, y: 185 },
        { x: 215, y: 190 },
        { x: 204, y: 3 },
      ],
    ],
  },
  { kind: 'area', class: 'water', rings: [square(300, -60, 360, -10)] },
];

function context(): LayerBuildContext {
  const { city } = buildCity('Portal', 1);
  // A hillside rising 6% east to a portal at x = 0, 12 m up, and 50% over the tunnel; the model
  // holds the railway's cutting (floor 0 m, 10 m wide, sides 1:1) to 10 m short of the portal.
  const ground = (x: number, y: number) => {
    const natural = x > 0 ? Math.min(40, 12 + 0.5 * x) : Math.max(0, (x + 200) * 0.06) + 0.004 * y;
    return x <= -10 ? Math.min(natural, Math.max(0, Math.abs(y) - 5)) : natural;
  };
  const cols = 101,
    rows = 41,
    bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round(ground(-500 + c * 10, -200 + r * 10) * 10), (r * cols + c) * 2);
  city.terrain = {
    source: 'Test elevations',
    originM: { x: -500, y: -200 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
  city.context = { features };
  const node = (id: string, x: number): RailNode => ({
    id,
    pos: { x, y: 0 },
    kind: 'plain',
    layer: 0,
  });
  const track = (id: string, from: RailNode, to: RailNode, tunnel = false): RailTrack => ({
    id,
    from: from.id,
    to: to.id,
    line: [from.pos, to.pos],
    kind: 'rail',
    layer: tunnel ? -1 : 0,
    ...(tunnel && { tunnel }),
  });
  const [a, b, c] = [node('rn:1', -400), node('rn:2', 0), node('rn:3', 300)];
  city.rail = {
    nodes: { 'rn:1': a, 'rn:2': b, 'rn:3': c },
    tracks: { 'rt:1': track('rt:1', a, b), 'rt:2': track('rt:2', b, c, true) },
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const painted = paintedCity(compiled);
  return {
    place: 'portal',
    compiled,
    source: city,
    painted,
    heights: cityHeights(painted, city),
    origin: { x: -600, y: -395 },
    cols: 2400 / 500,
    rows: 1600 / 500,
    tileM: 500,
    farM: TILE,
    palette: mapPalettes.light,
  };
}

const ctx = context();

/** The triangles of a geometry (non-indexed or indexed) with each corner's attributes. */
function triangles(geometry: BufferGeometry) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = g.getAttribute('position'),
    n = g.getAttribute('normal'),
    c = g.getAttribute('color'),
    s = g.getAttribute('surfaceIndex'),
    e = g.getAttribute('coverEdge');
  return Array.from({ length: p.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => {
      const v = 3 * t + k;
      return {
        x: p.getX(v),
        h: p.getY(v),
        y: p.getZ(v),
        n: [n.getX(v), n.getY(v), n.getZ(v)],
        c: [c.getX(v), c.getY(v), c.getZ(v)],
        s: s.getX(v),
        e: e ? e.getX(v) : 0,
      };
    }),
  );
}
type Corner = ReturnType<typeof triangles>[number][number];

const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));

/** What the ground (its parts no band covers: `coverEdge` 0) has at (x, y), and the bands over it:
 * the height, normal, colour and surface interpolated in the triangle holding the point. */
function at(tris: Corner[][], x: number, y: number) {
  const lerp = (t: Corner[], f: (c: Corner) => number) => {
    const [a, b, c] = t as [Corner, Corner, Corner];
    const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    const u = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / det;
    const w = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / det;
    return f(a) * (1 - u - w) + f(b) * u + f(c) * w;
  };
  const holding = tris.filter((t) => {
    const [a, b, c] = t as [Corner, Corner, Corner];
    if (Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) < 1e-9) return false;
    const ring = t.map(({ x, y }) => ({ x, y }));
    return pointInPolygon({ x, y }, [...ring, ring[0]!]);
  });
  const ground = holding.filter((t) => t.every((c) => c.e === 0));
  const bands = holding.filter((t) => t.some((c) => c.e !== 0));
  if (!ground.length) return null;
  const t = ground[0]!;
  return {
    h: lerp(t, (c) => c.h),
    n: unit([0, 1, 2].map((k) => lerp(t, (c) => c.n[k]!))),
    c: [0, 1, 2].map((k) => lerp(t, (c) => c.c[k]!)),
    s: Math.round(lerp(t, (c) => c.s)),
    bands: bands.length,
    edge: bands.length ? lerp(bands[0]!, (c) => c.e) : 0,
  };
}

describe('tiled region: the terrain ground by tile', () => {
  const whole = terrainGround(ctx);
  const wholeTris = triangles(whole);
  const tiles = new Map<string, Corner[][]>();
  for (let r = 0; r < 1600 / TILE; r++)
    for (let c = 0; c < 2400 / TILE; c++) {
      const tile = terrainGroundTile(ctx, ctx.origin.x + c * TILE, ctx.origin.y + r * TILE, TILE);
      if (tile) tiles.set(`${c}-${r}`, triangles(tile));
    }
  const tileAt = (x: number, y: number) =>
    tiles.get(`${Math.floor((x - ctx.origin.x) / TILE)}-${Math.floor((y - ctx.origin.y) / TILE)}`)!;

  it('takes the ground areas within 22 m of a tile, whole and in order', () => {
    const near = groundFeaturesNear(ctx, { minX: -200, minY: -400, maxX: 0, maxY: -200 });
    // The meadow (to y = -180) and the fields (to -190) but not the wood (from x = 204, -190).
    expect(near).toEqual([features[0], features[1]]);
    expect(groundFeaturesNear(ctx, { minX: 0, minY: -400, maxX: 200, maxY: -212 })).toEqual([
      features[1],
      features[3],
    ]);
  });

  it('gives the whole ground at every point, its bands and its open cutting', () => {
    let points = 0,
      banded = 0,
      worstH = 0,
      worstN = 0,
      worstC = 0,
      faded = 0,
      worstE = 0,
      outer = 0,
      leaning = 0,
      tinted = 0;
    for (let k = 0; k < 3000; k++) {
      // Spread over the ground, many near the seams (x = -600 + 200 k, y = -395 + 200 k), never on one.
      const x = -495 + ((k * 7919) % 990) + (k % 7) * 0.13,
        y = -295 + ((k * 104729) % 590) + (k % 5) * 0.17;
      const sx = k % 4 === 0 ? Math.round(x / TILE) * TILE + ((k % 9) - 4) * 0.7 + 0.31 : x;
      const sy =
        k % 4 === 1 ? Math.round((y - 5) / TILE) * TILE + 5 + ((k % 11) - 5) * 0.7 + 0.29 : y;
      const want = at(wholeTris, sx, sy),
        got = at(tileAt(sx, sy), sx, sy);
      expect(got === null).toBe(want === null);
      if (!want || !got) continue;
      points++;
      worstH = Math.max(worstH, Math.abs(got.h - want.h));
      // The ground's normals are its vertices' (area-weighted over the triangles round them,
      // and interpolated across each): beside a flat stretch whose merged triangles
      // (terrain.ts `mergeGroundPlanes`) run on outside the tile in the whole, they lean a
      // little otherwise (here mostly under a degree; the sharpest crease, up to 18 degrees).
      const turned = 1 - got.n.reduce((s, v, i) => s + v * want.n[i]!, 0);
      worstN = Math.max(worstN, turned);
      if (turned > 1e-4) leaning++;
      // Steep open ground turns to wooded bank by its vertices' normals (context.ts): where they
      // lean otherwise, so does its tint.
      const tint = Math.max(...got.c.map((v, i) => Math.abs(v - want.c[i]!)));
      worstC = Math.max(worstC, tint);
      if (tint > 1e-4) tinted++;
      expect(got.s).toBe(want.s);
      // A point a hair inside a band's outer edge may fall outside it in another triangulation.
      if (got.bands !== want.bands) {
        outer++;
        continue;
      }
      if (want.bands) {
        banded++;
        // The band's fade is interpolated over the ground's triangles: where a flat stretch's
        // merged triangles (terrain.ts `mergeGroundPlanes`) are split otherwise (a tile merges
        // what lies in it), it differs a little.
        const d = Math.abs(got.edge - want.edge);
        if (d > 1e-3) faded++;
        worstE = Math.max(worstE, d);
      }
    }
    expect(points).toBeGreaterThan(2500);
    expect(banded).toBeGreaterThan(50);
    expect(outer).toBeLessThan(5);
    expect(faded / banded).toBeLessThan(0.2);
    expect(worstE).toBeLessThan(0.35);
    expect(worstH).toBeLessThan(1e-3);
    expect(leaning / points).toBeLessThan(0.25);
    expect(worstN).toBeLessThan(0.05);
    expect(tinted / points).toBeLessThan(0.03);
    expect(worstC).toBeLessThan(0.25);
    // The cutting is open in its tiles (the rail's floor and sides fill it); the ground beside it
    // and before it is there.
    for (const [x, y] of [
      [-150, 0],
      [-50, 0],
      [-2, 0],
    ] as const)
      expect(at(tileAt(x, y), x, y)).toBeNull();
    expect(at(tileAt(-250, 0), -250, 0)).not.toBeNull();
    expect(at(tileAt(-50, 30), -50, 30)).not.toBeNull();
    expect(railOf(ctx).openedGround.length).toBeGreaterThan(0);
  });

  it('meets without a gap across the seams', () => {
    /** A tile's ground along the line `axis` (x or y) = `v`: its triangles' edges on it, as
     * (along, height) pairs. */
    const onLine = (tris: Corner[][], axis: 'x' | 'y', v: number) => {
      const other = axis === 'x' ? 'y' : 'x';
      const edges: [number, number, number, number][] = [];
      for (const t of tris) {
        if (t.some((c) => c.e !== 0)) continue;
        for (let k = 0; k < 3; k++) {
          const a = t[k]!,
            b = t[(k + 1) % 3]!;
          if (Math.abs(a[axis] - v) < 1e-6 && Math.abs(b[axis] - v) < 1e-6)
            edges.push([a[other], a.h, b[other], b.h]);
        }
      }
      return edges;
    };
    /** The worst height gap of `from`'s points against `to`'s edges, and the points `to` misses
     * where it has ground beside the seam (`ground`: not where its side is open, as at the
     * cutting's end on the line). */
    const gap = (
      from: ReturnType<typeof onLine>,
      to: ReturnType<typeof onLine>,
      ground: (u: number) => boolean,
    ) => {
      let worst = 0,
        missed = 0;
      for (const [u, h] of from.flatMap(
        ([u0, h0, u1, h1]) =>
          [
            [u0, h0],
            [u1, h1],
          ] as const,
      )) {
        const edge = to.find(
          ([a, , b]) => u >= Math.min(a, b) - 1e-4 && u <= Math.max(a, b) + 1e-4,
        );
        if (!edge) {
          if (ground(u)) missed++;
          continue;
        }
        const [a, ha, b, hb] = edge;
        const t = b === a ? 0 : (u - a) / (b - a);
        worst = Math.max(worst, Math.abs(ha + (hb - ha) * t - h));
      }
      return { worst, missed };
    };
    let seams = 0;
    for (const [key, tris] of tiles) {
      const [c, r] = key.split('-').map(Number) as [number, number];
      for (const [next, axis, v] of [
        [tiles.get(`${c + 1}-${r}`), 'x', ctx.origin.x + (c + 1) * TILE],
        [tiles.get(`${c}-${r + 1}`), 'y', ctx.origin.y + (r + 1) * TILE],
      ] as const) {
        if (!next) continue;
        const a = onLine(tris, axis, v),
          b = onLine(next, axis, v);
        expect(a.length).toBeGreaterThan(0);
        /** Whether a tile has ground `d` m off the seam at `u` along it. */
        const side = (t: Corner[][], d: number) => (u: number) =>
          axis === 'x' ? !!at(t, v + d, u) : !!at(t, u, v + d);
        const ab = gap(a, b, side(next, 0.05)),
          ba = gap(b, a, side(tris, -0.05));
        expect([ab.missed, ba.missed]).toEqual([0, 0]);
        expect(Math.max(ab.worst, ba.worst)).toBeLessThan(1e-3);
        seams++;
      }
    }
    expect(seams).toBeGreaterThan(10);
    // Their light: the normals a hair either side of a seam (on the terrain's grid, away from the
    // cutting's open end) are the same (`edgeNormals`), and near the whole's.
    let jump = 0,
      off = 0,
      n = 0;
    for (let k = 0; k < 2000; k++) {
      const vertical = k % 2 === 0;
      const seam = vertical ? -600 + 200 * (1 + (k % 5)) : -395 + 200 * (1 + (k % 2));
      const u = vertical ? -195 + ((k * 7919) % 390) + 0.37 : -495 + ((k * 7919) % 990) + 0.37;
      const [x0, y0, x1, y1] = vertical
        ? [seam - 0.02, u, seam + 0.02, u]
        : [u, seam - 0.02, u, seam + 0.02];
      if (Math.abs(y0) < 15 && x0 > -200 && x0 < 10) continue;
      const a = at(tileAt(x0, y0), x0, y0),
        b = at(tileAt(x1, y1), x1, y1),
        w = at(wholeTris, x1, y1);
      if (!a || !b || !w) continue;
      n++;
      jump = Math.max(jump, 1 - a.n.reduce((s, v, i) => s + v * b.n[i]!, 0));
      off = Math.max(off, 1 - b.n.reduce((s, v, i) => s + v * w.n[i]!, 0));
    }
    expect(n).toBeGreaterThan(1500);
    expect(jump).toBeLessThan(1e-5);
    expect(off).toBeLessThan(0.03);
  });

  it('paints the earthworks in the tiles as the scene paints them whole', () => {
    const slopes = railOf(ctx).earthworks;
    expect(slopes).toBeDefined();
    let tileArea = 0;
    const area = (g: BufferGeometry) => {
      const p = (g.index ? g.toNonIndexed() : g).getAttribute('position');
      let sum = 0;
      for (let i = 0; i < p.count; i += 3) {
        const ux = p.getX(i + 1) - p.getX(i),
          uy = p.getY(i + 1) - p.getY(i),
          uz = p.getZ(i + 1) - p.getZ(i),
          vx = p.getX(i + 2) - p.getX(i),
          vy = p.getY(i + 2) - p.getY(i),
          vz = p.getZ(i + 2) - p.getZ(i);
        sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      }
      return sum;
    };
    for (let r = 0; r < 1600 / TILE; r++)
      for (let c = 0; c < 2400 / TILE; c++) {
        const tile = earthworksTile(ctx, ctx.origin.x + c * TILE, ctx.origin.y + r * TILE, TILE);
        if (tile) tileArea += area(tile);
      }
    expect(tileArea).toBeGreaterThan(100);
    // Its ground and the bands over it, as the whole painted (scene.ts `paintEarthworks`).
    const painted = buildTerrainGround(
      slopes!,
      withAllotmentAreas(features, ctx.source),
      ctx.palette,
      false,
    ).opaque;
    expect(tileArea / area(painted)).toBeCloseTo(1, 4);
    // The builder's tiles carry both meshes.
    const builder = builders.find((b) => b.name === 'ground')!;
    const keys = new Set<string>();
    for (let r = 0; r < 1600 / TILE; r++)
      for (let c = 0; c < 2400 / TILE; c++)
        for (const name of Object.keys(builder.tile(ctx, c, r)?.meshes ?? {})) keys.add(name);
    expect([...keys].sort()).toEqual(['earthworks', 'terrain']);
  });
});
