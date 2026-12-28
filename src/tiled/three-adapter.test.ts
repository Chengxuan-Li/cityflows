import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { decodeTile3d, encodeTile3d, FAR3D_KIND } from './geometry3d';
import { cutFarLayer, toBufferGeometry } from './three-adapter';

/** A far layer's geometry: one triangle a building, each vertex carrying its building's middle. */
function farGeometry(middles: [number, number][]) {
  const g = new BufferGeometry();
  const position: number[] = [],
    centre: number[] = [];
  for (const [x, z] of middles)
    for (const [dx, dz] of [
      [0, 0],
      [5, 0],
      [0, 5],
    ] as const) {
      position.push(x + dx, 3, z + dz);
      centre.push(x, z, 10, 0);
    }
  g.setAttribute('position', new BufferAttribute(Float32Array.from(position), 3));
  g.setAttribute('farCentre', new BufferAttribute(Float32Array.from(centre), 4));
  g.setIndex(Array.from({ length: middles.length * 3 }, (_, i) => i));
  return g;
}

describe('the three adapter', () => {
  it("cuts the far layer by each piece's middle, and its tiles draw as three geometries", () => {
    const buildings = farGeometry([
      [100, 100],
      [2100, 100],
      [150, 120],
    ]);
    const roads = farGeometry([[100, 2100]]);
    const cut = cutFarLayer({ buildings, roads }, { x: 0, z: 0 }, 2000);
    expect([...cut.keys()].sort()).toEqual(['0-0', '0-1', '1-0']);
    const first = cut.get('0-0')!;
    expect(first.meshes.farBuildings!.index!.array.length).toBe(6);
    expect(cut.get('0-1')!.meshes.farRoads!.attributes.position!.array.length).toBe(9);
    // A three BufferGeometry is a mesh source by its fields.
    const tile = decodeTile3d(
      encodeTile3d(FAR3D_KIND, [0, 0], { x: 0, z: 0 }, { farBuildings: buildings }).bytes,
    );
    const geometry = toBufferGeometry(tile.meshes.farBuildings!);
    expect(geometry.getAttribute('position').count).toBe(9);
    expect(geometry.getAttribute('farCentre').getX(3)).toBe(2100);
    expect(geometry.index!.count).toBe(9);
  });
});
