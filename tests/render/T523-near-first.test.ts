import { Matrix4, type BufferGeometry, type InstancedMesh } from 'three';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { openFreiburg } from '../../bench/freiburg';
import { compile } from '../../src/network';
import { focusAround, focusDetails } from '../../src/render/focus';
import { withRoundaboutIslands } from '../../src/render/islands';
import { paintedCity } from '../../src/render/road-paint';
import { placeDetails } from '../../src/render/street';
import { forgetWalkGeometry } from '../../src/render/walk-geometry';
import { cityHeights } from '../../src/render3d/heights';
import { buildStreet } from '../../src/render3d/street';
import { buildWalk, walkLinksIn } from '../../src/render3d/walk';
import { limit } from '../timeouts';

const open = async (id: 'freiburg' | 'luebeck') => {
  const project = id === 'freiburg' ? await openFreiburg() : await openBundled(id);
  const result = compile(project.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return {
    city: paintedCity(result.compiled),
    source: withRoundaboutIslands(project.city),
    raw: project.city,
  };
};

/** A geometry's triangles, each its nine coordinates as a key. */
const triangles = (g: BufferGeometry) => {
  const p = g.getAttribute('position').array;
  const out: string[] = [];
  for (let i = 0; i + 9 <= p.length; i += 9) out.push(Array.from(p.slice(i, i + 9)).join(','));
  return out;
};

// TASK-523 (Phase E): the 3D build's first frame draws the walk within `NEAR_HALF_M` of the focus's
// centre, and the whole walk replaces it after. Within that square the near walk is the whole one:
// every whole triangle there is drawn near, and the near walk draws nothing the whole one does not.
test.each(['freiburg', 'luebeck'] as const)(
  '%s: the near walk is the whole walk near the camera',
  async (id) => {
    const { city, source } = await open(id);
    const heights = cityHeights(city, source);
    forgetWalkGeometry(city);
    const whole = buildWalk(city, source, heights);
    const xs = city.walk.links.flatMap((l) => l.line.map((p) => p.x)).sort((a, b) => a - b);
    const ys = city.walk.links.flatMap((l) => l.line.map((p) => p.y)).sort((a, b) => a - b);
    const near = focusAround(
      { x: xs[xs.length >> 1]!, y: ys[ys.length >> 1]! },
      id === 'freiburg' ? 300 : 600,
    );
    const links = walkLinksIn(city, near);
    expect(links.length).toBeGreaterThan(0);
    expect(links.length).toBeLessThan(city.walk.links.length);
    const part = buildWalk(city, source, heights, [], links);
    const inside = (key: string) => {
      const v = key.split(',').map(Number);
      for (let i = 0; i < 9; i += 3)
        if (
          v[i]! < near.minX ||
          v[i]! > near.maxX ||
          v[i + 2]! < near.minY ||
          v[i + 2]! > near.maxY
        )
          return false;
      return true;
    };
    for (const kind of ['sidewalks', 'footways', 'steps'] as const) {
      const all = new Set(triangles(whole[kind]));
      const drawn = triangles(part[kind]);
      const nearSet = new Set(drawn);
      expect(
        drawn.filter((t) => !all.has(t)),
        kind,
      ).toEqual([]);
      expect(
        [...all].filter((t) => inside(t) && !nearSet.has(t)),
        kind,
      ).toEqual([]);
    }
    forgetWalkGeometry(city);
  },
  limit(240_000),
);

// TASK-523 (Phase E): the near trees and street furniture are the focus's placement within the
// near square (the same placement, kept nearer), built lamp for lamp as the whole focus's.
test(
  'freiburg: the near street furniture is the whole furniture near the camera',
  async () => {
    const { city, raw } = await open('freiburg');
    const heights = cityHeights(city, raw);
    const details = placeDetails(city, raw);
    const lamps = details.street.lamps;
    expect(lamps.length).toBeGreaterThan(10);
    const middle = lamps[lamps.length >> 1]!.pos;
    const near = focusAround(middle, 300);
    const kept = focusDetails(details, near);
    expect(kept.street.lamps.length).toBeGreaterThan(0);
    expect(kept.street.lamps.length).toBeLessThan(lamps.length);
    expect(kept.trees.trees.every((t) => details.trees.trees.includes(t))).toBe(true);
    // Without signs: their faces are drawn on a canvas, which the unit tests lack.
    const whole = buildStreet({ ...details.street, signs: [] }, city, heights);
    const part = buildStreet({ ...kept.street, signs: [] }, city, heights);
    const matrices = (mesh: InstancedMesh) =>
      Array.from({ length: mesh.count }, (_, i) => {
        const m = new Matrix4();
        mesh.getMatrixAt(i, m);
        return m.elements.join(',');
      });
    const heads = new Set(matrices(whole.heads));
    expect(matrices(part.heads).filter((m) => !heads.has(m))).toEqual([]);
    expect(part.lampLights).toEqual(
      whole.lampLights.filter((_, i) => kept.street.lamps.includes(lamps[i]!)),
    );
  },
  limit(240_000),
);
