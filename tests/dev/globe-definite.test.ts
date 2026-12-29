// Prototype (not for main): no corner of the near detail lies nowhere. A triangle whose corners lie on
// one line has no height between them (src/render3d/markings.ts `triangleHeight` divides by its area), so
// the paint of a gore over one gets corners at NaN, or hundreds of kilometres up where the area is a
// rounding error: dev/globe/quarters.ts `definite` takes such triangles out, and dev/globe/pack.ts
// `nowhereIn` finds what is left.
import {
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
} from 'three';
import { describe, expect, it } from 'vitest';
import { Packer, nowhereIn } from '../../dev/globe/pack';
import { definite } from '../../dev/globe/quarters';
import { triangleHeight } from '../../src/render3d/markings';

/** The gore triangle of 14/14548/6451 whose paint had no height: its corners lie on one line. */
const flat = {
  points: [
    { x: 646.0944999999999, y: 769.7782500000001 },
    { x: 647.269, y: 769.3575000000001 },
    { x: 646.68175, y: 769.5678750000001 },
  ],
  heights: [57.819, 57.823, 57.821],
} as unknown as Parameters<typeof triangleHeight>[0];
/** One like it, whose area is a rounding error. */
const almost = {
  points: [
    { x: 600, y: 700 },
    { x: 601.7617499999999, y: 699.368875 },
    { x: 601.1745, y: 699.57925 },
  ],
  heights: [57.819, 57.823, 57.821],
} as unknown as typeof flat;
const sound = {
  points: [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 0, y: 2 },
  ],
  heights: [1, 2, 3],
} as unknown as typeof flat;

/** The paint over some gore triangles, as the app makes it: its corners are rounded to five decimals. */
function paint(...triangles: (typeof flat)[]) {
  const corners = triangles.flatMap((triangle) =>
    triangle.points
      .map(({ x, y }) => ({ x: Number(x.toFixed(5)), y: Number(y.toFixed(5)) }))
      .flatMap((p) => [p.x, triangleHeight(triangle, p), p.y]),
  );
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(corners), 3))
    .setAttribute('paintLine', new BufferAttribute(new Float32Array(corners.length).fill(7), 3));
}
const places = (geometry: BufferGeometry) => [...geometry.getAttribute('position').array];

describe('paint over a gore triangle without an area', () => {
  it('goes, and the rest stays as it was', () => {
    const made = definite(paint(sound, flat, sound));
    expect(places(made).every(Number.isFinite)).toBe(true);
    expect(made.index!.count).toBe(6);
    expect(places(made)).toEqual(places(paint(sound, sound)));
    expect([...made.getAttribute('paintLine').array]).toEqual(new Array(18).fill(7));
  });

  it('goes where its corners are only absurdly high', () => {
    const made = paint(almost, sound);
    expect(Math.max(...places(made).map(Math.abs))).toBeGreaterThan(100_000);
    expect(places(definite(made))).toEqual(places(paint(sound)));
  });

  it('is not a steep triangle, nor a narrow one', () => {
    const steep = { ...sound, heights: [0, 30, 0] } as unknown as typeof flat;
    const narrow = {
      ...flat,
      heights: [1, 2, 3],
      points: [
        { x: 0, y: 0 },
        { x: 2, y: 0 },
        { x: 0, y: 1e-4 },
      ],
    };
    for (const triangle of [steep, narrow as unknown as typeof flat]) {
      const geometry = paint(triangle);
      expect(definite(geometry)).toBe(geometry);
    }
  });

  it('is looked for in an indexed geometry too', () => {
    const geometry = paint(flat, sound).setIndex([3, 4, 5, 0, 1, 2, 5, 4, 3]);
    geometry.getAttribute('position').setY(0, NaN);
    expect(definite(geometry).index!.count).toBe(6);
  });

  it('leaves paint without such a triangle alone, to the object', () => {
    const geometry = paint(sound);
    expect(definite(geometry)).toBe(geometry);
  });
});

describe('the look at what a part sends', () => {
  const layerOf = (...objects: (Mesh | InstancedMesh)[]) => {
    const packer = new Packer();
    for (const object of objects) packer.add('streets', object);
    return packer.done().layer;
  };
  const named = <T extends Mesh>(name: string, mesh: T) => Object.assign(mesh, { name });
  const material = new MeshBasicMaterial();
  const broken = () => {
    const geometry = paint(sound);
    geometry.getAttribute('position').setY(1, NaN);
    return geometry;
  };

  it('names the layer and the object of a corner that is nowhere', () => {
    const layer = layerOf(
      named('surface', new Mesh(paint(sound), material)),
      named('paint', new Mesh(broken(), material)),
    );
    expect(nowhereIn(layer)).toEqual([
      'streets, object 1 "paint": 1 of 9 numbers of its positions',
    ]);
  });

  it('finds an instance that stands nowhere', () => {
    const lamps = named('lamps', new InstancedMesh(paint(sound), material, 2));
    lamps.setMatrixAt(0, new Matrix4());
    lamps.setMatrixAt(1, new Matrix4().makeTranslation(Infinity, 0, 0));
    expect(nowhereIn(layerOf(lamps))).toEqual([
      'streets, object 0 "lamps": 1 of 32 numbers of its places',
    ]);
  });

  it('has nothing to say of a sound layer', () => {
    expect(nowhereIn(layerOf(new Mesh(paint(sound), material)))).toEqual([]);
  });
});
