import { readFileSync } from 'node:fs';
import { BoxGeometry, FrontSide, Group, Mesh, MeshStandardMaterial, Texture } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TileBuilt } from '../../src/earth/contract';
import { applyPlaces } from '../../src/earth/places/apply';
import { noteOf } from '../../src/earth/places/card';
import { flagsOf } from '../../src/earth/places/decide';
import { withProposed } from '../../src/earth/places/files';
import { boxOf } from '../../src/earth/places/model';
import { standsOn } from '../../src/earth/places/stands';
import { Models, partsOf, type ModelMark } from '../../src/earth/places/models';
import { inFrame } from '../../src/earth/places/match';
import { move } from '../../src/earth/places/move';
import { PlacesOnPage, withModels } from '../../src/earth/places/on-page';
import { buildingAt } from '../../src/earth/places/picked';
import { reviewOf, type Model, type ModelEntry } from '../../src/earth/places/types';
import { placedTile, seated, withoutModelled } from '../../src/earth/scene/placed';
import { createGeoReference, localToLonLat } from '../../src/geo/projection';
import { createTerrain } from '../../src/render3d/terrain';
import type { ContextAreaFeature } from '../../src/schema/city';
import { street } from './made-up';
import { made, one, place } from './places-made-up';

const tile = { ...made, features: street.map((f) => ({ ...f, ref: `made:${f.ref}` })) };
const files = 'src/earth/places/files';
const house = (
  JSON.parse(readFileSync(`${files}/ithaca-east-state.json`, 'utf8')) as {
    entries: ModelEntry[];
  }
).entries.find(({ history }) => history.id === 'east-state-veranda-house-model')!.edit.model;
const modelled = (id: string, ref: string, model: Model = house, more = {}): ModelEntry => ({
  ...one(id, ref, {}, more),
  edit: { model },
});
const serve = (change = (bytes: Buffer) => bytes) =>
  vi.stubGlobal('fetch', () =>
    Promise.resolve(new Response(new Uint8Array(change(readFileSync(`${files}/${house.file}`))))),
  );
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const shelf = () => new Models((file) => `https://example.org/${file}`);
const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

describe('a model', () => {
  it('stands turned, scaled and moved, its plain colours in one mesh', () => {
    const root = new Group();
    for (const [x, colour] of [
      [0, '#ff0000'],
      [4, '#0000ff'],
    ] as const) {
      const box = new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial({ color: colour }));
      box.position.set(x, 1, 0);
      root.add(box);
    }
    const picture = new MeshStandardMaterial({ map: new Texture() });
    root.add(new Mesh(new BoxGeometry(1, 1, 1), picture));
    const parts = partsOf(root, { scale: 2, turnDeg: 90, offsetM: [10, 20, 3] });
    expect(parts.length).toBe(2);
    const { geometry, material } = parts[0]!;
    expect([material.vertexColors, material.side]).toEqual([true, FrontSide]);
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    // East of the middle is south of it after a quarter turn clockwise; north is -z.
    expect([min.x, max.x].map(Math.round)).toEqual([8, 12]);
    expect([min.y, max.y].map(Math.round)).toEqual([3, 7]);
    expect([min.z, max.z].map(Math.round)).toEqual([-22, -10]);
  });

  it('is read once, whoever asks, and says what it cost', async () => {
    serve();
    const models = shelf();
    const [a, b] = await Promise.all([models.load(house), models.load(house)]);
    expect(a!.length).toBe(1);
    expect(b).toBe(a);
    expect(models.get(house)).toBe(a);
    const { geometry } = a![0]!;
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.max.y).toBeCloseTo(house.heightM, 0);
    expect(models.report()).toMatchObject({ drawn: 1, failed: [] });
  });

  it('is none where the file is another than its entry says, or is not there', async () => {
    const warned = quiet();
    serve((bytes) => Buffer.concat([bytes, Buffer.from('    ')]));
    const models = shelf();
    expect(await models.load(house)).toBeUndefined();
    expect(await new Models(() => undefined).load(house)).toBeUndefined();
    expect(models.report().failed.length).toBe(1);
    expect(warned).toHaveBeenCalledTimes(2);
  });

  it('of nodes that go round or come twice is no model, and is told at once', () => {
    const glb = (nodes: object[]) => {
      const json = JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes });
      const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
      const head = Buffer.alloc(20);
      head.write('glTF');
      head.writeUInt32LE(2, 4);
      head.writeUInt32LE(20 + text.length, 8);
      head.writeUInt32LE(text.length, 12);
      head.write('JSON', 16);
      const whole = Buffer.concat([head, text]);
      return whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.length) as ArrayBuffer;
    };
    expect(boxOf(glb([{ children: [0] }]))).toBeUndefined();
    // Each doubles the ways to the next: 2 to the 40th in all.
    const doubling = Array.from({ length: 40 }, (_, i) => ({ children: [i + 1, i + 1] }));
    expect(boxOf(glb([...doubling, {}]))).toBeUndefined();
  });
});

describe('in the place of a building', () => {
  const mark = (): ModelMark => applyPlaces(tile, [place(modelled('m', 'b'))]).models[0]!;
  const built = {
    tile: tile.tile,
    ids: ['made:a', 'made:b'],
    meshes: [
      {
        material: 'facade',
        positions: new Float32Array(18),
        index: new Uint32Array([0, 1, 2, 3, 4, 5]),
        owner: new Uint32Array([0, 1]),
      },
    ],
  } as unknown as TileBuilt;

  it('the generated one is left out of a tile, once the model is there', async () => {
    serve();
    const models = shelf();
    expect(withModels(built, [mark()], models.get)).toBe(built);
    await models.load(house);
    const dressed = withModels(built, [mark()], models.get);
    expect([...dressed.meshes[0]!.index]).toEqual([0, 1, 2]);
    expect([...dressed.meshes[0]!.owner!]).toEqual([0]);
    expect(dressed.models).toMatchObject([{ building: 1, mark: { entry: 'm' } }]);
    // The one it was made from is another's too.
    expect(built.meshes[0]!.index.length).toBe(6);
  });

  it('a town is given the tile at once, and again with the model, unless it let it go', async () => {
    serve();
    const town = { add: vi.fn(), remove: vi.fn() };
    const { z, x, y } = tile.tile;
    const on = async () => {
      const files = [{ ...place(), load: () => Promise.resolve(place(modelled('m', 'b'))) }];
      const places = new PlacesOnPage(files, shelf());
      await places.on(() => Promise.resolve(tile))(z, x, y, new AbortController().signal);
      return places;
    };
    const places = await on();
    const added = places.add(town, built);
    expect(town.add).toHaveBeenCalledTimes(1);
    await added;
    expect(town.add).toHaveBeenCalledTimes(2);
    expect(town.add.mock.calls[1]![0]).toHaveProperty('models');
    expect(places.of(tile.tile, 'made:b')!.asModel).toBe(true);

    const other = await on();
    const late = other.add(town, built);
    other.remove(town, tile.tile);
    await late;
    expect(town.add).toHaveBeenCalledTimes(3);
  });

  it('the generated one stays where the model fails', async () => {
    quiet();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 404 })));
    const town = { add: vi.fn(), remove: vi.fn() };
    const { z, x, y } = tile.tile;
    const files = [{ ...place(), load: () => Promise.resolve(place(modelled('m', 'b'))) }];
    const places = new PlacesOnPage(files, shelf());
    await places.on(() => Promise.resolve(tile))(z, x, y, new AbortController().signal);
    await places.add(town, built);
    expect(town.add.mock.calls).toEqual([[built]]);
    expect(places.of(tile.tile, 'made:b')!.asModel).toBe(false);
  });

  it('a piece leaves out its building, and no other', () => {
    const { tile: made, models } = placedTile(tile, [place(modelled('m', 'b'))]);
    const left = withoutModelled(made, models).features.map(({ ref }) => ref);
    expect(made.features.length - left.length).toBe(1);
    expect(left).not.toContain('made:b');
    expect(withoutModelled(made, [])).toBe(made);
  });

  it('stands on a plinth where the ground falls away under it', () => {
    const outline = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
    ];
    // Two metres down in twenty to the east, as whole decimetres.
    const heights = Buffer.from(new Int16Array([20, 0, -20, 20, 0, -20, 20, 0, -20]).buffer);
    const slope = createTerrain({
      ...{ source: 'made up', originM: { x: -20, y: -20 }, cellM: 20, cols: 3, rows: 3 },
      ...{ baseM: 100, heights: heights.toString('base64') },
    });
    const { groundM, plinth } = seated(mark(), outline, slope);
    const ground = (x: number) => slope.groundAt(x, 5);
    expect(groundM).toBeCloseTo(ground(0), 1);
    const lowest = Math.min(...plinth!.filter((_, i) => i % 3 === 1));
    expect(lowest).toBeLessThan(ground(10));
    expect(seated(mark(), outline, undefined)).not.toHaveProperty('groundM');
  });

  it('the first of two is drawn; the other, and a measured height, are for the reviewer', () => {
    const tall = { ...house, file: 'other.glb', heightM: 99 };
    const features = tile.features.map((f) => (f.ref === 'made:b' ? { ...f, heightM: 10 } : f));
    const { models, standings } = applyPlaces({ ...tile, features }, [
      place(modelled('late', 'b', house, { accepted: '2027-01-05' }), modelled('m', 'b', tall)),
    ]);
    expect(models.map(({ entry }) => entry)).toEqual(['m']);
    expect(flagsOf(standings.get('made:b')!).length).toBe(2);
  });
});

it('finds the building at a point, also from the tile beside', async () => {
  const b = tile.features.find(({ ref }) => ref === 'made:b') as ContextAreaFeature;
  const [p, q] = [b.rings[0]![0]!, b.rings[0]![2]!];
  const geo = createGeoReference(tile.frame);
  const middle = localToLonLat(geo, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  const beside = localToLonLat(geo, { x: -400, y: -400 });
  const fetchTile = (_: number, x: number, y: number) =>
    x === tile.tile.x && y === tile.tile.y
      ? Promise.resolve(tile)
      : Promise.reject(new Error('nothing there'));
  expect(await buildingAt([middle], fetchTile)).toEqual({ tile: tile.tile, id: 'made:b' });
  expect(await buildingAt([beside], fetchTile)).toBeUndefined();
  expect(await buildingAt([], fetchTile)).toBeUndefined();
});

it('a contributor sees a proposed entry on their own server, not yet reviewed', () => {
  const file = place(one('mine', 'b', { set: { heightM: 3 } }, { state: 'proposed' }));
  expect(applyPlaces(tile, [file]).standings.size).toBe(0);
  const seen = withProposed(file);
  const { standings } = applyPlaces(tile, [seen]);
  expect(standings.get('made:b')!.values.height!.value).toMatchObject({ heightM: 3 });
  expect(noteOf(seen.entries[0]!).review).toBe('Not reviewed yet.');
});

describe('where a model stands', () => {
  const { entries } = JSON.parse(readFileSync(`${files}/kanazawa-nagamachi.json`, 'utf8')) as {
    entries: ModelEntry[];
  };
  const { affects, edit } = entries.find(({ edit }) => edit.model)!;
  const [lon, lat] = affects.building.outline![0]!;
  const outline = inFrame(
    { lon, lat, sideM: 1000, tile: { x: 0, y: 0, z: 14 } },
    affects.building.outline!,
  );
  const glb = new Uint8Array(readFileSync(`${files}/${edit.model.file}`)).buffer;

  it('is in order on its own outline, wherever that is', () => {
    expect(standsOn(edit.model, glb, outline)).toEqual({});
    const far = outline.map(({ x, y }) => ({ x: x + 500, y: y - 70 }));
    expect(standsOn(edit.model, glb, far)).toEqual({});
  });
  it.each([
    [{ offsetM: [6, 0, 0] }],
    [{ offsetM: [0, 30, 0] }],
    [{ turnDeg: 90 }],
    [{ turnDeg: 180 }],
    [{ scale: 3 }],
  ] as Partial<Model>[][])('is wrong with %j', (change) => {
    expect(standsOn({ ...edit.model, ...change }, glb, outline).wrong).toMatch(
      /does not stand on its building/,
    );
  });
  it.each([
    ['byteStride', { byteStride: 0 }, { count: 1e12 }],
    ['count', {}, { count: 1e12 }],
    ['count', {}, { count: 0.5 }],
    ['byteOffset', { byteOffset: -40 }, {}],
  ])('a file with a wrong %s is not read through', (_, bufferView, accessor) => {
    const json = JSON.stringify({
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 1, ...accessor }],
      bufferViews: [bufferView],
    }).padEnd(600);
    const bytes = new ArrayBuffer(20 + 600 + 8 + 12);
    const view = new DataView(bytes);
    [0x46546c67, 2, bytes.byteLength, 600, 0x4e4f534a].forEach((n, i) =>
      view.setUint32(4 * i, n, true),
    );
    new Uint8Array(bytes).set(new TextEncoder().encode(json), 20);
    expect(standsOn({}, bytes, outline)).toEqual({
      look: expect.stringContaining('not checked') as string,
    });
  });
  it('a part left out is worth a look', () => {
    const wider = outline.map(({ x, y }) => ({ x: x * 1.3, y: y * 1.3 }));
    expect(standsOn(edit.model, glb, wider)).toEqual({
      look: expect.stringContaining('left out') as string,
    });
  });
});

describe('what a person decided', () => {
  const by = { by: 'Agent Three', reviewer: 'AI' as const, date: '2027-01-09' };
  it('no AI turns back', () => {
    const turnedBack = place(one('x', 'b', { set: { heightM: 3 } }, { state: 'replaced' }));
    expect(move(turnedBack, 'x', 'accepted', by)).toMatchObject({ ok: false });
    const person = { by: 'Cheng', reviewer: 'person' as const, date: '2027-01-09' };
    expect(move(turnedBack, 'x', 'accepted', person).ok).toBe(true);
  });
  it('is not shown as the review of what was taken back since', () => {
    const entry = one('x', 'b', { set: { heightM: 3 } });
    const log = [
      { state: 'proposed' as const, by: 'Agent One', date: '2027-01-01' },
      { state: 'accepted' as const, by: 'Cheng', reviewer: 'person' as const, date: '2027-01-02' },
      { state: 'replaced' as const, by: 'Agent One', reviewer: 'AI' as const, date: '2027-01-03' },
      { state: 'accepted' as const, by: 'Agent Two', reviewer: 'AI' as const, date: '2027-01-04' },
    ];
    const again = { ...entry, history: { ...entry.history, log } };
    expect(reviewOf(again)!.by).toBe('Agent Two');
  });
});
