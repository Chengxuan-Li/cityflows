import { Matrix4, type BufferGeometry, type InstancedMesh, type Mesh } from 'three';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { openFreiburg } from '../../bench/freiburg';
import { compile } from '../../src/network';
import { focusAround, focusDetails } from '../../src/render/focus';
import { withRoundaboutIslands } from '../../src/render/islands';
import {
  labelCandidates,
  labelFonts,
  placeLabels,
  type Measure,
  type PlacedLabel,
} from '../../src/render/labels';
import { paintedCity } from '../../src/render/road-paint';
import { placeDetails } from '../../src/render/street';
import { forgetWalkGeometry } from '../../src/render/walk-geometry';
import { cityHeights } from '../../src/render3d/heights';
import { buildGeometry } from '../../src/render3d/geometry';
import { buildRail, railStructuresSteps } from '../../src/render3d/rail';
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

/** Every buffer geometry in `value`, by its path of keys (a build's result: objects, arrays, maps). */
function geometries(
  value: unknown,
  path = '',
  out: [string, BufferGeometry][] = [],
  seen = new Set<unknown>(),
) {
  if (!value || typeof value !== 'object' || seen.has(value)) return out;
  seen.add(value);
  if ((value as BufferGeometry).isBufferGeometry) {
    out.push([path, value as BufferGeometry]);
    return out;
  }
  if ((value as { isObject3D?: boolean }).isObject3D) {
    const geometry = (value as { geometry?: BufferGeometry }).geometry;
    if (geometry?.isBufferGeometry) out.push([path, geometry]);
    (value as { children: unknown[] }).children.forEach((c, i) =>
      geometries(c, `${path}/${i}`, out, seen),
    );
    return out;
  }
  if (value instanceof Map)
    for (const [k, v] of value) geometries(v, `${path}.${String(k)}`, out, seen);
  else if (Array.isArray(value)) value.forEach((v, i) => geometries(v, `${path}[${i}]`, out, seen));
  else for (const [k, v] of Object.entries(value)) geometries(v, `${path}.${k}`, out, seen);
  return out;
}

/** A geometry's triangles (through its index, if it has one), each its nine coordinates. */
const indexedTriangles = (g: BufferGeometry) => {
  const p = g.getAttribute('position');
  const index = g.getIndex();
  const count = index ? index.count : p.count;
  const at = (i: number) => (index ? index.getX(i) : i);
  const out: string[] = [];
  for (let i = 0; i + 3 <= count; i += 3) {
    const v: number[] = [];
    for (let k = 0; k < 3; k++) v.push(p.getX(at(i + k)), p.getY(at(i + k)), p.getZ(at(i + k)));
    out.push(v.join(','));
  }
  return out;
};

// TASK-523 (Phase E): the first frame's focus is the square within `NEAR_HALF_M` and the buildings'
// fade beyond it; the whole focus replaces it after. Inside the near square each part of the
// focus's geometry is the whole focus's: every whole triangle there is in the near build, and the
// near build has nothing the whole one does not.
test.each(['freiburg', 'luebeck'] as const)(
  '%s: the near focus geometry is the whole focus geometry near the camera',
  async (id) => {
    const { city, source } = await open(id);
    const heights = cityHeights(city, source);
    const xs = city.roads.map((r) => r.surface[0]!.x).sort((a, b) => a - b);
    const ys = city.roads.map((r) => r.surface[0]!.y).sort((a, b) => a - b);
    const centre = { x: xs[xs.length >> 1]!, y: ys[ys.length >> 1]! };
    const r = id === 'freiburg' ? 250 : 600;
    const near = focusAround(centre, r);
    const first = buildGeometry(
      city,
      source,
      true,
      undefined,
      focusAround(centre, r + 500),
      heights,
    );
    const whole = buildGeometry(city, source, true, undefined, focusAround(centre, 2000), heights);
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
    const a = new Map(geometries(first)),
      b = geometries(whole);
    expect(b.length).toBeGreaterThan(5);
    // The near build is the smaller one.
    expect(indexedTriangles(first.context.buildings).length).toBeLessThan(
      indexedTriangles(whole.context.buildings).length,
    );
    const report: Record<string, [number, number, number]> = {};
    for (const [path, geometry] of b) {
      const mine = a.get(path);
      const all = indexedTriangles(geometry);
      const drawn = mine ? indexedTriangles(mine) : [];
      const allSet = new Set(all),
        drawnSet = new Set(drawn);
      report[path] = [
        all.filter(inside).length,
        drawn.filter((t) => !allSet.has(t)).length,
        all.filter((t) => inside(t) && !drawnSet.has(t)).length,
      ];
    }
    // [whole triangles inside, near triangles not in the whole, whole inside not near]
    const wrong = Object.entries(report).filter(([, [, extra, missing]]) => extra || missing);
    expect(wrong, JSON.stringify(report)).toEqual([]);
  },
  limit(240_000),
);

// TASK-523 (Phase E): at the focus swap the labels near the camera stay as placed (`reserved`)
// and the others are laid out round them. Kept from a placement, the rest of it is what is placed
// round them: the kept labels and the new ones are that placement again, all but a few.
test(
  'labels kept from a placement leave the rest of it as it was',
  async () => {
    const { city, source } = await open('freiburg');
    const measure: Measure = (text, style) => {
      const advance = labelFonts[style].sizePx * 0.6;
      const glyphs = Array.from(text);
      return {
        glyphs,
        offsets: glyphs.map((_, i) => i * advance),
        widths: glyphs.map(() => advance),
        width: glyphs.length * advance,
        height: labelFonts[style].sizePx * 1.2,
      };
    };
    const candidates = labelCandidates(city, source);
    const key = (l: PlacedLabel) =>
      `${l.candidate.kind}/${l.candidate.text}/${l.glyphs.map((g) => `${g.x},${g.y}`).join(';')}`;
    for (const zoom of [2, 4]) {
      const all = placeLabels(candidates, zoom, measure);
      expect(all.length).toBeGreaterThan(10);
      const kept = all.filter((_, i) => i % 3 === 1);
      const rest = placeLabels(candidates, zoom, measure, undefined, kept);
      // No two of them overlap.
      const labels = [...kept, ...rest].map((l) => l.boxes ?? []);
      const apart = (a: number[], b: number[]) =>
        a[2]! <= b[0]! || b[2]! <= a[0]! || a[3]! <= b[1]! || b[3]! <= a[1]!;
      for (let i = 0; i < labels.length; i++)
        for (let j = i + 1; j < labels.length; j++)
          if (labels[i]!.some((a) => labels[j]!.some((b) => !apart(a, b))))
            expect.fail(`labels overlap at zoom ${zoom}`);
      // The rest is the placement's, but where a kept street name, laid out before its turn, keeps
      // the same name's next label within its repeat distance (the test reads anchor against
      // centre), and what then takes its place: a few percent.
      const placed = new Set([...kept, ...rest].map(key));
      const before = new Set(all.map(key));
      const changed =
        all.filter((l) => !placed.has(key(l))).length +
        rest.filter((l) => !before.has(key(l))).length;
      expect(changed).toBeLessThanOrEqual(Math.ceil(all.length / 20));
    }
  },
  limit(120_000),
);

// TASK-523 (Phase E): the whole walk built beside the finished scene takes the shapes a link at a
// time, none kept (`walkShapesEachSteps`): the same buffers as from the cached list.
test(
  'the streamed whole walk is the whole walk',
  async () => {
    const { city, source } = await open('freiburg');
    const heights = cityHeights(city, source);
    forgetWalkGeometry(city);
    const listed = buildWalk(city, source, heights);
    forgetWalkGeometry(city);
    const streamed = buildWalk(city, source, heights, [], undefined, true);
    forgetWalkGeometry(city);
    for (const key of ['sidewalks', 'footways', 'steps'] as const) {
      const a = listed[key].getAttribute('position').array;
      const b = streamed[key].getAttribute('position').array;
      expect(b.length).toBe(a.length);
      expect(b.length).toBeGreaterThan(0);
      expect(Array.from(b)).toEqual(Array.from(a));
    }
  },
  limit(120_000),
);

/** A geometry's triangles, each its corners' positions and colours as a key. */
const coloured = (g: BufferGeometry) => {
  const p = g.getAttribute('position').array;
  const c = g.getAttribute('color').array;
  const out: string[] = [];
  for (let i = 0; i + 9 <= p.length; i += 9)
    out.push(
      `${Array.from(p.slice(i, i + 9)).join(',')}|${Array.from(c.slice(i, i + 9)).join(',')}`,
    );
  return out;
};

// TASK-523 (Phase E): the first frame draws the rail's structures meeting the first focus, and the
// whole rail's replace them after (`railStructuresSteps`). Within that square they are the whole
// rail's: every whole triangle there is drawn, and nothing the whole rail does not draw.
// (Freiburg's: Lübeck and Sindelfingen have no rail structures.)
test(
  'freiburg: the near rail structures are the whole structures near the camera',
  async () => {
    const { city, source, raw } = await open('freiburg');
    const heights = cityHeights(city, raw);
    const whole = buildRail(city, source, heights);
    // Round the middle corner of the structures, so the square has some and leaves some out.
    const solid = (whole.group.getObjectByName('rail-structures') as Mesh).geometry;
    const corners = solid.getAttribute('position');
    const middle = corners.count >> 1;
    const near = focusAround({ x: corners.getX(middle), y: corners.getZ(middle) }, 600);
    const part = buildRail(city, source, heights, near);
    const later = railStructuresSteps(city, source, heights);
    let step = later.next();
    while (!step.done) step = later.next();
    // Whether a triangle's box meets the square (so may cover a pixel of it).
    const inside = (key: string) => {
      const v = key.split('|')[0]!.split(',').map(Number);
      const xs = [v[0]!, v[3]!, v[6]!],
        zs = [v[2]!, v[5]!, v[8]!];
      return (
        Math.max(...xs) >= near.minX &&
        Math.min(...xs) <= near.maxX &&
        Math.max(...zs) >= near.minY &&
        Math.min(...zs) <= near.maxY
      );
    };
    let kept = 0,
      all = 0;
    for (const name of ['rail-structures', 'rail-tubes']) {
      const of = (rail: typeof whole) =>
        coloured((rail.group.getObjectByName(name) as Mesh).geometry);
      const wholeSet = new Set(of(whole));
      const drawn = of(part);
      const nearSet = new Set(drawn);
      expect(
        drawn.filter((t) => !wholeSet.has(t)),
        name,
      ).toEqual([]);
      expect(
        [...wholeSet].filter((t) => inside(t) && !nearSet.has(t)),
        name,
      ).toEqual([]);
      // The rail made after is the whole rail's, triangle for triangle.
      const after = coloured(name === 'rail-structures' ? step.value!.solid : step.value!.tube);
      expect(after, name).toEqual(of(whole));
      kept += drawn.length;
      all += wholeSet.size;
    }
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(all);
  },
  limit(240_000),
);
