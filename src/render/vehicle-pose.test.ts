import { expect, it, vi } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import { compile, type CLane, type CMovement } from '../network';
import { style } from './style';
import {
  advanceAlong,
  distanceAlong,
  laneChangePose,
  pointBehind,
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
      // TASK-540: the place of `advanceAlong`, the heading from the rear axle (no segments
      // driven before this first snapshot: a movement's approach lane, or straight on back).
      const along = distanceAlong(segment, x[i]!, y[i]!);
      const front =
        elapsed > 0 ? advanceAlong(segment, along, speed[i]!, elapsed) : { x: x[i]!, y: y[i]! };
      const frontM = Math.min(segment.lengthM, along + speed[i]! * elapsed);
      const rear = pointBehind(city, segment, frontM, style.vehicleClasses.car.rearAxleM, []);
      const pose = {
        x: front.x,
        y: front.y,
        heading: Math.atan2(front.y - rear.y, front.x - rear.x),
      };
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

  // Paused, a step's snapshot (10 s on) draws every car where it has it, the drawn one too: no
  // frame would move it on from where it was (a click on the map found nothing there).
  poses.beginFrame(0);
  poses.at(0, 0);
  poses.update(three(10.5, 100), false);
  expect(poses.drawnAgeS).toBe(0);
  poses.beginFrame(0);
  expect(along(poses.at(0, 0))).toBeCloseTo(150, 3);
  expect(along(poses.at(1, 0))).toBeCloseTo(250, 3);
});

// TASK-540: a vehicle's body points from its rear axle, back along the path it drove, to its front
// bumper on the path, so it turns about its rear axle rather than its nose.
function corner() {
  const b = buildCity('Rear axle', 540);
  const a = b.node(-100, 0),
    middle = b.node(0, 0),
    end = b.node(0, 100);
  b.road(a, middle, { lanes: 1 });
  b.road(middle, end, { lanes: 1 });
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const turn = city.movements.find(
    (m) => city.nodes[m.node]!.id === middle.id && m.fromLane !== m.toLane,
  )!;
  return { city, turn, approach: city.lanes[turn.fromLane]! };
}

const snapshotOn = (
  segment: CLane | CMovement,
  lane: number,
  atM: number,
  vclass: number,
): PresentationSnapshot => {
  const p = pointAtDistance(segment.polyline, segment.cumulative, atM);
  return {
    timeS: 0,
    count: 1,
    id: new Uint32Array([7]),
    x: new Float32Array([p.x]),
    y: new Float32Array([p.y]),
    heading: new Float32Array([headingAtDistance(segment.polyline, segment.cumulative, atM)]),
    speed: new Float32Array([0]),
    lateralM: new Float32Array([0]),
    lane: new Int32Array([lane]),
    state: new Uint8Array([1]),
    vclass: new Uint8Array([vclass]),
    fade: new Float32Array([1]),
  };
};

it('TASK-540: turns a body about its rear axle, the longer wheelbase trailing more', () => {
  const { city, turn, approach } = corner();
  const headings = [0, 3].map((vclass) => {
    const poses = new VehiclePoses();
    poses.setGeometry(city, 2);
    poses.update(snapshotOn(approach, approach.idx, approach.lengthM - 1, vclass));
    // On its straight approach the body lies along the lane.
    expect(poses.at(0, 0).heading).toBeCloseTo(0, 6);
    // TASK-523: a frame that draws no car, so the next snapshot starts it at its own pose (no
    // correction blended in from where it was drawn).
    poses.beginFrame(0);
    poses.update(snapshotOn(turn, -turn.idx - 1, turn.lengthM / 2, vclass));
    const pose = poses.at(0, 0);
    const tangent = headingAtDistance(turn.polyline, turn.cumulative, turn.lengthM / 2);
    // Its front stays on the path; its heading lags the path's there, towards the approach's.
    expect(pose.x).toBeCloseTo(snapshotOn(turn, 0, turn.lengthM / 2, vclass).x[0]!, 4);
    expect(Math.abs(pose.heading)).toBeLessThan(Math.abs(tangent) - 0.05);
    expect(Math.sign(pose.heading)).toBe(Math.sign(tangent));
    return pose.heading;
  });
  // The bus's rear axle (8.65 m back) trails the car's (3.6 m).
  expect(Math.abs(headings[1]!)).toBeLessThan(Math.abs(headings[0]!));
});

it('TASK-540: reaches back over the approach lane, and straight on behind the first segment it knows', () => {
  const { city, turn, approach } = corner();
  const rear = style.vehicleClasses.car.rearAxleM;
  // A movement's own approach lane stands in for an unknown past.
  const p = pointBehind(city, turn, 1, rear, []);
  const q = pointAtDistance(approach.polyline, approach.cumulative, approach.lengthM + 1 - rear);
  expect(p.x).toBeCloseTo(q.x, 6);
  expect(p.y).toBeCloseTo(q.y, 6);
  // Behind a lane's start, straight back along its start.
  const back = pointBehind(city, approach, 1, rear, []);
  const start = approach.polyline[0]!;
  expect(Math.hypot(back.x - start.x, back.y - start.y)).toBeCloseTo(rear - 1, 6);
});

it('finds the same place along a long segment as every piece in turn (TASK-523)', () => {
  // Every piece in turn: the first of the nearest.
  const linear = (segment: CLane, x: number, y: number) => {
    let nearest = Infinity,
      distance = 0;
    for (let i = 1; i < segment.polyline.length; i++) {
      const a = segment.polyline[i - 1]!,
        b = segment.polyline[i]!;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        squared = dx * dx + dy * dy;
      if (!squared) continue;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared));
      const error = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
      if (error < nearest) {
        nearest = error;
        distance = segment.cumulative[i - 1]! + t * Math.sqrt(squared);
      }
    }
    return distance;
  };
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let k = 0; k < 200; k++) {
    // A winding line (it doubles back on itself now and then), with repeated points.
    const polyline = [{ x: 0, y: 0 }];
    const cumulative = [0];
    let heading = random() * 6.3;
    for (let i = 1; i < 10 + Math.floor(random() * 300); i++) {
      heading += (random() - 0.5) * (k % 4 === 0 ? 3 : 0.6);
      const step = i % 17 === 0 ? 0 : 2 + random() * 20;
      const p = polyline[i - 1]!;
      polyline.push({ x: p.x + step * Math.cos(heading), y: p.y + step * Math.sin(heading) });
      cumulative.push(cumulative[i - 1]! + step);
    }
    const segment = { polyline, cumulative, lengthM: cumulative.at(-1)! } as unknown as CLane;
    for (let q = 0; q < 50; q++) {
      const p = polyline[Math.floor(random() * polyline.length)]!;
      // On the line, beside it, and far off.
      const spread = q % 3 === 0 ? 0 : q % 3 === 1 ? 5 : 500;
      const x = p.x + (random() - 0.5) * spread,
        y = p.y + (random() - 0.5) * spread;
      expect(distanceAlong(segment, x, y)).toBe(linear(segment, x, y));
    }
  }
});
