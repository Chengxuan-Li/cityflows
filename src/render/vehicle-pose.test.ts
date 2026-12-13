import { expect, it, vi } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import { compile } from '../network';
import {
  advanceAlong,
  distanceAlong,
  laneChangePose,
  VehiclePoses,
  type PresentationSnapshot,
} from './vehicle-pose';

it('TASK-523: a pose read into one object is the composed pose to the bit', () => {
  const b = buildCity('Poses', 523);
  const a = b.node(0, 0),
    m = b.node(180, 20),
    e = b.node(260, 200);
  b.road(a, m, { lanes: 3 });
  b.road(m, e, { lanes: 2 });
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const lanes = city.lanes.map((_, i) => i).concat(city.movements.map((_, i) => -i - 1));
  const count = lanes.length * 4;
  const lane = new Int32Array(count),
    x = new Float32Array(count),
    y = new Float32Array(count),
    heading = new Float32Array(count),
    speed = new Float32Array(count),
    lateralM = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const l = lanes[i % lanes.length]!;
    const segment = l >= 0 ? city.lanes[l]! : city.movements[-l - 1]!;
    const at = (segment.lengthM * ((i * 37) % 100)) / 99;
    const p = pointAtDistance(segment.polyline, segment.cumulative, at);
    lane[i] = l;
    x[i] = p.x;
    y[i] = p.y;
    heading[i] = headingAtDistance(segment.polyline, segment.cumulative, at);
    speed[i] = (i % 7) * 3.1;
    lateralM[i] = l >= 0 && i % 3 === 0 ? (i % 2 ? 1.7 : -2.3) : 0;
  }
  const snapshot = {
    timeS: 10,
    count,
    id: Uint32Array.from({ length: count }, (_, i) => i),
    x,
    y,
    heading,
    speed,
    lateralM,
    lane,
    state: new Uint8Array(count).fill(1),
    vclass: new Uint8Array(count),
    fade: new Float32Array(count).fill(1),
  } as PresentationSnapshot;
  const poses = new VehiclePoses();
  poses.setGeometry(city, 2);
  poses.update(snapshot);
  const out = { x: 0, y: 0, heading: 0 };
  for (const elapsed of [0, 0.05, 0.4, 1.3, 2, 7, 60])
    for (let i = 0; i < count; i++) {
      const l = lane[i]!;
      const segment = l >= 0 ? city.lanes[l]! : city.movements[-l - 1]!;
      let width = 0;
      if (l >= 0 && lateralM[i] !== 0) {
        const target = city.lanes[l]!;
        const source = city.lanes[lateralM[i]! > 0 ? target.right : target.left];
        width = ((source ?? target).widthM + target.widthM) / 2;
      }
      const pose =
        elapsed > 0
          ? advanceAlong(segment, distanceAlong(segment, x[i]!, y[i]!), speed[i]!, elapsed)
          : { x: x[i]!, y: y[i]!, heading: heading[i]! };
      const { lateral, yaw } = laneChangePose(lateralM[i]!, width, 2, elapsed);
      const expected = {
        x: pose.x - Math.sin(pose.heading) * lateral,
        y: pose.y + Math.cos(pose.heading) * lateral,
        heading: pose.heading + yaw,
      };
      expect(poses.at(i, elapsed, out)).toStrictEqual(expected);
      expect(poses.at(i, elapsed)).toStrictEqual(expected);
    }
});

it('TASK-523: a new snapshot corrects a car without a jump, blended in over blendMs', () => {
  const b = buildCity('Blend', 523);
  b.road(b.node(0, 0), b.node(400, 0), { lanes: 1 });
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const lane = city.lanes[0]!;
  const one = (timeS: number, along: number, speed: number) => {
    const p = pointAtDistance(lane.polyline, lane.cumulative, along);
    return {
      timeS,
      count: 1,
      id: Uint32Array.of(7),
      x: Float32Array.of(p.x),
      y: Float32Array.of(p.y),
      heading: Float32Array.of(headingAtDistance(lane.polyline, lane.cumulative, along)),
      speed: Float32Array.of(speed),
      lateralM: Float32Array.of(0),
      lane: Int32Array.of(0),
      state: Uint8Array.of(1),
      vclass: Uint8Array.of(0),
      fade: Float32Array.of(1),
    } as PresentationSnapshot;
  };
  let now = 1000;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const poses = new VehiclePoses();
    poses.setGeometry(city, 2);
    poses.update(one(0, 100, 10));
    // Drawn 0.5 s on at 10 m/s: 105 m. The next snapshot says the car braked: at 103 m.
    const drawn = { ...poses.at(0, 0.5) };
    const lane0 = city.lanes[0]!;
    expect(distanceAlong(lane0, drawn.x, drawn.y)).toBeCloseTo(105, 3);
    poses.update(one(0.5, 103, 2));
    const after = poses.at(0, 0);
    expect(after.x).toBeCloseTo(drawn.x, 3);
    expect(after.y).toBeCloseTo(drawn.y, 3);
    now += VehiclePoses.blendMs / 2;
    expect(distanceAlong(lane0, poses.at(0, 0).x, poses.at(0, 0).y)).toBeCloseTo(104, 3);
    now += VehiclePoses.blendMs;
    expect(distanceAlong(lane0, poses.at(0, 0).x, poses.at(0, 0).y)).toBeCloseTo(103, 3);
  } finally {
    clock.mockRestore();
  }
});

it('TASK-523: only the cars drawn in the latest frame glide on; the rest start at their snapshot pose', () => {
  const b = buildCity('Culled glide', 523);
  b.road(b.node(0, 0), b.node(400, 0), { lanes: 1 });
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const lane = city.lanes[0]!;
  // Three cars, 100 m apart, at 10 m/s; the next snapshot has each 2 m short of the first's guess.
  const three = (timeS: number, shiftM: number) => {
    const along = [50, 150, 250].map((a) => a + shiftM);
    return {
      timeS,
      count: 3,
      id: Uint32Array.of(4, 5, 6),
      x: Float32Array.from(along, (a) => pointAtDistance(lane.polyline, lane.cumulative, a).x),
      y: Float32Array.from(along, (a) => pointAtDistance(lane.polyline, lane.cumulative, a).y),
      heading: Float32Array.from(along, (a) =>
        headingAtDistance(lane.polyline, lane.cumulative, a),
      ),
      speed: new Float32Array(3).fill(10),
      lateralM: new Float32Array(3),
      lane: new Int32Array(3),
      state: new Uint8Array(3).fill(1),
      vclass: new Uint8Array(3),
      fade: new Float32Array(3).fill(1),
    } as PresentationSnapshot;
  };
  const poses = new VehiclePoses();
  poses.setGeometry(city, 2);
  poses.update(three(0, 0));
  // Frame 1 draws cars 4 and 5; frame 2 (the latest) only car 4.
  poses.beginFrame(0.3);
  poses.at(0, 0.3);
  poses.at(1, 0.3);
  poses.beginFrame(0.5);
  const drawn = { ...poses.at(0, 0.5) };
  poses.update(three(0.5, 3));
  const along = (p: { x: number; y: number }) => distanceAlong(lane, p.x, p.y);
  poses.beginFrame(0);
  // Car 4 glides on from where it was drawn (55 m) to where the snapshot has it 0.5 s on (58 m).
  const glided = poses.at(0, 0);
  expect(glided.x).toBeCloseTo(drawn.x, 3);
  expect(glided.y).toBeCloseTo(drawn.y, 3);
  expect(along(poses.at(0, 0.5))).toBeCloseTo(58, 3);
  // Car 5 (drawn a frame earlier) and car 6 (never drawn) start at their snapshot places.
  expect(along(poses.at(1, 0))).toBeCloseTo(153, 3);
  expect(along(poses.at(2, 0))).toBeCloseTo(253, 3);
});
