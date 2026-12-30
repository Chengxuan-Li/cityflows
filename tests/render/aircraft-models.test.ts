import { readFile } from 'node:fs/promises';
import {
  Box3,
  BufferGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Raycaster,
  Triangle,
  Vector3,
} from 'three';
import { describe, expect, it } from 'vitest';
import { boardingDoor, modelSection } from '../../src/render/aircraft-outline';
import type { AircraftPose } from '../../src/render/types';
import { Aircraft3D } from '../../src/render3d/aircraft';
import { gearBudget, gearLayout, tyreBands } from '../../src/render3d/aircraft-mesh';
import {
  AircraftModels,
  lodPixels,
  modelBody,
  modelGear,
  modelInfo,
  selectLod,
  type AircraftModel,
} from '../../src/render3d/aircraft-models';
import { paintPart } from '../../src/render3d/aircraft-paint';
import { aircraftTypes } from '../../src/schema/aircraft';
import { fixedWingGearStations } from '../../src/sim/aircraft-motion';
import { cabinSpan, cabinWindows } from '../../bench/aircraft-models';

// TASK-318: the real aircraft models, read from the committed files as the browser fetches them.

const readModel = async (file: string) => {
  const data = await readFile(`fixtures/aircraft/${file}`);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
};
const loader = new AircraftModels(readModel);
const mapped = aircraftTypes.filter((type) => modelInfo(type.id));

async function load(id: string) {
  const type = aircraftTypes.find((t) => t.id === id)!;
  await loader.load(id, type.lengthM, 1);
  return (await loader.load(id, type.lengthM, 0))!;
}

/** Every vertex of a level, its spinning parts placed on their mounts. */
function points(model: AircraftModel, lod: 0 | 1) {
  const out: Vector3[] = [];
  const level = model.lods[lod]!;
  for (const { geometry } of level.parts) {
    const p = geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) out.push(new Vector3().fromBufferAttribute(p, i));
  }
  const spun: { kind: string; hub: Vector3; local: Vector3[] }[] = [];
  for (const { kind, matrix, geometry } of level.spinners) {
    const p = geometry.getAttribute('position');
    const local: Vector3[] = [];
    for (let i = 0; i < p.count; i++) {
      local.push(new Vector3().fromBufferAttribute(p, i));
      out.push(local.at(-1)!.clone().applyMatrix4(matrix));
    }
    spun.push({ kind, hub: new Vector3().setFromMatrixPosition(matrix), local });
  }
  return { all: out, spun };
}

function bodyMesh(model: AircraftModel) {
  const mesh = new Mesh(
    modelBody(model, 0) as BufferGeometry,
    new MeshBasicMaterial({ side: DoubleSide }),
  );
  mesh.updateMatrixWorld();
  return mesh;
}

describe('the common types have real models', () => {
  it('maps the owner list and leaves the rest procedural', () => {
    expect(mapped.map((t) => t.id).sort()).toEqual(
      [
        'A139',
        'A20N',
        'A21N',
        'A333',
        'A359',
        'A388',
        'AT76',
        'B738',
        'B748',
        'B77W',
        'B789',
        'BCS3',
        'C25C',
        'CRJ9',
        'DH8D',
        'E175',
        'E190',
        'EC45',
      ].sort(),
    );
    for (const id of ['SF34', 'PC24', 'GLF6']) expect(modelInfo(id)).toBeNull();
  });

  it.each(mapped)(
    '$name loads both levels at its catalogue length and span',
    async (type) => {
      const model = await load(type.id);
      const [near, middle] = model.lods;
      expect(near!.triangles).toBeGreaterThan(10_000);
      expect(near!.triangles).toBeLessThanOrEqual(15_000);
      expect(middle!.triangles).toBeGreaterThan(1_000);
      expect(middle!.triangles).toBeLessThanOrEqual(2_000);
      for (const lod of [0, 1] as const) {
        const { all, spun } = points(model, lod);
        const box = new Box3().setFromPoints(all);
        if (type.class === 'helicopter') {
          // Length from the tail to the main rotor disc's front; span: the disc's diameter.
          const rotor = spun.find((s) => s.kind === 'rotor')!;
          const radius = Math.max(...rotor.local.map((p) => Math.hypot(p.x, p.z)));
          expect(2 * radius).toBeCloseTo(type.spanM, 0);
          expect(Math.abs(2 * radius - type.spanM) / type.spanM).toBeLessThan(0.02);
          const length = rotor.hub.x + radius - box.min.x;
          expect(Math.abs(length - type.lengthM) / type.lengthM).toBeLessThan(0.02);
          expect(spun.filter((s) => s.kind === 'tail-rotor')).toHaveLength(1);
        } else {
          expect(Math.abs(box.max.x - box.min.x - type.lengthM) / type.lengthM).toBeLessThan(0.02);
          expect(Math.abs(box.max.z - box.min.z - type.spanM) / type.spanM).toBeLessThan(0.02);
          // Centred along the length and on the plane of symmetry, nose forward.
          expect(Math.abs(box.max.x + box.min.x) / type.lengthM).toBeLessThan(0.02);
          expect(Math.abs(box.max.z + box.min.z) / type.spanM).toBeLessThan(0.02);
          expect(spun.filter((s) => s.kind === 'propeller')).toHaveLength(
            type.class === 'propeller' ? type.engines.count : 0,
          );
        }
        // Clear of the ground: the procedural landing gear carries it.
        expect(box.min.y).toBeGreaterThan(0);
      }
    },
    30_000,
  );

  it.each(mapped)('$name has its light mounts on the model', async (type) => {
    const model = await load(type.id);
    const { navLeft, navRight, navTail, beacon, strobes, taxi } = model.info.lights;
    expect(navLeft[2]).toBeLessThan(0);
    expect(navRight[2]).toBe(-navLeft[2]);
    if (type.class !== 'helicopter')
      expect(Math.abs(navRight[2] - type.spanM / 2) / type.spanM).toBeLessThan(0.02);
    expect(strobes.map((p) => p[2])).toEqual([navLeft[2], navRight[2]]);
    expect(navTail[0]).toBeLessThan(-0.4 * type.lengthM);
    expect(beacon[1]).toBeGreaterThan(taxi[1]);
    // On the surface: within 40 cm of the nearest triangle.
    const surface = modelBody(model, 0).getAttribute('position');
    const triangle = new Triangle();
    const closest = new Vector3();
    for (const mount of [navRight, navTail, beacon]) {
      const at = new Vector3(...mount);
      let best = Infinity;
      for (let i = 0; i < surface.count; i += 3) {
        triangle.setFromAttributeAndIndices(surface, i, i + 1, i + 2);
        best = Math.min(best, triangle.closestPointToPoint(at, closest).distanceTo(at));
      }
      expect(best).toBeLessThan(0.4);
    }
  });
});

it('docks the jet bridge at the real fuselage side', async () => {
  for (const id of ['B738', 'A333', 'B77W']) {
    const type = aircraftTypes.find((t) => t.id === id)!;
    const model = await load(id);
    const door = boardingDoor(type);
    const hit = new Raycaster(
      new Vector3(door.x, door.sillM + 0.9, -20),
      new Vector3(0, 0, 1),
    ).intersectObject(bodyMesh(model))[0]!;
    expect(Math.abs(hit.point.z - door.z)).toBeLessThan(0.12);
  }
});

it('gives every painted part of the body its code, without the cast strips and doors', async () => {
  const model = await load('B738');
  // TASK-359: one body per level for every livery.
  const body = modelBody(model, 0);
  expect(modelBody(model, 0)).toBe(body);
  const codes = body.getAttribute('paintPart');
  const counts = new Map<number, number>();
  for (let i = 0; i < codes.count; i++)
    counts.set(codes.getX(i), (counts.get(codes.getX(i)) ?? 0) + 1);
  const vertices = (name: string) =>
    model.lods[0]!.parts.find((p) => p.name === name)!.geometry.index!.count;
  for (const name of ['hull', 'wing', 'tail', 'engine'] as const)
    expect(counts.get(paintPart[name])).toBe(vertices(name));
  const cast = model.lods[0]!.parts.filter((p) => /^band-|^cd3d8dd$/.test(p.name));
  expect(cast.length).toBeGreaterThan(1);
  const all = model.lods[0]!.parts.reduce((sum, p) => sum + p.geometry.index!.count, 0);
  expect(codes.count).toBe(all - cast.reduce((sum, p) => sum + p.geometry.index!.count, 0));
});

it('switches levels by on-screen size, with hysteresis', () => {
  const [near, middle] = lodPixels;
  expect(selectLod(2, middle.enter - 0.1)).toBe(2);
  expect(selectLod(2, middle.enter)).toBe(1);
  expect(selectLod(1, middle.leave)).toBe(1);
  expect(selectLod(1, middle.leave - 0.1)).toBe(2);
  expect(selectLod(1, near.enter - 0.1)).toBe(1);
  expect(selectLod(1, near.enter)).toBe(0);
  expect(selectLod(0, near.leave)).toBe(0);
  expect(selectLod(0, near.leave - 0.1)).toBe(1);
  expect(selectLod(0, middle.leave - 0.1)).toBe(2);
  expect(selectLod(2, near.enter)).toBe(0);
});

it('draws a mapped type by level as the camera moves and keeps the rest procedural', async () => {
  let loads = 0;
  const models = new AircraftModels(readModel);
  const aircraft = new Aircraft3D(0, models, () => loads++);
  const pose = (id: number, typeId: string, x: number): AircraftPose => ({
    id,
    registration: `G-T${id}`,
    typeId,
    x,
    y: 0,
    heightM: 0,
    heading: 0,
    speedMps: 0,
    state: 'parked',
    enginesRunning: false,
    onRunway: false,
    airborne: false,
    gearDown: true,
    stand: null,
    runwayEnd: null,
    route: [],
  });
  aircraft.update([pose(1, 'B738', 0), pose(2, 'SF34', 60)], 0);
  aircraft.animate(0, 0);
  const camera = new PerspectiveCamera(35, 1.6, 1, 20000);
  const scale = (2 * Math.tan((35 * Math.PI) / 360)) / 1000;
  const view = (distance: number) => {
    camera.position.set(0, distance, 0.01);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    aircraft.setDetail(camera, scale);
    return aircraft.levels();
  };
  // Far, some 8 px across: procedural, nothing loaded.
  expect(view(10_000)).toEqual({ near: 0, middle: 0, far: 2 });
  expect(models.get('B738')).toBeNull();
  // Middle distance: the middle level shows once loaded.
  expect(view(1_500)).toEqual({ near: 0, middle: 0, far: 2 });
  await models.load('B738', 39.5, 1);
  expect(view(1_500)).toEqual({ near: 0, middle: 1, far: 1 });
  // Close: the middle level stands in until the near one has loaded.
  expect(view(80)).toEqual({ near: 0, middle: 1, far: 1 });
  await models.load('B738', 39.5, 0);
  expect(view(80)).toEqual({ near: 1, middle: 0, far: 1 });
  expect(models.loads.map((l) => l.file).sort()).toEqual(['b738-0.glb', 'b738-1.glb']);
  expect(loads).toBe(2);
  // The SF34 has no model and never asks for one.
  expect(models.get('SF34')).toBeNull();
  // Real models share the type's geometry: removing the aircraft leaves it intact.
  const body = models.get('B738')!.bodies.values().next().value!;
  aircraft.update([], 1);
  expect(body.getAttribute('position').count).toBeGreaterThan(0);
  expect(aircraft.count).toBe(0);
});

it('in view only, loads the largest on screen first, the lighter level first', async () => {
  // TASK-725 (the tiled layer): nothing is fetched for aircraft out of view or behind the camera.
  const asked: string[] = [];
  const models = new AircraftModels((file) => (asked.push(file), readModel(file)));
  const aircraft = new Aircraft3D(0, models);
  aircraft.loadInView(2);
  const pose = (id: number, typeId: string, x: number, y: number): AircraftPose => ({
    id,
    registration: `G-L${id}`,
    typeId,
    x,
    y,
    heightM: 0,
    heading: 0,
    speedMps: 0,
    state: 'parked',
    enginesRunning: false,
    onRunway: false,
    airborne: false,
    gearDown: true,
    stand: null,
    runwayEnd: null,
    route: [],
  });
  // The camera 200 m north of a B738, low, looking south over it to an A20N 1.5 km beyond; an
  // A388 behind the camera, a CRJ9 3 km to its side.
  aircraft.update(
    [
      pose(1, 'B738', 0, 0),
      pose(2, 'A20N', 0, 1500),
      pose(3, 'A388', 0, -400),
      pose(4, 'CRJ9', 3000, -200),
    ],
    0,
  );
  aircraft.animate(0, 0);
  const camera = new PerspectiveCamera(35, 1.6, 1, 20000);
  camera.position.set(0, 30, -200);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const scale = (2 * Math.tan((35 * Math.PI) / 360)) / 1000;
  aircraft.setDetail(camera, scale);
  // Two at a time: the B738 (near: both levels, the middle first) before the A20N (middle).
  expect(asked).toEqual(['b738-1.glb', 'b738-0.glb']);
  await models.load('B738', 0, 0);
  await new Promise((resolve) => setTimeout(resolve));
  aircraft.setDetail(camera, scale);
  expect(asked).toEqual(['b738-1.glb', 'b738-0.glb', 'a20n-1.glb']);
  expect(aircraft.levels()).toEqual({ near: 1, middle: 0, far: 3 });
  // Turned round: the A388 is in view and loads; the B738, now behind, is procedural.
  // (Once the loads asked for have arrived: they hold both places.)
  await Promise.all([models.load('B738', 0, 1), models.load('A20N', 0, 1)]);
  await new Promise((resolve) => setTimeout(resolve));
  camera.lookAt(0, 0, -400);
  camera.updateMatrixWorld();
  aircraft.setDetail(camera, scale);
  expect(asked.slice(3)).toEqual(['a388-1.glb', 'a388-0.glb']);
  expect(aircraft.levels()).toEqual({ near: 0, middle: 0, far: 4 });
});

// TASK-331: one row of cabin windows per deck at the real size, and the real landing gear.

describe('cabin windows', () => {
  const airliners = aircraftTypes.filter((type) => cabinWindows[type.id]);

  it.each(airliners)('$name has one row of real-size panes per deck and side', async (type) => {
    const model = await load(type.id);
    const glass = model.lods[0]!.parts.find((p) => p.name === 'glass')!.geometry;
    const position = glass.getAttribute('position');
    const index = glass.index!;
    // Panes: the glass's connected pieces.
    const parent = Array.from({ length: position.count }, (_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    for (let t = 0; t < index.count; t += 3)
      for (const k of [1, 2]) parent[find(index.getX(t + k))] = find(index.getX(t));
    const boxes = new Map<number, Box3>();
    for (let i = 0; i < position.count; i++) {
      const root = find(i);
      const box = boxes.get(root) ?? new Box3();
      boxes.set(root, box.expandByPoint(new Vector3().fromBufferAttribute(position, i)));
    }
    const { from, to } = cabinSpan(type);
    const { width, height } = cabinWindows[type.id]!;
    const decks = type.class === 'double_decker' ? 2 : 1;
    for (const side of [-1, 1]) {
      const panes = [...boxes.values()].filter((box) => {
        const c = box.getCenter(new Vector3());
        return c.z * side > 0 && c.x > from && c.x < to;
      });
      // Rows: the panes' heights above the fuselage's middle, split at gaps over 15 cm.
      const heights = panes
        .map((box) => {
          const c = box.getCenter(new Vector3());
          return c.y - modelSection(type, c.x)!.y;
        })
        .sort((a, b) => a - b);
      const rows = heights.filter((h, i) => i === 0 || h - heights[i - 1]! > 0.15).length;
      expect(rows).toBe(decks);
      expect(panes.length).toBeGreaterThan(type.lengthM * 0.6);
      for (const box of panes) {
        const size = box.getSize(new Vector3());
        expect(Math.abs(size.x - width) / width).toBeLessThan(0.1);
        expect(Math.abs(Math.hypot(size.y, size.z) - height) / height).toBeLessThan(0.1);
      }
    }
  });
});

describe('landing gear', () => {
  const geared = mapped.filter((type) => gearLayout(type));
  const wheelCounts: Record<string, number> = {
    A388: 22,
    B748: 18,
    B77W: 14,
    A359: 10,
    A333: 10,
    B789: 10,
    A20N: 6,
    A21N: 6,
    B738: 6,
    BCS3: 6,
    E190: 6,
    E175: 6,
    CRJ9: 6,
    AT76: 6,
    DH8D: 6,
    C25C: 3,
  };
  const tyre = new Color(0x22262a);

  it('covers every fixed-wing real model', () => {
    expect(geared.map((t) => t.id).sort()).toEqual(Object.keys(wheelCounts).sort());
  });

  it.each(geared)('$name stands on its stated wheels at its contact stations', async (type) => {
    const model = await load(type.id);
    const gear = modelGear(model, 0);
    const { noseX, mainX, bodyX } = fixedWingGearStations(type);
    const stations = [noseX, mainX, ...(bodyX === undefined ? [] : [bodyX])];
    const legs = gearLayout(type)!;
    expect(gear.triangles).toBeLessThanOrEqual(gearBudget);
    let tyreVertices = 0;
    const contact = new Map<number, number[]>();
    for (const [geometry, dx] of [
      [gear.main, 0],
      [gear.nose, noseX],
    ] as const) {
      const p = geometry.getAttribute('position');
      const c = geometry.getAttribute('color');
      for (let i = 0; i < p.count; i++) {
        if (Math.abs(c.getX(i) - tyre.r) > 1e-3 || Math.abs(c.getZ(i) - tyre.b) > 1e-3) continue;
        tyreVertices++;
        const y = p.getY(i);
        expect(y).toBeGreaterThan(-0.02);
        if (y > 0.02) continue;
        // Each touching point belongs to the leg pair nearest across (the A380's wing and body
        // bogies overlap along the length).
        const x = p.getX(i) + dx;
        const across = (leg: (typeof legs)[number]) =>
          Math.abs(Math.abs(p.getZ(i)) - leg.track / 2);
        const station = dx
          ? noseX
          : legs.slice(1).reduce((a, leg) => (across(leg) < across(a) ? leg : a)).x;
        contact.set(station, [...(contact.get(station) ?? []), x]);
      }
    }
    // A tyre: its sides by its profile's bands, two triangles each, three vertices apiece.
    expect(tyreVertices / (gear.sides * tyreBands * 6)).toBe(wheelCounts[type.id]);
    expect(gear.wheels).toBe(wheelCounts[type.id]);
    for (const station of stations) {
      const xs = contact.get(station)!;
      expect(Math.abs(xs.reduce((a, b) => a + b) / xs.length - station)).toBeLessThan(0.02);
    }
  });
});

/** The airframe of a level as meshes a ray meets from either side. */
function airframe(model: AircraftModel, lod: 0 | 1) {
  const material = new MeshBasicMaterial({ side: DoubleSide });
  return model.lods[lod]!.parts.map((part) => new Mesh(part.geometry, material));
}
const caster = new Raycaster();
const underside = (parts: Mesh[], x: number, z: number) => {
  caster.set(new Vector3(x, 0.05, z), new Vector3(0, 1, 0));
  return caster.intersectObjects(parts, false)[0]?.point.y;
};

const topside = (parts: Mesh[], x: number, z: number) => {
  caster.set(new Vector3(x, 40, z), new Vector3(0, -1, 0));
  return caster.intersectObjects(parts, false)[0]?.point.y;
};
const around = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -0.6],
  [0, 0.6],
] as const;

const gearedLevels = mapped
  .filter((type) => gearLayout(type))
  .flatMap((type) => ([0, 1] as const).map((lod) => ({ type, lod, name: type.name })));

it.each(gearedLevels)(
  '$name level $lod: every main leg reaches the airframe',
  async ({ type, lod }) => {
    const model = await load(type.id);
    const parts = airframe(model, lod);
    const position = modelGear(model, lod).main.getAttribute('position');
    for (const leg of gearLayout(type)!.slice(1)) {
      for (const side of [-1, 1]) {
        const z = (side * (leg.topTrack ?? leg.track)) / 2;
        const y = underside(parts, leg.x, z);
        expect(y, `leg at ${leg.x}, ${z}`).toBeDefined();
        // The leg's top, all round, is inside the airframe.
        const top: Vector3[] = [];
        for (let i = 0; i < position.count; i++) {
          const p = new Vector3().fromBufferAttribute(position, i);
          if (Math.hypot(p.x - leg.x, p.z - z) < leg.tyre[0] * 0.2 && Math.abs(p.y - y!) < 0.6)
            top.push(p);
        }
        const highest = Math.max(...top.map((p) => p.y));
        expect(highest).toBeGreaterThan(y!);
        for (const p of top.filter((q) => q.y > highest - 0.08)) {
          const skin = underside(parts, p.x, p.z) ?? Infinity;
          // The A380's near level has slits in its skin.
          if (skin < y! + 0.4) expect(p.y - skin).toBeGreaterThan(-0.05);
        }
      }
    }
  },
);

it.each(gearedLevels)(
  '$name level $lod: the nose leg reaches the belly and carries the taxi light',
  async ({ type, lod }) => {
    const model = await load(type.id);
    const { nose } = modelGear(model, lod);
    const { noseX } = fixedWingGearStations(type);
    const skin = underside(airframe(model, lod), noseX, 0);
    expect(skin).toBeDefined();
    nose.computeBoundingBox();
    expect(nose.boundingBox!.max.y).toBeGreaterThan(skin!);
    // The taxi light hangs on the leg.
    expect(Math.abs(model.info.lights.taxi[0] - noseX)).toBeLessThan(0.2);
  },
);

it.each(gearedLevels)(
  '$name level $lod: the stowed main gear is in the airframe',
  async ({ type, lod }) => {
    const model = await load(type.id);
    const parts = airframe(model, lod);
    const { main } = modelGear(model, lod);
    const read = (name: string, i: number) =>
      new Vector3().fromBufferAttribute(main.getAttribute(name), i);
    let below = 0;
    let above = 0;
    for (let i = 0; i < main.getAttribute('position').count; i += 31) {
      // The shader's retraction (`gearFoldMaterial`) at extension 0, for the starboard legs.
      const p = read('position', i);
      if (p.z < 0) continue;
      const tilt = main.getAttribute('gearMove').getY(i);
      p.sub(read('gearTiltPivot', i))
        .applyAxisAngle(new Vector3(0, 0, 1), tilt)
        .add(read('gearTiltPivot', i));
      const turn = read('gearTurn', i);
      p.sub(read('gearPivot', i))
        .applyAxisAngle(turn.clone().normalize(), turn.length())
        .add(read('gearPivot', i))
        .add(read('gearShift', i));
      // The lowest skin and the highest around it: the models' wheel wells are open.
      let low = Infinity;
      let high = -Infinity;
      for (const [dx, dz] of around) {
        low = Math.min(low, underside(parts, p.x + dx, p.z + dz) ?? Infinity);
        high = Math.max(high, topside(parts, p.x + dx, p.z + dz) ?? -Infinity);
      }
      below = Math.max(below, low - p.y);
      above = Math.max(above, p.y - high);
    }
    // Within the airframe or against its skin: the leg lies half sunk in a thin wing.
    expect(below).toBeLessThan(0.15);
    expect(above).toBeLessThan(0.15);
  },
);

it.each(gearedLevels)(
  '$name level $lod: the stowed nose gear is in the nose',
  async ({ type, lod }) => {
    const model = await load(type.id);
    const parts = airframe(model, lod);
    const { nose } = modelGear(model, lod);
    const { noseX } = fixedWingGearStations(type);
    const read = (name: string, i: number) =>
      new Vector3().fromBufferAttribute(nose.getAttribute(name), i);
    let below = 0;
    let above = 0;
    for (let i = 0; i < nose.getAttribute('position').count; i += 7) {
      const turn = read('gearTurn', i);
      const p = read('position', i)
        .sub(read('gearPivot', i))
        .applyAxisAngle(turn.clone().normalize(), turn.length())
        .add(read('gearPivot', i))
        .add(read('gearShift', i));
      // The lowest skin and the highest close by: the models' noses have holes.
      let low = Infinity;
      let high = -Infinity;
      for (const [dx, dz] of around) {
        low = Math.min(low, underside(parts, p.x + noseX + dx * 0.4, p.z + dz * 0.4) ?? Infinity);
        high = Math.max(high, topside(parts, p.x + noseX + dx * 0.4, p.z + dz * 0.4) ?? -Infinity);
      }
      below = Math.max(below, low - p.y);
      above = Math.max(above, p.y - high);
    }
    expect(below).toBeLessThan(0.1);
    // The A380's middle level has the top of its nose cut away: nothing there to hide a wheel.
    if (type.id !== 'A388' || lod === 0) expect(above).toBeLessThan(0.1);
  },
);

it('folds the gear inboard, forward or as the type does, without scaling', async () => {
  for (const id of ['A20N', 'B77W', 'DH8D', 'AT76']) {
    const type = aircraftTypes.find((t) => t.id === id)!;
    const gear = modelGear(await load(id), 0);
    const pivot = gear.main.getAttribute('gearPivot');
    const turn = gear.main.getAttribute('gearTurn');
    const shift = gear.main.getAttribute('gearShift');
    const color = gear.main.getAttribute('color');
    const tyre = new Color(0x22262a);
    for (let i = 0; i < pivot.count; i += 97) {
      // The wheels go with the legs; the braces fold on their own.
      if (Math.abs(color.getX(i) - tyre.r) > 1e-3) continue;
      // Main legs: a quarter turn inboard about x, aft about z (Q400) or a slide up (ATR).
      if (id === 'DH8D') expect(turn.getZ(i)).toBeCloseTo(-Math.PI / 2);
      else if (id === 'AT76') expect(shift.getY(i)).toBeGreaterThan(0.5);
      else expect(turn.getX(i) * Math.sign(pivot.getZ(i))).toBeCloseTo(Math.PI / 2);
    }
    const nose = gear.nose.getAttribute('gearTurn');
    const noseColor = gear.nose.getAttribute('color');
    for (let i = 0; i < nose.count; i++)
      if (Math.abs(noseColor.getX(i) - tyre.r) < 1e-3)
        expect(nose.getZ(i)).toBeCloseTo(Math.PI / 2);
    expect(type.id).toBe(id);
  }
});
