import { Box3, Matrix4, PerspectiveCamera, Vector3, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { style } from '../../src/render/style';
import { VehicleDetailView } from '../../src/render3d/vehicle-detail';
import { paint } from '../../src/render3d/vehicle-kit';
import {
  VehicleModelSet,
  vehicleModelClasses,
  vehicleModelHeights,
  vehicleModelIndex,
  vehicleModelNames,
  vehicleRegion,
  type VehicleRegion,
} from '../../src/render3d/vehicle-models';

const models = new VehicleModelSet();
const budgets = {
  near: { car: 2000, van: 2000, truck: 2000, bus: 2800 },
  mid: { car: 700, van: 700, truck: 900, bus: 1100 },
} as const;

/** The body's extent in metres: the triangles before the mirrors, scaled by the drawn size. */
function bodySize(geometry: BufferGeometry, i: number) {
  const { lengthM, widthM } = style.vehicleClasses[vehicleModelClasses[i]!];
  const position = geometry.getAttribute('position');
  const box = new Box3();
  const v = new Vector3();
  for (let k = 0; k < geometry.userData.bodyTriangles * 3; k++)
    box.expandByPoint(v.fromBufferAttribute(position, k));
  return {
    box,
    size: box
      .getSize(new Vector3())
      .multiply(new Vector3(lengthM, vehicleModelHeights[i]!, widthM)),
  };
}

/** Degrees from horizontal of the glass facing forward (windscreen) or back (rear window). */
function glassRake(geometry: BufferGeometry, facing: 1 | -1) {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const kind = geometry.getAttribute('paint');
  const angles: number[] = [];
  for (let k = 0; k < position.count; k += 3) {
    if (kind.getX(k) !== paint.glass || Math.abs(normal.getZ(k)) > 0.2) continue;
    // Back to metres before measuring the angle.
    const nx = normal.getX(k) / 4.5,
      ny = normal.getY(k) / 1.5;
    if (nx * facing <= 0 || ny <= 0) continue;
    angles.push((Math.atan2(Math.abs(nx), ny) * 180) / Math.PI);
  }
  angles.sort((a, b) => a - b);
  return angles[Math.floor(angles.length / 2)]!;
}

describe('TASK-533 road vehicle models', () => {
  it.each(vehicleModelNames.map((name, i) => ({ name, i })))(
    '$name fits its drawn size and triangle budgets at both levels',
    ({ i }) => {
      const vclass = vehicleModelClasses[i]!;
      const { lengthM, widthM, heightM } = style.vehicleClasses[vclass];
      expect(vehicleModelHeights[i]).toBeCloseTo(
        vehicleModelNames[i] === 'double-decker' ? 4.3 : heightM,
        5,
      );
      for (const level of ['near', 'mid'] as const) {
        const geometry = models[level][i]!;
        const { box, size } = bodySize(geometry, i);
        for (const [actual, expected] of [
          [size.x, lengthM],
          [size.y, vehicleModelHeights[i]!],
          [size.z, widthM],
        ] as const)
          expect(Math.abs(actual / expected - 1)).toBeLessThanOrEqual(0.02);
        expect(Math.abs(box.max.x)).toBeLessThan(0.002);
        expect(box.min.y).toBeGreaterThanOrEqual(0);
        expect(box.min.y).toBeLessThan(0.01);
        const triangles = geometry.getAttribute('position').count / 3;
        expect(triangles).toBeLessThanOrEqual(budgets[level][vclass]);
        const normals = geometry.getAttribute('normal');
        for (let j = 0; j < normals.count; j++)
          expect(Math.hypot(normals.getX(j), normals.getY(j), normals.getZ(j))).toBeCloseTo(1, 4);
      }
      expect(models.mid[i]!.getAttribute('position').count).toBeLessThan(
        models.near[i]!.getAttribute('position').count / 2,
      );
    },
  );

  it('picks a stable model per id from the region mix of its class', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => i + 1);
    const seen = (region: VehicleRegion, vclass: number) =>
      new Set(ids.map((id) => vehicleModelNames[vehicleModelIndex(vclass, id, region)]));
    expect(seen('eu', 0)).toEqual(new Set(['sedan', 'hatchback', 'estate', 'suv']));
    expect(seen('na', 0)).toEqual(new Set(['sedan', 'hatchback', 'suv', 'pickup']));
    expect(seen('eu', 2)).toEqual(new Set(['truck-box', 'truck-curtain']));
    expect(seen('na', 2)).toEqual(new Set(['truck-conventional']));
    expect(seen('eu', 3)).toEqual(new Set(['bus']));
    expect(seen('uk', 3)).toEqual(new Set(['bus', 'double-decker']));
    for (const region of ['eu', 'uk', 'na'] as const) {
      const models = ids.map((id) => vehicleModelIndex(0, id, region));
      expect([...ids].reverse().map((id) => vehicleModelIndex(0, id, region))).toEqual(
        [...models].reverse(),
      );
      for (const vclass of [0, 1, 2, 3])
        for (const id of ids.slice(0, 50))
          expect(vehicleModelClasses[vehicleModelIndex(vclass, id, region)]).toBe(
            ['car', 'van', 'truck', 'bus'][vclass],
          );
    }
    const doubleDeck = ids.filter(
      (id) => vehicleModelNames[vehicleModelIndex(3, id, 'uk')] === 'double-decker',
    );
    expect(doubleDeck.length / ids.length).toBeCloseTo(0.65, 1);
  });

  it('reads the region from the marking theme, which follows the place', () => {
    const geo = (lon: number, lat: number) =>
      ({ bbox: [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01] }) as never;
    expect(vehicleRegion({ geo: geo(11.57, 48.14) })).toBe('eu');
    expect(vehicleRegion({ geo: geo(-1.08, 53.96) })).toBe('uk');
    expect(vehicleRegion({ geo: geo(-75.16, 39.95) })).toBe('na');
    expect(vehicleRegion({ markingTheme: 'uk' })).toBe('uk');
    expect(vehicleRegion({})).toBe('eu');
  });

  it('rakes the cars as their body styles: sedans and hatchbacks apart at the back', () => {
    const rake = (name: string, facing: 1 | -1) =>
      glassRake(models.near[vehicleModelNames.indexOf(name)]!, facing);
    for (const name of ['sedan', 'hatchback', 'estate', 'suv']) {
      expect(rake(name, 1)).toBeGreaterThan(25);
      expect(rake(name, 1)).toBeLessThan(40);
    }
    expect(rake('sedan', -1)).toBeLessThan(40);
    expect(rake('hatchback', -1)).toBeGreaterThan(55);
    expect(rake('hatchback', -1)).toBeLessThan(65);
    expect(rake('estate', -1)).toBeGreaterThan(65);
    expect(rake('suv', -1)).toBeGreaterThan(65);
  });

  it('puts bus doors and the van sliding door on both kerbs, to be drawn on one', () => {
    for (const name of ['bus', 'double-decker', 'van']) {
      const kerb = models.near[vehicleModelNames.indexOf(name)]!.getAttribute('paint');
      const sides = new Set<number>();
      for (let k = 0; k < kerb.count; k++) sides.add(kerb.getY(k));
      expect(sides).toEqual(new Set([0, 1, -1]));
    }
  });

  it('draws near models close, mid models at street depth, boxes beyond and culls off-camera', () => {
    const camera = new PerspectiveCamera(45, 1, 0.2, 5000);
    const view = new VehicleDetailView();
    const pose = new Matrix4().makeScale(4.5, 1.5, 1.8);
    camera.updateMatrixWorld();
    view.update(camera, 2, 60);
    expect(view.active).toBe(false);
    expect(view.update(camera, 8, 60)).toBe(true);
    expect(view.level(pose.setPosition(0, 0, -20), false)).toBe(2);
    expect(view.level(pose.setPosition(0, 0, -60), false)).toBe(1);
    expect(view.level(pose.setPosition(0, 0, -100), true)).toBe(0);
    expect(view.level(pose.setPosition(500, 0, -60), false)).toBe(-1);
    expect(view.update(camera, 8, 60)).toBe(false);
  });
});
