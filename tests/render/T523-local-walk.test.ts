import { BufferGeometry, Mesh, type Object3D } from 'three';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { openFreiburg } from '../../bench/freiburg';
import { compile } from '../../src/network';
import { withRoundaboutIslands } from '../../src/render/islands';
import { paintedCity } from '../../src/render/road-paint';
import { forgetWalkGeometry, walkGeometry } from '../../src/render/walk-geometry';
import { cityHeights } from '../../src/render3d/heights';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { buildRail } from '../../src/render3d/rail';
import { limit } from '../timeouts';

/** Every buffer under `root`, by its path of names and child indices. */
function buffers(root: Object3D) {
  const out: [string, number[]][] = [];
  const visit = (o: Object3D, path: string) => {
    const geometry = (o as Mesh).geometry;
    if (geometry instanceof BufferGeometry)
      for (const [name, attribute] of Object.entries(geometry.attributes))
        out.push([`${path}:${name}`, Array.from(attribute.array as ArrayLike<number>)]);
    o.children.forEach((c, i) => visit(c, `${path}/${i}${c.name ? `:${c.name}` : ''}`));
  };
  visit(root, '');
  return out;
}

const open = async (id: 'freiburg' | 'luebeck') => {
  const project = id === 'freiburg' ? await openFreiburg() : await openBundled(id);
  const result = compile(project.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return { city: paintedCity(result.compiled), source: withRoundaboutIslands(project.city) };
};

// TASK-523: the 3D build's first frame no longer waits on the whole walk's shapes. The rail's
// passages take only those near the tracks: its heights and buffers are those it made with the
// whole walk's.
test.each(['freiburg', 'luebeck'] as const)(
  '%s: the rail with the walk near its tracks is the rail with the whole walk',
  async (id) => {
    const { city, source } = await open(id);
    forgetWalkGeometry(city);
    const local = buildRail(city, source, cityHeights(city, source));
    walkGeometry(city, source);
    const whole = buildRail(city, source, cityHeights(city, source));
    forgetWalkGeometry(city);
    expect(local.heights).toEqual(whole.heights);
    const a = buffers(local.group),
      b = buffers(whole.group);
    expect(a.map(([k]) => k)).toEqual(b.map(([k]) => k));
    for (let i = 0; i < a.length; i++) expect(a[i]![1], a[i]![0]).toEqual(b[i]![1]);
  },
  limit(240_000),
);

// TASK-523: the footbridge model takes the walk on and beside its ways only: its buffers are those
// it made with the whole walk's.
test.each(['freiburg', 'luebeck'] as const)(
  '%s: the footbridges with the walk near their ways are the footbridges with the whole walk',
  async (id) => {
    const { city, source } = await open(id);
    forgetWalkGeometry(city);
    const local = buildFootbridges(city, source, cityHeights(city, source));
    walkGeometry(city, source);
    const whole = buildFootbridges(city, source, cityHeights(city, source));
    forgetWalkGeometry(city);
    const a = buffers(local.group),
      b = buffers(whole.group);
    expect(a.map(([k]) => k)).toEqual(b.map(([k]) => k));
    expect(a.reduce((n, [, v]) => n + v.length, 0)).toBeGreaterThan(0);
    for (let i = 0; i < a.length; i++) expect(a[i]![1], a[i]![0]).toEqual(b[i]![1]);
    expect(local.opensGround).toBe(whole.opensGround);
  },
  limit(240_000),
);
