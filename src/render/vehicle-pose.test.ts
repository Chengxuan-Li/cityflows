import { expect, it } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import { compile, type CLane, type CMovement } from '../network';
import { style } from './style';
import { pointBehind, VehiclePoses, type PresentationSnapshot } from './vehicle-pose';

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

it('turns a body about its rear axle, the longer wheelbase trailing more', () => {
  const { city, turn, approach } = corner();
  const headings = [0, 3].map((vclass) => {
    const poses = new VehiclePoses();
    poses.setGeometry(city, 2);
    poses.update(snapshotOn(approach, approach.idx, approach.lengthM - 1, vclass));
    // On its straight approach the body lies along the lane.
    expect(poses.at(0, 0).heading).toBeCloseTo(0, 6);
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

it('reaches back over the approach lane, and straight on behind the first segment it knows', () => {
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
