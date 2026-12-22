import { DataTexture, PerspectiveCamera, type Points, type ShaderMaterial } from 'three';
import { describe, expect, test } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import { readLas } from '../../src/importers/lidar/las';
import { lidarClasses } from '../../src/importers/lidar/classes';
import {
  asprsTable,
  checkCrowns,
  checkSidecar,
  countCodes,
  declaredCrowns,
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

// TASK-592: TASK-590's classes (codes 64 and up) and its crown ids, a second, optional file beside
// the survey, declared in the .json and carried with each point like the class byte.
describe('T592 codes of 64 and up, and the crown ids', () => {
  const { las } = survey();
  // Every code of TASK-590's table, unevenly; a crown id every third point, from 0 to 39.
  const codes = Uint8Array.from({ length: 6000 }, (_, i) => lidarClasses[(i * 7) % 19]!.code);
  const crowns = Int32Array.from({ length: 6000 }, (_, i) => (i % 3 ? -1 : (i >> 2) % 40));
  const sidecar = sidecarOf('downtown.las', codes, source, lidarClasses, crowns);
  const bytes = (ids: Int32Array) => ids.slice().buffer;

  test("TASK-590's table written and read back; its crown file declared and checked", () => {
    expect(Object.keys(sidecar.counts).map(Number)).toEqual(lidarClasses.map((c) => c.code));
    expect(sidecar.counts['69']).toBeGreaterThan(0);
    expect(sidecar.crowns).toEqual({ file: 'downtown.crowns.bin', count: 40 });
    const read = parseSidecar(JSON.stringify(sidecar), 'downtown.classes.json');
    expect(read).toEqual(sidecar);
    expect(read.table.find((e) => e.code === 66)).toMatchObject({ parent: 6, colour: '#880e4f' });
    expect(() => checkSidecar(read, codes, 6000, 'downtown.classes.bin')).not.toThrow();
    expect(checkCrowns(read, bytes(crowns), 6000, 'downtown.crowns.bin').max).toBe(39);
    expect(() => checkCrowns(read, bytes(crowns), 6001, 'downtown.crowns.bin')).toThrow(
      "downtown.crowns.bin has 24000 bytes; downtown.las's 6001 points need 24004",
    );
    const fewer = crowns.map((id) => (id === 39 ? 38 : id));
    expect(() => checkCrowns(read, bytes(fewer), 6000, 'downtown.crowns.bin')).toThrow(
      'downtown.crowns.bin has 39 crowns; its .json counts 40',
    );
    const below = crowns.slice();
    below[1] = -2;
    expect(() => checkCrowns(read, bytes(below), 6000, 'downtown.crowns.bin')).toThrow(
      'downtown.crowns.bin has a crown id -2',
    );
    expect(() =>
      parseSidecar(
        JSON.stringify({ ...sidecar, crowns: { file: '../a.crowns.bin', count: 1 } }),
        'x.classes.json',
      ),
    ).toThrow('x.classes.json: "crowns" needs "file"');
  });

  test('the crown file is paired by name and must be the one the .json declares', () => {
    const f = (name: string) => ({ name });
    const files = [f('downtown.las'), f('downtown.classes.json'), f('downtown.classes.bin')];
    expect(pairSidecars([...files, f('downtown.crowns.bin')]).classes).toEqual([
      {
        table: f('downtown.classes.json'),
        points: f('downtown.classes.bin'),
        crowns: f('downtown.crowns.bin'),
      },
    ]);
    expect(() => pairSidecars([...files, f('b.crowns.bin')])).toThrow(
      'b.crowns.bin has no survey b.las with it',
    );
    const plain = sidecarOf('downtown.las', codes, source, lidarClasses);
    expect(plain.crowns).toBeUndefined();
    expect(declaredCrowns(plain, undefined, 'downtown.classes.json')).toBeNull();
    expect(() => declaredCrowns(plain, f('downtown.crowns.bin'), 'downtown.classes.json')).toThrow(
      'downtown.crowns.bin is not declared in downtown.classes.json',
    );
    expect(() => declaredCrowns(sidecar, undefined, 'downtown.classes.json')).toThrow(
      'downtown.classes.json declares downtown.crowns.bin; it is missing',
    );
    expect(declaredCrowns(sidecar, f('downtown.crowns.bin'), 'x')).toEqual(
      f('downtown.crowns.bin'),
    );
  });

  test('each kept point keeps its crown through placing and tiling; two surveys never share one', () => {
    const lasIndex = (elevation: number) => Math.round((elevation - 200) / 0.01);
    const first = placeLas(las, ithaca, frame, codes, crowns);
    const second = placeLas(las, ithaca, frame, codes, crowns, 40);
    for (let k = 0; k < first.count; k++) {
      const id = crowns[lasIndex(first.z[k]!)]!;
      expect(first.crown![k]).toBe(id);
      expect(second.crown![k]).toBe(id < 0 ? -1 : id + 40);
    }
    const cloud = tileCloud([first, second], ithaca.origin, []);
    const keptIds = new Set<number>();
    let inCrowns = 0;
    for (let i = 0; i < 6000; i++)
      if (i % 11 && crowns[i]! >= 0) {
        keptIds.add(crowns[i]!);
        inCrowns++;
      }
    expect(cloud.crowns).toEqual({ count: 2 * keptIds.size, points: 2 * inCrowns });
    for (let k = 0; k < cloud.count; k++) {
      const id = crowns[lasIndex(cloud.position[k * 3 + 1]!)]!;
      expect(cloud.crown![k] === id || cloud.crown![k] === (id < 0 ? -1 : id + 40)).toBe(true);
      expect(codes[lasIndex(cloud.position[k * 3 + 1]!)]).toBe(cloud.cls![k]);
    }
    // A survey without crowns leaves the whole cloud without them.
    expect(tileCloud([first, placeLas(las, ithaca, frame, codes)], ithaca.origin, []).crown).toBe(
      undefined,
    );
  });

  test('"Crowns" is a shader mode only with crown ids; codes of 64 and up are in its table', () => {
    const palette: DebugPalette = {
      ink: { blue: 1, teal: 2, green: 3, amber: 4, red: 5, purple: 6, pink: 7, grey: 8 },
      halo: 0xffffff,
      ramp: [1, 2, 3, 4, 5],
    };
    const camera = new PerspectiveCamera(45, 1.6, 1, 5000);
    camera.position.set(0, 1200, 900);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const table = [...lidarClasses];
    const withCrowns = new LidarPoints({
      ...tileCloud([placeLas(las, ithaca, frame, codes, crowns)], ithaca.origin, []),
      table,
    });
    const material = (withCrowns.scene.children[0] as Points).material as ShaderMaterial;
    expect(material.defines).toEqual({ CLASSES: '', CROWNS: '' });
    withCrowns.update(camera, { ...defaultLidar, colour: 'crowns' }, palette);
    expect(material.uniforms.mode!.value).toBe(4);
    const lookup = (material.uniforms.classTable!.value as DataTexture).image.data!;
    expect([...lookup.slice(69 * 4, 69 * 4 + 4)]).toEqual([0xff, 0x8f, 0x00, 255]);
    withCrowns.update(camera, { ...defaultLidar, colour: 'crowns', hidden: [69] }, palette);
    expect(lookup[69 * 4 + 3]).toBe(0);
    withCrowns.dispose();

    const classesOnly = new LidarPoints({
      ...tileCloud([placeLas(las, ithaca, frame, codes)], ithaca.origin, []),
      table,
    });
    const plain = (classesOnly.scene.children[0] as Points).material as ShaderMaterial;
    expect(plain.defines).toEqual({ CLASSES: '' });
    // "Crowns" without crown ids colours by our classes.
    classesOnly.update(camera, { ...defaultLidar, colour: 'crowns' }, palette);
    expect(plain.uniforms.mode!.value).toBe(3);
    classesOnly.dispose();
  });
});
