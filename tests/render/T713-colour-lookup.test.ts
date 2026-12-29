import { Mesh, MeshLambertMaterial, ShaderLib } from 'three';
import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { vertexColours } from '../../src/render3d/building-palette';
import { buildContext, buildingMaterial } from '../../src/render3d/context';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import type { ContextFeature } from '../../src/schema';

// TASK-713: the building geometries index a palette of each owner's colours.

type Building = Extract<ContextFeature, { kind: 'area' }>;
const square = (x: number, y: number, size: number): Vec2[] => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
  { x, y },
];
const features: Building[] = [
  { kind: 'area', class: 'building', rings: [square(0, 0, 12)], heightM: 9 },
  {
    kind: 'area',
    class: 'building',
    rings: [square(100, 0, 14)],
    heightM: 12,
    colour: '#a03020',
    roof: { shape: 'gabled', colour: '#203040' },
  },
  // A part with its own colour over the outline.
  {
    kind: 'area',
    class: 'building',
    rings: [square(200, 0, 20)],
    heightM: 6,
    parts: [{ rings: [square(204, 4, 8)], heightM: 15, minHeightM: 6, colour: '#40a060' }],
  },
];

/** Which square a vertex stands over: 0, 1 or 2. */
const ownerAt = (x: number) => Math.floor((x + 10) / 100);

test('T713 each building indexes its own entries, which hold the colours it was painted', () => {
  const context = buildContext(features);
  const { palette } = context;
  expect(palette.owners.map((owner) => owner.feature)).toEqual([
    features[0],
    features[1],
    features[2],
  ]);
  let next = 1;
  for (const owner of palette.owners) {
    expect(owner.first).toBe(next);
    expect(owner.count).toBeGreaterThan(0);
    next += owner.count;
  }
  for (const geometry of [context.buildings, context.detailedBuildings]) {
    expect(geometry.getAttribute('color')).toBeUndefined();
    const index = geometry.getAttribute('colourIndex');
    const position = geometry.getAttribute('position');
    for (let v = 0; v < index.count; v++) {
      const { first, count } = palette.owners[ownerAt(position.getX(v))]!;
      expect(index.getX(v)).toBeGreaterThanOrEqual(first);
      expect(index.getX(v)).toBeLessThan(first + count);
    }
  }
  // The mapped colours are the second building's own; the part's, the third's.
  const colours = vertexColours(palette, context.detailedBuildings);
  const position = context.detailedBuildings.getAttribute('position');
  const seen = (owner: number) => {
    const set = new Set<string>();
    for (let v = 0; v < position.count; v++)
      if (ownerAt(position.getX(v)) === owner) set.add(colours.slice(v * 3, v * 3 + 3).join());
    return set;
  };
  const [plain, mapped, parted] = [seen(0), seen(1), seen(2)];
  expect(mapped.size).toBeGreaterThanOrEqual(2);
  expect([...mapped].some((c) => plain.has(c))).toBe(false);
  expect(parted.size).toBeGreaterThan(plain.size);
  context.buildings.dispose();
  context.detailedBuildings.dispose();
  context.ground.dispose();
});

test('T713 writing one owner’s entries recolours its vertices and no others', () => {
  const context = buildContext(features);
  const { palette } = context;
  const before = vertexColours(palette, context.detailedBuildings);
  const data = palette.texture.image.data as Float32Array;
  const { first, count } = palette.owners[1]!;
  for (let k = first; k < first + count; k++) data.set([1, 0.5, 0, 1], k * 4);
  const after = vertexColours(palette, context.detailedBuildings);
  const position = context.detailedBuildings.getAttribute('position');
  for (let v = 0; v < position.count; v++) {
    const colour = Array.from(after.slice(v * 3, v * 3 + 3));
    if (ownerAt(position.getX(v)) === 1) expect(colour).toEqual([1, 0.5, 0]);
    else expect(colour).toEqual(Array.from(before.slice(v * 3, v * 3 + 3)));
  }
  context.buildings.dispose();
  context.detailedBuildings.dispose();
  context.ground.dispose();
});

test('T713 the material looks the index up; the guessed roofs keep their own colours', () => {
  const context = buildContext(features);
  const material = buildingMaterial(0x334455, context.palette);
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: ShaderLib.lambert.vertexShader,
    fragmentShader: ShaderLib.lambert.fragmentShader,
    defines: {},
  };
  material.onBeforeCompile(shader as never, undefined as never);
  expect(shader.uniforms.buildingPalette!.value).toBe(context.palette.texture);
  expect(shader.vertexShader).toContain('texelFetch(buildingPalette');
  expect(shader.vertexShader.indexOf('#include <color_vertex>')).toBeLessThan(
    shader.vertexShader.indexOf('texelFetch(buildingPalette'),
  );

  const roofs = guessedRoofs(
    context.roofs,
    features,
    { x: 0, y: 0 },
    5000,
    new MeshLambertMaterial(),
  );
  const mesh = roofs.group.children[0] as Mesh;
  expect(roofs.count).toBeGreaterThan(0);
  const index = mesh.geometry.getAttribute('colourIndex');
  expect(index.count).toBe(mesh.geometry.getAttribute('position').count);
  expect(Array.from(index.array).every((entry) => entry === 0)).toBe(true);
  expect(mesh.geometry.getAttribute('color')).toBeDefined();
  roofs.dispose();
  context.buildings.dispose();
  context.detailedBuildings.dispose();
  context.ground.dispose();
});
