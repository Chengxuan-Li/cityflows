import { expect, test } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { compileRail, railHeights } from '../../src/network/rail';
import type { CompiledCity } from '../../src/network';
import { cityGrades } from '../../src/render/grades';
import { trainTimetable, trainsAt } from '../../src/network/trains';
import { Trains3D } from '../../src/render3d/trains';
import { cityHeights } from '../../src/render3d/heights';
import { Graphics } from 'pixi.js';
import { drawTrains, pickTrain } from '../../src/render/layers/trains';

function fixture(tunnel = false) {
  const { city, node, road } = buildCity('Train grades', 1);
  road(node(-100, 30), node(1300, 30));
  city.rail = {
    nodes: {
      'rn:1': { id: 'rn:1', pos: { x: 0, y: 0 }, kind: 'plain', layer: 0 },
      'rn:2': { id: 'rn:2', pos: { x: 1200, y: 0 }, kind: 'plain', layer: 1 },
    },
    tracks: {
      'rt:1': {
        id: 'rt:1',
        from: 'rn:1',
        to: 'rn:2',
        line: [
          { x: 0, y: 0 },
          { x: 1200, y: 0 },
        ],
        kind: 'rail',
        layer: 1,
        // TASK-132: tags, not the layer, raise a track; the bridge ramps up from its ground end.
        ...(tunnel ? { tunnel: true } : { bridge: true }),
        preferredDirection: 'forward',
      },
    },
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  return { city, compiled: result.compiled, rail: result.compiled.rail! };
}
const heightsOf = (compiled: CompiledCity) => {
  const { roadGrades, nodeGrades } = cityGrades(compiled);
  return railHeights(compiled, roadGrades, nodeGrades);
};

test('T64 3D train bodies pitch with the rail ramp and tunnel bodies follow below-ground visibility', () => {
  const { city, compiled, rail } = fixture(),
    table = trainTimetable(rail);
  // TASK-132: the ramp is the bridge's first 125 m (5 m at 4%); catch the leading car on it.
  let time = table.departures[0]!.timeS;
  while ((trainsAt(rail, table, time)[0]?.cars[0]?.trackM ?? 0) < 40) time += 0.25;
  const trains = trainsAt(rail, table, time);
  const layer = new Trains3D(
    rail,
    cityHeights(compiled, city),
    heightsOf(compiled),
    table,
    city.drivingSide,
  );
  layer.update(trains, false, null);
  const matrix = new Matrix4();
  layer.pickMesh.getMatrixAt(0, matrix);
  const direction = new Vector3(1, 0, 0).transformDirection(matrix);
  expect(direction.y).toBeGreaterThan(0.001);
  expect(layer.pick(0).id).toBe(trains[0]!.id);
  // TASK-132: a tunnel's grade is read when the layer is built, so the tunnel is its own city.
  const tunnel = fixture(true),
    below = new Trains3D(
      tunnel.rail,
      cityHeights(tunnel.compiled, tunnel.city),
      heightsOf(tunnel.compiled),
      table,
      tunnel.city.drivingSide,
    );
  below.update(trains, false, null);
  expect(below.pickMesh.count).toBe(0);
  below.update(trains, true, null);
  expect(below.pickMesh.count).toBeGreaterThan(0);
});

test('T64 a train hidden below a bridge cannot intercept the bridge pick', () => {
  const { rail } = fixture(),
    table = trainTimetable(rail),
    trains = trainsAt(rail, table, table.departures[0]!.timeS + 15),
    p = trains[0]!.cars[0]!;
  expect(pickTrain(trains, p, 2, rail, 1)?.kind).toBe('train');
  expect(pickTrain(trains, p, 2, rail, 2)).toBeNull();
});

test('T64 instance capacity includes trains still in the city from earlier timetable cycles', () => {
  const { city, compiled } = fixture();
  city.rail = { nodes: {}, tracks: {}, platforms: {} };
  for (let i = 0; i <= 30; i++) {
    const id = `rn:${i}`;
    city.rail.nodes[id] = { id, pos: { x: i * 100, y: 0 }, kind: 'plain', layer: 0 };
    if (i) {
      const track = `rt:${i}`;
      city.rail.tracks[track] = {
        id: track,
        from: `rn:${i - 1}`,
        to: id,
        line: [
          { x: (i - 1) * 100, y: 0 },
          { x: i * 100, y: 0 },
        ],
        kind: 'rail',
        layer: 0,
        preferredDirection: 'forward',
        maxSpeedMps: 1,
      };
    }
  }
  const rail = compileRail(city)!,
    table = trainTimetable(rail),
    poses = trainsAt(rail, table, 3600),
    layer = new Trains3D(
      rail,
      cityHeights(compiled, city),
      heightsOf({ ...compiled, rail }),
      table,
      city.drivingSide,
    );
  layer.update(poses, false, null);
  expect(layer.pickMesh.count).toBeGreaterThan(32);
  expect(layer.pickMesh.count).toBeLessThanOrEqual(layer.pickMesh.instanceMatrix.count);
  const { far } = layer.variants[0]!;
  expect(far.count).toBe(layer.pickMesh.count);
  expect(far.count).toBeLessThanOrEqual(far.instanceMatrix.count);
});

test('T76 controlled service clocks grow the 3D batches without dropping actors and reset empty poses', () => {
  const { city, compiled, rail } = fixture(),
    table = trainTimetable(rail);
  const layer = new Trains3D(
    rail,
    cityHeights(compiled, city),
    heightsOf(compiled),
    table,
    city.drivingSide,
  );
  const pose = trainsAt(rail, table, table.departures[0]!.timeS + 20)[0]!;
  const variant = layer.variants[0]!,
    oldFar = variant.far;
  let disposed = 0;
  oldFar.addEventListener('dispose', () => disposed++);
  const actors = Array.from({ length: 20 }, (_, i) => ({ ...pose, id: `controlled:${i}` }));
  layer.update(actors, false, null);
  const count = actors.length * pose.cars.length;
  expect(layer.pickMesh.count).toBe(count);
  expect(variant.far.count).toBe(count);
  expect(variant.far.instanceMatrix.count).toBeGreaterThanOrEqual(count);
  expect(variant.body.instanceMatrix.count).toBeGreaterThanOrEqual(count);
  expect(layer.pick(count - 1).id).toBe('controlled:19');
  expect(disposed).toBe(1);
  expect(layer.group.children).toHaveLength(4);
  expect(layer.group.children).toContain(variant.far);
  expect(variant.far.geometry).toBe(oldFar.geometry);
  expect(variant.far.material).toBe(oldFar.material);
  layer.update([], false, null);
  expect(layer.pickMesh.count).toBe(0);
  expect(variant.far.count).toBe(0);
  layer.update([pose], false, null);
  expect(variant.far.count).toBe(pose.cars.length);
  expect(layer.pick(0).id).toBe(pose.id);
});

test('T64 2D trains skip poses left over from another city instead of throwing', () => {
  // A city switch in 3D left the hidden 2D view with the last city's trains; a selection then
  // redrew them on the new rail and threw every frame, freezing the 3D view.
  const { rail } = fixture(),
    table = trainTimetable(rail),
    trains = trainsAt(rail, table, table.departures[0]!.timeS + 15),
    car = trains[0]!.cars[0]!;
  const ground = new Graphics(),
    bridge = new Graphics(),
    layers = new Map([
      [0, ground],
      [1, bridge],
    ]);
  drawTrains(layers, rail, trains, null);
  expect(bridge.context.instructions.length).toBeGreaterThan(0);
  // The same train on a track this city lacks, and on a grade it has no layer for.
  const stale = [{ ...trains[0]!, cars: [{ ...car, track: rail.tracks.length + 5 }] }];
  expect(() => drawTrains(layers, rail, stale, stale[0]!.id)).not.toThrow();
  expect(bridge.context.instructions).toHaveLength(0);
  expect(() => drawTrains(new Map([[0, ground]]), rail, trains, null)).not.toThrow();
  expect(ground.context.instructions).toHaveLength(0);
  expect(pickTrain(stale, car, 2, rail)).toBeNull();
  ground.destroy();
  bridge.destroy();
});
