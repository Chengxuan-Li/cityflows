import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { BufferGeometry } from 'three';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../network';
import { focusSource, ownsFeature, rimFocus, rimSides, tileFocus, TILE_M } from '../render/focus';
import type { Focus } from '../render/focus';
import { smoothFacadeNormals } from './facade-normals';
import { FacadeSeams, seamCells } from './facade-seams';
import { buildGeometrySteps } from './geometry';
import { finish } from './steps';
import { TilePool } from './tile-pool';

/** Each vertex of `geometry` from `start` for `count`: position, normal and smoothed normal. */
function rows(geometry: BufferGeometry, start = 0, count?: number) {
  const p = geometry.getAttribute('position').array,
    n = geometry.getAttribute('normal').array,
    s = geometry.getAttribute('smoothNormal').array;
  const out: string[] = [];
  const end = start + (count ?? geometry.getAttribute('position').count);
  const f = (v: number) => v.toFixed(4);
  for (let v = start; v < end; v++)
    out.push(
      [p, n, s].map((a) => `${f(a[v * 3]!)},${f(a[v * 3 + 1]!)},${f(a[v * 3 + 2]!)}`).join(' '),
    );
  return out.sort();
}

test('TASK-523 a focus built a tile at a time, with its rim, draws the buildings of one built whole, their facades smoothed alike', () => {
  const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
    importerVersion: 'test',
  });
  if (!imported.ok) throw new Error('Import failed');
  const result = compile(imported.city);
  if (!result.ok) throw new Error('Compile failed');
  const city = result.compiled,
    source = imported.city;
  const xs = city.nodes.map((n) => n.pos.x),
    ys = city.nodes.map((n) => n.pos.y);
  const origin = {
    x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2) - TILE_M,
    y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2) - TILE_M,
  };
  const box = {
    minX: origin.x,
    minY: origin.y,
    maxX: origin.x + 2 * TILE_M,
    maxY: origin.y + 2 * TILE_M,
  };
  const whole: Focus = { ...box, centre: { x: origin.x + TILE_M, y: origin.y + TILE_M } };
  const all = finish(buildGeometrySteps(city, source, true, undefined, whole));
  const kinds = ['buildings', 'detailedBuildings'] as const;
  const pools = { buildings: new TilePool(), detailedBuildings: new TilePool() };
  const seams = {
    buildings: new FacadeSeams(pools.buildings),
    detailedBuildings: new FacadeSeams(pools.detailedBuildings),
  };
  const add = (key: string, focus: Focus) => {
    const built = finish(buildGeometrySteps(city, source, true, undefined, focus, undefined, true));
    const cells = seamCells(focusSource(source, focus).context?.features ?? [], (f) =>
      ownsFeature(focus, f),
    );
    for (const kind of kinds) {
      const part = built.context[kind];
      if (!part.getAttribute('position')?.count) continue;
      smoothFacadeNormals(part);
      pools[kind].add(key, part);
      seams[kind].add(key, (cell) => cells.has(cell));
    }
  };
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < 2; j++) {
      add(`${i},${j}`, tileFocus(origin, i, j));
      if (rimSides(origin, i, j, box)) add(`rim:${i},${j}`, rimFocus(origin, i, j, box));
    }
  for (const kind of kinds) {
    smoothFacadeNormals(all.context[kind]);
    const expected = rows(all.context[kind]);
    const pool = pools[kind];
    const actual = [...pool.keys()]
      .flatMap((key) => rows(pool.geometry, pool.run(key)!.start, pool.run(key)!.count))
      .sort();
    const strip = (r: string) => r.split(' ').slice(0, 2).join(' ');
    /** The rows of `a` not in `b` (as many times as they are not). */
    const missing = (a: string[], b: string[]) => {
      const counts = new Map<string, number>();
      for (const r of b) counts.set(r, (counts.get(r) ?? 0) + 1);
      return a.filter((r) => {
        const c = counts.get(r) ?? 0;
        if (c) counts.set(r, c - 1);
        return !c;
      });
    };
    const shapes = {
      lost: missing(expected.map(strip), actual.map(strip)),
      extra: missing(actual.map(strip), expected.map(strip)),
    };
    const smoothed = missing(expected, actual);
    console.info(kind, {
      vertices: expected.length,
      seams: seams[kind].size,
      lost: shapes.lost.length,
      extra: shapes.extra.length,
      smoothedApart: smoothed.length,
      sample: smoothed.slice(0, 3),
    });
    expect(shapes.lost.slice(0, 5)).toEqual([]);
    expect(shapes.extra.slice(0, 5)).toEqual([]);
    expect(smoothed.slice(0, 5)).toEqual([]);
  }
});
