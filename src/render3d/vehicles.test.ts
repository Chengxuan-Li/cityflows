import { Color, Frustum, Matrix4, PerspectiveCamera, Sphere, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { pointAtDistance, headingAtDistance } from '../geo/polyline';
import { compile } from '../network';
import {
  distanceAlong,
  vehicleCullMarginM,
  VehiclePoses,
  type PresentationSnapshot,
} from '../render/vehicle-pose';
import { cityHeights, heightAt, roadStation } from './heights';
import { pickVehicle3D, vehicleScreenPoint } from './picking';
import { Vehicles3D } from './vehicles';
import { style } from '../render/style';
import { VehicleDetailView } from './vehicle-detail';

it('places instances at the shared 2D poses, with ramp height, pitch, hue and movement height', () => {
  const b = buildCity('3D poses', 98);
  const a = b.node(0, 0),
    middle = b.node(240, 0, 1),
    end = b.node(240, 240, 1);
  b.road(a, middle, { lanes: 2 }).layer = 1;
  b.road(middle, end, { lanes: 2 }).layer = 1;
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled,
    heights = cityHeights(city, b.city);
  const segments = [city.lanes[0]!, city.lanes[1]!, city.movements[0]!];
  const positions = segments.map((segment) =>
    pointAtDistance(segment.polyline, segment.cumulative, segment.lengthM * 0.1),
  );
  const snapshot: PresentationSnapshot = {
    timeS: 10,
    count: 3,
    id: new Uint32Array([1, 2, 3]),
    x: Float32Array.from(positions, (p) => p.x),
    y: Float32Array.from(positions, (p) => p.y),
    heading: Float32Array.from(segments, (s) =>
      headingAtDistance(s.polyline, s.cumulative, s.lengthM * 0.1),
    ),
    speed: new Float32Array([12, 8, 6]),
    lateralM: new Float32Array([1.5, 0, 0]),
    lane: new Int32Array([0, 1, -1]),
    state: new Uint8Array([1, 1, 1]),
    vclass: new Uint8Array([0, 1, 2]),
    fade: new Float32Array([1, 1, 1]),
    vehicleHues: new Uint32Array([0x78b397, 0xd48a7e, 0x849fd3]),
  };
  const poses2D = new VehiclePoses();
  const vehicles = new Vehicles3D();
  const view = new VehicleDetailView();
  poses2D.setGeometry(city, 2);
  vehicles.setGeometry(city, 2);
  poses2D.update(snapshot);
  vehicles.setSnapshot(snapshot);
  for (const elapsed of [0, 0.1, 0.5]) {
    vehicles.animate(elapsed, city, heights, view);
    for (let i = 0; i < snapshot.count; i++) {
      const pose = poses2D.at(i, elapsed),
        matrix = new Matrix4();
      vehicles.mesh.getMatrixAt(i, matrix);
      const position = new Vector3().setFromMatrixPosition(matrix);
      expect(Math.abs(position.x - pose.x)).toBeLessThan(0.01);
      expect(Math.abs(position.z - pose.y)).toBeLessThan(0.01);
      const road = city.roads[0]!;
      const height =
        i === 2
          ? heights.nodes[city.movements[0]!.node]!
          : heightAt(heights.roads[0]!, roadStation(road, pose));
      expect(Math.abs(position.y - height)).toBeLessThan(0.05);
      if (i === 0) expect(matrix.elements[1]).toBeGreaterThan(0);
    }
  }
  expect(vehicles.mesh.instanceColor!.array.slice(0, 3)).not.toEqual(
    vehicles.mesh.instanceColor!.array.slice(3, 6),
  );
  vehicles.destroy();
});

it('keeps vehicle pitch through an inclined, outline-free road join', () => {
  const b = buildCity('Inclined through join', 98);
  const a = b.node(-120, 0, -1),
    middle = b.node(0, 0, 0),
    deck = b.node(140, 0, 2);
  b.road(a, middle).layer = -1;
  b.road(middle, deck).layer = 2;
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled,
    heights = cityHeights(city, b.city);
  const movement = city.movements.find((m) => city.nodes[m.node]!.id === middle.id)!;
  expect(city.nodes[movement.node]!.outline).toHaveLength(0);
  const vehicles = new Vehicles3D();
  vehicles.setGeometry(city, 2);
  vehicles.setSnapshot({
    timeS: 0,
    count: 1,
    id: new Uint32Array([1]),
    x: new Float32Array([0]),
    y: new Float32Array([0]),
    heading: new Float32Array([0]),
    speed: new Float32Array([0]),
    lateralM: new Float32Array([0]),
    lane: new Int32Array([-movement.idx - 1]),
    state: new Uint8Array([1]),
    vclass: new Uint8Array([0]),
    fade: new Float32Array([1]),
  });
  vehicles.animate(0, city, heights, new VehicleDetailView());
  const matrix = new Matrix4();
  vehicles.mesh.getMatrixAt(0, matrix);
  expect(matrix.elements[1]).toBeGreaterThan(0.01);
  expect(new Vector3().setFromMatrixPosition(matrix).y).toBe(0);
  vehicles.destroy();
});

it('sizes each class, preserves destination colours and recolours a paused snapshot immediately', () => {
  const b = buildCity('Class sizes', 100);
  b.road(b.node(0, 0), b.node(240, 0));
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const vehicles = new Vehicles3D();
  vehicles.setGeometry(city);
  vehicles.setSnapshot({
    timeS: 0,
    count: 4,
    id: new Uint32Array([1, 2, 3, 4]),
    vclass: new Uint8Array([0, 1, 2, 3]),
    x: new Float32Array([20, 40, 13.5, 80]),
    y: new Float32Array(4),
    heading: new Float32Array(4),
    speed: new Float32Array(4),
    lateralM: new Float32Array(4),
    lane: new Int32Array(4),
    state: new Uint8Array(4).fill(1),
    fade: new Float32Array([1, 1, 1, 0.5]),
    vehicleHues: new Uint32Array(4).fill(0x78b397),
  });
  vehicles.animate(0, city, cityHeights(city, b.city), new VehicleDetailView());
  const lengths = [4.5, 5.5, 12, 12];
  const heights = [1.5, 2.2, 3.5, 3.2];
  const widths = [1.8, 2, 2.5, 2.55];
  vehicles.mesh.geometry.computeBoundingBox();
  const queueBounds = [];
  for (let i = 0; i < 4; i++) {
    const matrix = new Matrix4();
    vehicles.mesh.getMatrixAt(i, matrix);
    const bounds = vehicles.mesh.geometry.boundingBox!.clone().applyMatrix4(matrix);
    queueBounds.push(bounds);
    const size = bounds.getSize(new Vector3());
    const fade = i === 3 ? 0.5 : 1;
    expect(size.x).toBeCloseTo(lengths[i]! * fade);
    expect(size.y).toBeCloseTo(heights[i]! * fade);
    expect(size.z).toBeCloseTo(widths[i]! * fade);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.x).toBeCloseTo(vehicles.poses.snapshot!.x[i]!);
    const color = new Color();
    vehicles.mesh.getColorAt(i, color);
    expect(color.getHex()).toBe(0x78b397);
  }
  expect(queueBounds[0]!.min.x - queueBounds[2]!.max.x).toBeCloseTo(2);
  vehicles.setColourByClass(true);
  for (let i = 0; i < 4; i++) {
    const color = new Color();
    vehicles.mesh.getColorAt(i, color);
    expect(color.getHex()).toBe(Object.values(style.vehicleClasses)[i]!.color);
  }
  vehicles.setColourByClass(false);
  const restored = new Color();
  vehicles.mesh.getColorAt(2, restored);
  expect(restored.getHex()).toBe(0x78b397);
  vehicles.destroy();
});

it('TASK-523: a snapshot before the vehicle geometry leaves no half-placed vehicles', () => {
  const b = buildCity('Snapshot first', 523);
  b.road(b.node(0, 0), b.node(240, 0));
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const snapshot: PresentationSnapshot = {
    timeS: 0,
    count: 1,
    id: new Uint32Array([1]),
    vclass: new Uint8Array(1),
    x: new Float32Array([20]),
    y: new Float32Array(1),
    heading: new Float32Array(1),
    speed: new Float32Array([10]),
    lateralM: new Float32Array(1),
    lane: new Int32Array(1),
    state: new Uint8Array(1).fill(1),
    fade: new Float32Array([1]),
  };
  const heights = cityHeights(city, b.city),
    view = new VehicleDetailView();
  // A sliced 3D build can end while a snapshot is on its way, before a frame gives the geometry.
  const vehicles = new Vehicles3D();
  expect(() => vehicles.setSnapshot(snapshot)).toThrow();
  expect(vehicles.poses.snapshot).toBeNull();
  expect(() => vehicles.animate(0.5, city, heights, view)).not.toThrow();
  vehicles.setGeometry(city);
  vehicles.setSnapshot(snapshot);
  vehicles.animate(0.5, city, heights, view);
  const position = new Vector3().setFromMatrixPosition(
    (() => {
      const matrix = new Matrix4();
      vehicles.mesh.getMatrixAt(0, matrix);
      return matrix;
    })(),
  );
  expect(position.x).toBeCloseTo(25, 1);
});

/** Cars every 200 m along a 4 km road, at `speed` m/s, ids 1 and up. */
function longRoad(speed: number) {
  const b = buildCity('Culled road', 523);
  b.road(b.node(0, 0), b.node(4000, 0), { lanes: 1 });
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled;
  const lane = city.lanes[0]!;
  const snapshot = (timeS: number, shiftM = 0): PresentationSnapshot => {
    const along = Array.from({ length: 20 }, (_, i) => 100 + i * 200 + shiftM);
    const points = along.map((a) => pointAtDistance(lane.polyline, lane.cumulative, a));
    const count = along.length;
    return {
      timeS,
      count,
      id: Uint32Array.from({ length: count }, (_, i) => i + 1),
      x: Float32Array.from(points, (p) => p.x),
      y: Float32Array.from(points, (p) => p.y),
      heading: Float32Array.from(along, (a) =>
        headingAtDistance(lane.polyline, lane.cumulative, a),
      ),
      speed: new Float32Array(count).fill(speed),
      lateralM: new Float32Array(count),
      lane: new Int32Array(count).fill(lane.idx),
      state: new Uint8Array(count).fill(1),
      vclass: new Uint8Array(count),
      fade: new Float32Array(count).fill(1),
      vehicleHues: Uint32Array.from({ length: count }, (_, i) => 0x100000 * (i + 1) + i),
    };
  };
  return { city, heights: cityHeights(city, b.city), lane, snapshot };
}

/** A street-level camera 60 m up over `x`, looking down along the road at 50 degrees. */
function streetCamera(x: number) {
  const camera = new PerspectiveCamera(45, 1.6, 1, 5000);
  camera.position.set(x, 60, 50);
  camera.lookAt(new Vector3(x, 0, 0));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

const instancePosition = (vehicles: Vehicles3D, instance: number) => {
  const matrix = new Matrix4();
  vehicles.mesh.getMatrixAt(instance, matrix);
  return new Vector3().setFromMatrixPosition(matrix);
};

it('TASK-523: poses and draws only the cars that can be in the camera view', () => {
  const { city, heights, snapshot } = longRoad(10);
  const vehicles = new Vehicles3D();
  vehicles.setGeometry(city, 2);
  const first = snapshot(0);
  vehicles.setSnapshot(first);
  const at = vi.spyOn(vehicles.poses, 'at');
  const camera = streetCamera(2100);
  vehicles.animate(0.5, city, heights, new VehicleDetailView(), camera);
  // In view, or within the margin (and its 5 m of motion) of it.
  const frustum = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const near = (i: number, radius: number) =>
    frustum.intersectsSphere(new Sphere(new Vector3(first.x[i]!, 0, first.y[i]!), radius));
  const shown = [...first.id.keys()].filter((i) => near(i, vehicleCullMarginM + 5));
  expect(shown.filter((i) => near(i, 0))).toHaveLength(1);
  expect(shown.length).toBeGreaterThan(2);
  expect(shown.length).toBeLessThan(first.count / 2);
  expect(at.mock.calls.map(([i]) => i)).toEqual(shown);
  expect(vehicles.mesh.count).toBe(shown.length);
  // Each instance draws its car, in its colour; the rest have none.
  shown.forEach((i, instance) => {
    expect(vehicles.instanceOf(first.id[i]!)).toBe(instance);
    expect(vehicles.idAt(instance)).toBe(first.id[i]);
    expect(instancePosition(vehicles, instance).x).toBeCloseTo(first.x[i]! + 5, 3);
    const colour = new Color();
    vehicles.mesh.getColorAt(instance, colour);
    expect(colour.getHex()).toBe(first.vehicleHues![first.id[i]! - 1]);
  });
  expect(vehicles.instanceOf(first.id[0]!)).toBe(-1);
  // Without a camera, every car (as the renderer did before).
  at.mockClear();
  vehicles.animate(0.5, city, heights, new VehicleDetailView());
  expect(at).toHaveBeenCalledTimes(first.count);
  expect(vehicles.mesh.count).toBe(first.count);
  vehicles.destroy();
});

it('TASK-523: a car that comes into view starts at its snapshot pose, without a jump', () => {
  const { city, heights, lane, snapshot } = longRoad(10);
  const vehicles = new Vehicles3D();
  const poses2D = new VehiclePoses();
  vehicles.setGeometry(city, 2);
  poses2D.setGeometry(city, 2);
  const view = new VehicleDetailView();
  vehicles.setSnapshot(snapshot(0));
  poses2D.update(snapshot(0));
  // Drawn at 0.4 s near 2000 m; the next snapshot has every car 1 m short of where it was drawn.
  const here = streetCamera(2000);
  vehicles.animate(0.4, city, heights, view, here);
  const drawnId = vehicles.idAt(0);
  const drawn = instancePosition(vehicles, 0);
  const next = snapshot(0.5, 3);
  vehicles.setSnapshot(next);
  poses2D.update(next);
  // The car drawn last frame glides on from where it was drawn.
  vehicles.animate(-0.1, city, heights, view, here);
  const glided = instancePosition(vehicles, vehicles.instanceOf(drawnId));
  expect(Math.hypot(glided.x - drawn.x, glided.z - drawn.z)).toBeLessThan(0.01);
  // A car far down the road was not drawn: in view, it is where its snapshot has it.
  const there = streetCamera(3700);
  vehicles.animate(-0.1, city, heights, view, there);
  const far = next.id.indexOf(19);
  const instance = vehicles.instanceOf(19);
  expect(instance).toBeGreaterThanOrEqual(0);
  const expected = poses2D.snapshotPose(far, -0.1, { x: 0, y: 0, heading: 0 });
  const position = instancePosition(vehicles, instance);
  expect(position.x).toBeCloseTo(expected.x, 3);
  expect(position.z).toBeCloseTo(expected.y, 3);
  expect(distanceAlong(lane, position.x, position.z)).toBeCloseTo(100 + 18 * 200 + 3 - 1, 2);
  vehicles.destroy();
});

it('TASK-523: picks a culled snapshot car by its instance', () => {
  const { city, heights, snapshot } = longRoad(0);
  const vehicles = new Vehicles3D();
  vehicles.setGeometry(city, 2);
  const shown = snapshot(0);
  vehicles.setSnapshot(shown);
  const camera = streetCamera(3100);
  vehicles.animate(0, city, heights, new VehicleDetailView(), camera);
  vehicles.mesh.updateMatrixWorld(true);
  const id = shown.id[shown.x.findIndex((x) => Math.abs(x - 3100) < 5)]!;
  const instance = vehicles.instanceOf(id);
  expect(instance).toBeGreaterThan(0);
  const point = vehicleScreenPoint(vehicles.mesh, instance, camera, 1280, 800);
  const picked = pickVehicle3D(vehicles.mesh, camera, point.x, point.y, 1280, 800);
  expect(picked).not.toBeNull();
  expect(vehicles.idAt(picked!)).toBe(id);
  vehicles.destroy();
});
