import { beforeAll, describe, expect, it } from 'vitest';
import { Vector4 } from 'three';
import { buildTile } from '../../src/earth/build';
import type { TileFeatures } from '../../src/earth/contract';
import { linesOf, origin, sourceOf } from '../../src/earth/page/building-card';
import { mappedRoofs } from '../../src/earth/page/mapped-roofs';
import { buildingOfVertices, hitOf, onePixel } from '../../src/earth/page/picking';
import { plain } from '../../src/earth/rules';
import { explainBuilding, type Explained } from '../../src/earth/rules/explain';
import type { ContextAreaFeature } from '../../src/schema/city';
import { freiburgTile } from './freiburg-tile';

let tile: TileFeatures;
beforeAll(async () => {
  const whole = await freiburgTile();
  tile = { ...whole, features: whole.features.slice(0, 400) };
});

describe('the building under the pointer', () => {
  it('is told by any corner of its triangles, at every level', () => {
    for (const detail of ['light', 'town'] as const) {
      const { meshes, ids } = buildTile(tile, plain, { detail });
      const seen = new Set<string>();
      for (const mesh of meshes) {
        const of = buildingOfVertices(mesh);
        if (!mesh.owner) {
          expect(of).toBeUndefined();
          continue;
        }
        mesh.index.forEach((vertex, i) => {
          // As the graphics card writes it into a pixel, for the fourth tile.
          const number = of![vertex]!;
          const hit = hitOf([number % 256, Math.floor(number / 256), 4, 255]);
          const owner = mesh.owner![Math.floor(i / 3)]!;
          if (hit?.tile !== 3 || hit.building !== owner) throw new Error(`${detail} ${i}`);
          seen.add(ids[owner]!);
        });
      }
      expect(seen.size, detail).toBe(ids.length);
    }
  });

  it('is none on the ground and on a tree', () => {
    expect(hitOf([0, 0, 0, 255])).toBeUndefined();
    expect(hitOf([0, 0, 4, 255])).toBeUndefined();
  });

  it('is looked for in the pixel that was clicked', () => {
    const view = { width: 1600, height: 900 };
    const pixel = onePixel({ x: 400.2 / 1600, y: 100.7 / 900 }, view);
    const seen = (x: number, y: number) =>
      new Vector4((x / 1600) * 2 - 1, 1 - (y / 900) * 2, 0.5, 1).applyMatrix4(pixel);
    const [corner, middle, other] = [seen(400, 100), seen(400.5, 100.5), seen(401, 101)];
    expect([corner.x, corner.y, middle.x, middle.y].map((n) => +n.toFixed(6) + 0)).toEqual([
      -1, 1, 0, 0,
    ]);
    expect([other.x, other.y, other.z].map((n) => +n.toFixed(6))).toEqual([1, -1, 0.5]);
  });
});

const building = (more: Partial<ContextAreaFeature> = {}): ContextAreaFeature => ({
  ...{ kind: 'area', class: 'building', rings: [], ref: 'overture:building/08b1#1' },
  ...more,
});

describe("the building's card", () => {
  it('names the source of each mapped value', () => {
    const said: Explained = {
      heightM: { value: 12.04, from: 'mapped' },
      roofShape: { value: 'half-hipped', from: 'mapped' },
      roofPitchDeg: { from: 'mapped' },
      roofColour: { from: 'mapped' },
      wallColour: { value: '#c8b9a0', from: 'mapped' },
      rules: { name: 'x' },
    };
    const lines = linesOf(
      said,
      building({
        heightM: 12.04,
        roof: { shape: 'half-hipped', heightM: 3.5, material: 'roof_tiles' },
        sources: { rings: { source: 'osm:way/12' }, heightM: { source: 'A survey' } },
      }),
      'x',
    );
    expect(lines).toEqual([
      { name: 'Height', value: '12 m', from: 'from A survey' },
      { name: 'Roof shape', value: 'Half hipped', from: 'mapped (OpenStreetMap)' },
      { name: 'Roof pitch', value: 'Roof 3.5 m high', from: 'mapped (OpenStreetMap)' },
      { name: 'Roof colour', value: 'Roof tiles', from: 'mapped (OpenStreetMap)' },
      { name: 'Wall colour', value: '#c8b9a0', colour: '#c8b9a0', from: 'mapped (OpenStreetMap)' },
    ]);
  });

  it('does not call mapped what a machine worked out', () => {
    expect(
      [
        'osm:way/1',
        'Microsoft ML Buildings',
        'Google Open Buildings',
        'USGS Lidar',
        'constructor',
      ].map(origin),
    ).toEqual([
      'mapped (OpenStreetMap)',
      'estimated (Microsoft ML Buildings)',
      'estimated (Google Open Buildings)',
      'from USGS Lidar',
      'from constructor',
    ]);
  });

  it('names the rule as the page does, and says what was generated', () => {
    const rule = 'Somewhere (a visitor’s rules)';
    const said: Explained = {
      heightM: { value: 6, from: 'rule' },
      roofShape: { value: 'flat', from: 'rule' },
      roofPitchDeg: { from: 'generator' },
      roofColour: { value: '#b8b4ac', from: 'rule' },
      wallColour: { from: 'generator' },
      rules: { name: 'what they call themselves' },
    };
    expect(linesOf(said, building(), rule)).toEqual([
      { name: 'Height', value: '6 m', from: `rule: ${rule}` },
      { name: 'Roof shape', value: 'Flat', from: `rule: ${rule}` },
      { name: 'Roof pitch', value: 'None', from: 'the roof is flat' },
      { name: 'Roof colour', value: '#b8b4ac', colour: '#b8b4ac', from: `rule: ${rule}` },
      { name: 'Wall colour', from: 'generated' },
    ]);
  });

  it('links to the object in OpenStreetMap where there is one', () => {
    expect(sourceOf(building({ sources: { rings: { source: 'osm:way/291779618' } } }))).toEqual({
      overture: '08b1',
      osm: { name: 'way 291779618', href: 'https://www.openstreetmap.org/way/291779618' },
    });
    const other = building({ sources: { rings: { source: 'Microsoft ML Buildings' } } });
    expect(sourceOf(other)).toEqual({ overture: '08b1', dataset: 'Microsoft ML Buildings' });
    expect(sourceOf(building({ ref: 'openfreemap:building/1-2' }))).toEqual({});
    const bad = building({ sources: { rings: { source: 'osm:way/1?x=javascript:' } } });
    expect(sourceOf(bad).osm).toBeUndefined();
  });
});

it('counts the roofs that the card calls mapped', () => {
  const whole = tile.features.filter(
    (f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building' && !f.parts,
  );
  const said = whole.filter((f) => explainBuilding(f, plain, tile).roofShape.from === 'mapped');
  expect(said.length).toBeGreaterThan(20);
  expect(mappedRoofs({ ...tile, features: whole })).toEqual(new Set(said.map(({ ref }) => ref)));
  // A part's own shape counts also where the outline's was filled in, and a filled-in one does not.
  const roof = { shape: 'flat' as const };
  const one = building({ ref: 'a', roof, parts: [{ rings: [], ref: 'a:1', roof }] });
  const of = (...roofShapeUnmapped: string[]) =>
    mappedRoofs({ features: [one], roofShapeUnmapped }).size;
  expect([of('a'), of('a:1'), of('a', 'a:1')]).toEqual([1, 1, 0]);
});
