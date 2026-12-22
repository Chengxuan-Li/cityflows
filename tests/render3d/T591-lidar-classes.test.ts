import { DataTexture, PerspectiveCamera, type Points, type ShaderMaterial } from 'three';
import { describe, expect, test } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import { readLas } from '../../src/importers/lidar/las';
import {
  asprsTable,
  checkSidecar,
  countCodes,
  mergeTables,
  pairSidecars,
  parseSidecar,
  sidecarOf,
  type ClassEntry,
} from '../../src/importers/lidar/sidecar';
import { lonLatToUtm } from '../../src/importers/lidar/utm';
import type { DebugPalette } from '../../src/render/debug-geometry';
import { defaultLidar, lidarClassKeys } from '../../src/render/debug-settings';
import {
  lidarDetail,
  LidarPoints,
  placeLas,
  tileCloud,
  type LidarCloud,
} from '../../src/render3d/lidar-points';
import { lasFile, type LasPoint } from './las-file';

// TASK-591: the LiDAR view's classes come from a sidecar beside each survey: a byte a LAS point,
// carried with its point through placing (points outside the city dropped) and tiling, and the
// table that names and colours the codes.

const ithaca = createGeoReference({ lon: -76.4985, lat: 42.4425 });
const source = { classifier: 'test', version: '1', sources: 'abc' };
const table: ClassEntry[] = [
  ...asprsTable,
  { code: 64, key: 'roof', name: 'Building roof', colour: '#e53935', parent: 6 },
];

/** 6,000 points on a 400 m square about the origin, each with its LAS index in its elevation
 * (200 m plus a centimetre an index), every eleventh 5 km east: outside the city. */
function survey() {
  const [e0, n0] = lonLatToUtm(18, ithaca.origin);
  const points: LasPoint[] = Array.from({ length: 6000 }, (_, i) => ({
    e: e0 - 200 + ((i * 37) % 400) + (i % 11 === 0 ? 5000 : 0),
    n: n0 - 200 + ((i * 53) % 400),
    z: 200 + i * 0.01,
    classification: i % 3 ? 1 : 2,
  }));
  // Codes as a classifier gives them: a few classes, unevenly.
  const classes = Uint8Array.from(
    points,
    (_, i) => [2, 2, 5, 6, 64, 1, 2][(i * 5 + (i >> 4)) % 7]!,
  );
  return { las: readLas(lasFile(points)), classes };
}
const frame = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };

describe('T591 sidecar', () => {
  const { classes } = survey();
  const sidecar = sidecarOf('downtown.las', classes, source, table);
  const text = JSON.stringify(sidecar);

  test('written and read back; its .bin checked against it and the survey', () => {
    expect(sidecar.points).toBe(6000);
    expect(Object.values(sidecar.counts).reduce((a, b) => a + b)).toBe(6000);
    expect(parseSidecar(text, 'downtown.classes.json')).toEqual(sidecar);
    expect(() => checkSidecar(sidecar, classes, 6000, 'downtown.classes.bin')).not.toThrow();
    expect(() => checkSidecar(sidecar, classes, 6001, 'downtown.classes.bin')).toThrow(
      'downtown.classes.bin has 6000 classes for 6001 points of downtown.las',
    );
    const changed = classes.slice();
    changed[0] = changed[0] === 2 ? 5 : 2;
    expect(() => checkSidecar(sidecar, changed, 6000, 'downtown.classes.bin')).toThrow(
      /downtown\.classes\.bin has \d+ points of code \d+; its \.json counts \d+/,
    );
  });

  test('each fault in the .json is named', () => {
    const faulty = (change: object) =>
      parseSidecar(JSON.stringify({ ...sidecar, ...change }), 'x.classes.json');
    expect(() => parseSidecar('{', 'x.classes.json')).toThrow('x.classes.json is not JSON');
    expect(() => faulty({ format: 'v0' })).toThrow('x.classes.json: "format" must be');
    expect(() => faulty({ points: 5 })).toThrow('"counts" add up to 6000, not "points" (5)');
    expect(() => faulty({ counts: { ...sidecar.counts, 99: 0 } })).toThrow(
      'code 99 is counted but not in "table"',
    );
    expect(() => faulty({ table: [{ ...table[0], colour: 'red' }] })).toThrow(
      'table entry 1 needs a code 0 to 255, a key, a name and a colour #rrggbb',
    );
    expect(() => faulty({ table: [table[0], table[0]] })).toThrow('"table" lists a code twice');
    expect(() => faulty({ source: { classifier: 'x' } })).toThrow('"source" needs');
  });

  test('class files are paired with their surveys by name; a missing one is named', () => {
    const f = (name: string) => ({ name });
    expect(pairSidecars([f('a.las'), f('b.las')])).toEqual({
      las: [f('a.las'), f('b.las')],
      classes: null,
    });
    expect(
      pairSidecars(
        [f('b.classes.json'), f('a.las'), f('b.las'), f('a.classes.bin')].concat([
          f('a.classes.json'),
          f('b.classes.bin'),
        ]),
      ).classes,
    ).toEqual([
      { table: f('a.classes.json'), points: f('a.classes.bin') },
      { table: f('b.classes.json'), points: f('b.classes.bin') },
    ]);
    expect(() =>
      pairSidecars([f('a.las'), f('b.las'), f('a.classes.bin'), f('a.classes.json')]),
    ).toThrow('b.las has no class files (b.classes.bin and .classes.json)');
    expect(() => pairSidecars([f('a.las'), f('a.classes.bin')])).toThrow(
      'a.las needs both a.classes.bin and a.classes.json',
    );
    expect(() => pairSidecars([f('a.las'), f('c.classes.bin'), f('c.classes.json')])).toThrow(
      'c.classes.json has no survey c.las with it',
    );
    expect(() => pairSidecars([f('a.laz')])).toThrow('a.laz is not a survey (.las) or its classes');
  });

  test("surveys' tables merge by code; two naming a code differently are an error", () => {
    const other = { ...sidecar, table: [table[1]!, table[0]!] };
    expect(
      mergeTables([
        { sidecar, file: 'a.classes.json' },
        { sidecar: other, file: 'b.classes.json' },
      ]).map((e) => e.code),
    ).toEqual(table.map((e) => e.code));
    const renamed = { ...sidecar, table: [{ ...table[0]!, name: 'Unclassified' }] };
    expect(() =>
      mergeTables([
        { sidecar, file: 'a.classes.json' },
        { sidecar: renamed, file: 'b.classes.json' },
      ]),
    ).toThrow('a.classes.json and b.classes.json describe class 1 differently');
  });
});

describe('T591 the class byte through placing and tiling', () => {
  const { las, classes } = survey();
  const placed = placeLas(las, ithaca, frame, classes);
  const cloud = tileCloud([placed, placeLas(las, ithaca, frame, classes)], ithaca.origin, []);
  const lasIndex = (elevation: number) => Math.round((elevation - 200) / 0.01);

  test('each point keeps the byte at its LAS index; points outside the city are dropped', () => {
    expect(placed.count).toBe(6000 - Math.ceil(6000 / 11));
    for (let k = 0; k < placed.count; k++)
      expect(placed.cls![k]).toBe(classes[lasIndex(placed.z[k]!)]);
    expect(cloud.count).toBe(2 * placed.count);
    const seen = new Uint32Array(6000);
    for (let k = 0; k < cloud.count; k++) {
      const i = lasIndex(cloud.position[k * 3 + 1]!);
      expect(i % 11).not.toBe(0);
      expect(cloud.cls![k]).toBe(classes[i]);
      seen[i]!++;
    }
    expect([...seen].every((n, i) => n === (i % 11 ? 2 : 0))).toBe(true);
  });

  test("the tiles' class counts, the legend's, are the kept points' bytes", () => {
    const kept = countCodes(
      Uint8Array.from({ length: 6000 }, (_, i) => (i % 11 ? classes[i]! : 255)),
    );
    const legend = new Uint32Array(256);
    for (const tile of cloud.tiles) tile.classes!.forEach((n, c) => (legend[c]! += n));
    for (let c = 0; c < 255; c++) expect(legend[c]).toBe(2 * kept[c]!);
    expect(legend[255]).toBe(0);
  });

  test('without a sidecar nothing of it is there', () => {
    const plain = tileCloud([placeLas(las, ithaca, frame)], ithaca.origin, []);
    expect(plain.cls).toBeUndefined();
    expect(plain.tiles.every((t) => !t.classes)).toBe(true);
    expect(plain.position).toEqual(tileCloud([placed], ithaca.origin, []).position);
  });
});

describe('T591 the drawn classes', () => {
  const { las, classes } = survey();
  const cloud: LidarCloud = {
    ...tileCloud([placeLas(las, ithaca, frame, classes)], ithaca.origin, []),
    table,
  };
  const counts = countCodes(cloud.cls!);
  const groups = lidarClassKeys.length;
  const near = new Float64Array(cloud.tiles.length).fill(1);
  const shown = lidarClassKeys.map(() => false);

  test('the level of detail counts the shown classes alone; hiding one drops exactly it', () => {
    const out = new Uint32Array(cloud.tiles.length * groups);
    const all = [1, 2, 5, 6, 64];
    // The survey's groups play no part with classes: every group is drawn.
    expect(lidarDetail(cloud.tiles, near, shown, 1e7, out, all)).toBe(cloud.count);
    expect(out.reduce((a, b) => a + b)).toBe(cloud.count);
    expect(lidarDetail(cloud.tiles, near, shown, 1e7, out, [1, 2, 5, 6])).toBe(
      cloud.count - counts[64]!,
    );
    expect(lidarDetail(cloud.tiles, near, shown, 1e7, out, [])).toBe(0);
    expect(out.every((n) => n === 0)).toBe(true);
    // Within the budget, which the shown classes alone fill.
    expect(counts[64]).toBeGreaterThan(500);
    const drawn = lidarDetail(cloud.tiles, near, shown, 400, out, [64]);
    expect(drawn).toBeLessThanOrEqual(400);
    expect(drawn).toBeGreaterThan(350);
  });

  test('the shader looks each class up in a table: colour, shown, and only with classes', () => {
    const palette: DebugPalette = {
      ink: { blue: 1, teal: 2, green: 3, amber: 4, red: 5, purple: 6, pink: 7, grey: 8 },
      halo: 0xffffff,
      ramp: [1, 2, 3, 4, 5],
    };
    const camera = new PerspectiveCamera(45, 1.6, 1, 5000);
    camera.position.set(0, 1200, 900);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const view = new LidarPoints(cloud);
    const material = (view.scene.children[0] as Points).material as ShaderMaterial;
    expect(material.defines).toEqual({ CLASSES: '' });
    const lookup = material.uniforms.classTable!.value as DataTexture;
    const at = (code: number) => [...lookup.image.data!.slice(code * 4, code * 4 + 4)];

    expect(view.update(camera, { ...defaultLidar, colour: 'ours' }, palette)).toBe(cloud.count);
    expect(material.uniforms.mode!.value).toBe(3);
    expect(at(64)).toEqual([0xe5, 0x39, 0x35, 255]);
    expect(at(2)).toEqual([0xa1, 0x88, 0x7f, 255]);
    const hidden = { ...defaultLidar, colour: 'ours' as const, hidden: [2, 64] };
    expect(view.update(camera, hidden, palette)).toBe(cloud.count - counts[2]! - counts[64]!);
    expect(at(64)[3]).toBe(0);
    expect(at(2)[3]).toBe(0);
    expect(at(5)[3]).toBe(255);
    view.dispose();

    const plain = new LidarPoints(tileCloud([placeLas(las, ithaca, frame)], ithaca.origin, []));
    const plainMaterial = (plain.scene.children[0] as Points).material as ShaderMaterial;
    expect(plainMaterial.defines).toEqual({});
    expect(plainMaterial.uniforms.classTable).toBeUndefined();
    // "Our classes" without sidecars colours by the survey's.
    plain.update(camera, { ...defaultLidar, colour: 'ours', hidden: [2] }, palette);
    expect(plainMaterial.uniforms.mode!.value).toBe(0);
    plain.dispose();
  });
});
