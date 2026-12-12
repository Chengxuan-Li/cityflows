import { expect, test } from 'vitest';
import { InstancedMesh, Mesh, PerspectiveCamera } from 'three';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import type { RailTrack } from '../schema/rail';
import { cityHeights } from './heights';
import { buildRail } from './rail';
import { trackLod, TrackDetail3D } from './track-detail';
import { crossingRampM, railTopM, trackRise } from './track-rise';

/** One straight track from x = -200 to 200 along y = 0, crossing a road along x = 0 at grade. */
function line(track: Partial<RailTrack>) {
  const { city, node, road } = buildCity('Track detail', 1);
  road(node(0, -60), node(0, 60));
  city.rail = {
    nodes: {
      'rn:1': { id: 'rn:1', pos: { x: -200, y: 0 }, kind: 'plain', layer: 0 },
      'rn:2': { id: 'rn:2', pos: { x: 200, y: 0 }, kind: 'plain', layer: 0 },
    },
    tracks: {
      'rt:1': {
        id: 'rt:1',
        from: 'rn:1',
        to: 'rn:2',
        line: [
          { x: -200, y: 0 },
          { x: 200, y: 0 },
        ],
        kind: 'rail',
        layer: 0,
        ...track,
      },
    },
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const heights = cityHeights(compiled, city);
  const rail = buildRail(compiled, city, heights);
  return { city, compiled, heights, rail, rise: trackRise(compiled, rail.heights!) };
}

/** The detail around (x, 0), built as a camera 30 m above it sees it. */
function detailAt(setup: ReturnType<typeof line>, x: number) {
  const detail = new TrackDetail3D(setup.compiled, setup.heights, setup.rail.heights!, setup.rise);
  const camera = new PerspectiveCamera();
  camera.position.set(x, 30, 0);
  while (detail.update(camera, Infinity));
  const meshes: Mesh[] = [],
    sleepers: InstancedMesh[] = [];
  detail.group.traverse((o) => {
    if (o instanceof InstancedMesh) sleepers.push(o);
    else if (o instanceof Mesh && o.visible) meshes.push(o);
  });
  return { detail, meshes, sleepers };
}

test('a track rises to its kind of rail top and dips flush across a road at grade', () => {
  const heavy = line({}).rise;
  expect(heavy(0, 0)).toBeCloseTo(railTopM.rail, 6);
  expect(heavy(0, 200)).toBeCloseTo(railTopM.crossing, 6);
  // The dip eases over the ramp beyond the road's edge (1.5 m to a side, found to the metre, and a 0.5 m margin).
  expect(heavy(0, 200 + 3 + crossingRampM.rail)).toBeCloseTo(railTopM.rail, 6);
  const mid = heavy(0, 200 + 3 + crossingRampM.rail / 2);
  expect(mid).toBeGreaterThan(railTopM.crossing);
  expect(mid).toBeLessThan(railTopM.rail);
  for (let s = 150; s < 250; s += 0.5)
    expect(Math.abs(heavy(0, s + 0.5) - heavy(0, s))).toBeLessThan(0.02);
  const grass = line({ kind: 'tram', form: 'grass' }).rise;
  expect(grass(0, 0)).toBeCloseTo(railTopM.tramBed, 6);
  expect(grass(0, 200)).toBeCloseTo(railTopM.crossing, 6);
  expect(line({ kind: 'tram', form: 'embedded' }).rise(0, 0)).toBeCloseTo(railTopM.tramStreet, 6);
});

test('heavy rail near the camera: ballast, sleepers and rails whose top the trains run on', () => {
  const setup = line({});
  const { detail, meshes, sleepers } = detailAt(setup, -150);
  expect(detail.counts().built).toBeGreaterThan(0);
  const p = meshes[0]!.geometry.getAttribute('position');
  let top = -Infinity,
    wide = 0;
  for (let i = 0; i < p.count; i++)
    if (p.getX(i) > -180 && p.getX(i) < -120) {
      top = Math.max(top, p.getY(i));
      wide = Math.max(wide, Math.abs(p.getZ(i)));
    }
  // The rails' running surface at the trains' wheel height; the ballast's toe 2 m out.
  expect(top).toBeCloseTo(railTopM.rail, 3);
  expect(wide).toBeCloseTo(2, 3);
  // Sleepers every 0.6 m within the sleeper range, none across the road.
  const shown = sleepers.filter((s) => s.visible);
  const count = shown.reduce((n, s) => n + s.count, 0);
  expect(count).toBeGreaterThan(100 / 0.6);
  expect(count).toBeLessThan((trackLod.rangeM + trackLod.chunkM) / 0.6);
  // Far away nothing is shown: the paint is all there is.
  const far = new PerspectiveCamera();
  far.position.set(0, 2000, 0);
  detail.update(far);
  expect(detail.counts().shown).toBe(0);
  expect(detail.radius.value).toBe(trackLod.sleeperRangeM);
});

test("a tram's grass bed is a mesh of its own, and its rails stand 0.17 m up", () => {
  const setup = line({ kind: 'tram', form: 'grass' });
  const bed = setup.rail.grassBed;
  expect(bed.parent).toBe(setup.rail.group);
  expect(bed.geometry.getAttribute('position').count).toBeGreaterThan(0);
  const { meshes, sleepers } = detailAt(setup, -150);
  expect(sleepers.reduce((n, s) => n + s.count, 0)).toBe(0);
  const p = meshes[0]!.geometry.getAttribute('position');
  let top = -Infinity;
  for (let i = 0; i < p.count; i++)
    if (p.getX(i) > -180 && p.getX(i) < -120) top = Math.max(top, p.getY(i));
  expect(top).toBeCloseTo(railTopM.tramBed, 3);
  // The paint's tram rails give way to the detail near the camera; the bed stays.
  const replaced = setup.rail.paint.geometry.getAttribute('replaced');
  expect(Array.from(replaced.array as Float32Array).some((v) => v === 1)).toBe(true);
});
