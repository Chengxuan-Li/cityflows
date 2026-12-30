import { readFile } from 'node:fs/promises';
import { InstancedMesh, PerspectiveCamera, type InstancedBufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import { hull, schemes, type AircraftLivery } from '../../src/render/livery-schemes';
import type { AircraftPose } from '../../src/render/types';
import { Aircraft3D } from '../../src/render3d/aircraft';
import { AircraftModels, modelInfo } from '../../src/render3d/aircraft-models';
import {
  finRoot,
  paintAt,
  paintPart,
  paintPlan,
  PaintTable,
  wingGrey,
  type PaintPart,
} from '../../src/render3d/aircraft-paint';
import { aircraftTypes } from '../../src/schema/aircraft';

const typeOf = (id: string) => aircraftTypes.find((t) => t.id === id)!;
const loader = new AircraftModels(async (file) => {
  const data = await readFile(`fixtures/aircraft/${file}`);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
});

const livery: AircraftLivery = {
  id: 'test',
  body: hull,
  belly: { color: 1, top: -0.4 },
  stripes: [
    { color: 2, up: [-0.4, -0.3], along: [-0.5, 0.5] },
    { color: 3, up: [-0.1, 0.1], along: [-0.4, 0.3] },
  ],
  rear: { color: 4, at: -0.3, lean: 0.1 },
  fin: 5,
  finBands: [{ color: 6, from: 0.4, to: 0.6, lean: 0.5 }],
  engines: 7,
  wingtips: 8,
};

describe('paintAt', () => {
  const plan = paintPlan(typeOf('B789'), true);
  const [cy, ch, cw] = plan.cabin;
  const L = plan.lengthM;
  const at = (part: PaintPart, along: number, up: number, z = -0.95 * cw) =>
    paintAt(livery, plan, part, along * L, cy + up * ch, z)?.color;
  const { hull: skin, wing, tail, own, engine } = paintPart;

  it('lays the belly, stripes and leaning rear over the fuselage by position alone', () => {
    // Every part of the airframe takes the same paint at the same place on the fuselage.
    for (const part of [skin, tail]) {
      expect(at(part, 0.1, 0.3)).toBe(hull);
      expect(at(part, 0.1, -0.7)).toBe(1);
      expect(at(part, 0.1, -0.35)).toBe(2);
      expect(at(part, 0.1, 0)).toBe(3);
      expect(at(part, 0.35, 0)).toBe(hull);
      // The rear's edge leans: at + lean * up.
      expect(at(part, -0.24, 0.5)).toBe(hull);
      expect(at(part, -0.26, 0.5)).toBe(4);
      expect(at(part, -0.26, 0.3)).toBe(hull);
    }
  });

  it('puts the fin above the crown, its bands leaning, and bare metal beside it', () => {
    const { fin } = plan;
    const root = finRoot(plan, fin.lead);
    const place = (height: number, chord: number, z = 0.1) =>
      paintAt(
        livery,
        plan,
        tail,
        fin.lead - chord * (fin.top - root),
        root + height * (fin.top - root),
        z,
      )?.color;
    expect(place(0.2, 0.2)).toBe(5);
    expect(place(0.35, 0.3)).toBe(6);
    expect(place(0.45, 0.4)).toBe(5);
    expect(place(0.9, 0.7, 0.9 * cw)).toBe(wingGrey);
    // Just under the crown the same triangles are fuselage.
    const x = (fin.fore + fin.aft) / 2;
    expect(paintAt(livery, plan, tail, x, finRoot(plan, x) + 0.05, 0)?.color).toBe(5);
    expect(paintAt(livery, plan, tail, x, finRoot(plan, x) - 0.05, 0)?.color).toBe(4);
  });

  it('separates wing, nacelle and winglet', () => {
    expect(at(own, 0, 0)).toBeUndefined();
    expect(at(engine, 0, 0)).toBe(7);
    expect(at(wing, 0, 0.3)).toBe(hull);
    expect(at(wing, 0, -0.3, 2 * cw)).toBe(wingGrey);
    // The 787's nacelles are among its wing triangles.
    expect(paintAt(livery, plan, wing, 9, 3.5, -9.7)?.color).toBe(7);
    const winglet = paintPlan(typeOf('B738'), true);
    expect(paintAt(livery, winglet, tail, -5, 5, 17.8)?.color).toBe(8);
    expect(paintAt(livery, winglet, wing, -3, 4.2, 15)?.color).toBe(wingGrey);
  });

  it('marks doors on the port side, and to starboard on airliners alone', () => {
    const door = (id: string, side: number) => {
      const p = paintPlan(typeOf(id), true);
      const { x, sill, top } = p.doors[0]!;
      return paintAt(livery, p, skin, x, (sill + top) / 2, side * p.cabin[2] * 0.95)!.door;
    };
    expect([door('B789', -1), door('B789', 1)]).toEqual([true, true]);
    expect([door('AT76', -1), door('AT76', 1)]).toEqual([true, false]);
  });
});

it.each(aircraftTypes.filter((t) => modelInfo(t.id) && t.class !== 'helicopter'))(
  '$name: the measured fin and winglets are where the model has them',
  async (type) => {
    const model = (await loader.load(type.id, type.lengthM, 0))!;
    const plan = paintPlan(type, true);
    const { fin, cabin } = plan;
    const p = model.lods[0]!.parts.find((part) => part.name === 'tail')!.geometry.getAttribute(
      'position',
    );
    let top = 0,
      tips = 0;
    for (let i = 0; i < p.count; i++) {
      if (Math.abs(p.getZ(i)) < cabin[2]) top = Math.max(top, p.getY(i));
      else if (Math.abs(p.getZ(i)) > plan.tipZ) tips++;
    }
    expect(Math.abs(top - fin.top)).toBeLessThan(0.05);
    expect(tips > 0).toBe(plan.tipZ < type.spanM);
    // The root follows the crown aft of its front, above the cabin's middle and below the fin.
    const crown = cabin[0] + cabin[1];
    for (const y of fin.root) expect(Math.abs(y - crown)).toBeLessThan(cabin[1]);
  },
);

it('extends an edge under the band that shares it, so no body colour shows between', () => {
  const table = new PaintTable();
  const row = table.scheme(livery);
  expect(table.scheme({ ...livery })).toBe(row);
  const data = table.texture.image.data as Float32Array;
  // The belly reaches up under the first stripe by at most that stripe's width.
  expect(data[(row * 32 + 1) * 4 + 3]).toBeCloseTo(0.1);
  for (const scheme of schemes) expect(table.scheme(scheme)).toBeGreaterThan(row);
  expect(table.texture.version).toBe(1 + schemes.length);
});

it('draws a type in any number of liveries with one draw per part and level', async () => {
  await loader.load('B738', 39.5, 1);
  const flown = schemes.slice(0, 12);
  const aircraft = new Aircraft3D(0, loader, undefined, (r) => flown[Number(r)]!);
  const poses = flown.map((_, i): AircraftPose => ({
    id: i + 1,
    registration: String(i),
    typeId: 'B738',
    x: i * 50,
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
  }));
  aircraft.update(poses, 0);
  aircraft.animate(0, 0);
  const camera = new PerspectiveCamera(35, 1.6, 1, 20000);
  const draws = (distance: number) => {
    camera.position.set(300, distance, 0.01);
    camera.lookAt(300, 0, 0);
    camera.updateMatrixWorld();
    aircraft.setDetail(camera, 0.00063);
    return aircraft.group
      .getObjectByName('aircraft-batches')!
      .children.filter((o): o is InstancedMesh => o instanceof InstancedMesh && o.visible);
  };
  for (const distance of [15_000, 2_000]) {
    const meshes = draws(distance);
    // The airframe, its outline, and the main and nose gear.
    expect(meshes).toHaveLength(4);
    expect(meshes.every((mesh) => mesh.count === flown.length)).toBe(true);
    const painted = meshes.filter((mesh) => mesh.geometry.getAttribute('paintRows'));
    const rows = painted[0]!.geometry.getAttribute('paintRows') as InstancedBufferAttribute;
    expect(new Set(flown.map((_, i) => rows.getX(i))).size).toBe(flown.length);
  }
  expect(aircraft.levels().middle).toBe(flown.length);
});
