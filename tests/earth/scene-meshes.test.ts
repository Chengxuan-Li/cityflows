import { BoxGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { rulesFor } from '../../src/earth/rules/regional';
import { arraysOf, geometryOf, packed } from '../../src/earth/scene/arrays';
import { meshesOf } from '../../src/earth/scene/meshes';
import { groundOf, pieceOf } from '../../src/earth/scene/piece';
import { plainTile } from '../../src/earth/scene/plain';
import {
  SPECIMEN_AT,
  SPECIMEN_M,
  specimenHouses,
  specimenStreets,
} from '../../src/earth/scene/specimen';
import { fovAt, overTheGround, SCENE_FOV, sceneView } from '../../src/earth/scene/view';
import { pieceReceiver, sendPiece } from '../../src/earth/scene/wire';

const { box, mPerUnit } = groundOf(SPECIMEN_AT, SPECIMEN_M);
const houses = specimenHouses();
const streets = specimenStreets(box, mPerUnit);
const rules = rulesFor('DE');

describe('meshes between the worker and the page', () => {
  it('keep their corners, and their directions within a hundredth', () => {
    const cube = new BoxGeometry(2, 3, 4);
    const back = geometryOf(packed(arraysOf(cube)));
    expect(back.index!.array).toEqual(cube.index!.array);
    expect(back.getAttribute('position').array).toEqual(cube.getAttribute('position').array);
    const [from, to] = [cube.getAttribute('normal'), back.getAttribute('normal')];
    for (let i = 0; i < from.count; i++) {
      expect(to.getX(i)).toBeCloseTo(from.getX(i), 2);
      expect(to.getY(i)).toBeCloseTo(from.getY(i), 2);
      expect(to.getZ(i)).toBeCloseTo(from.getZ(i), 2);
    }
  });
});

describe('the made-up town that compiles the programs', () => {
  const { city, compiled, without } = pieceOf({ box, streets, tiles: [houses], rules });

  it('has what a town has, and nothing had to be left out', () => {
    expect(without).toEqual([]);
    expect(compiled.roads.length).toBeGreaterThan(4);
    expect(compiled.rail?.tracks.length).toBeGreaterThan(0);
    const classes = new Set(city.context!.features!.map((f) => f.class));
    for (const kind of ['building', 'water', 'tree']) expect(classes).toContain(kind);
    expect(compiled.lots?.length).toBe(1);
  });

  it('comes over from its worker whole', () => {
    const meshes = meshesOf(city, compiled, rules);
    const corners = meshes.made.context.detailedBuildings.getAttribute('position').count;
    const [triangle] = meshes.walks[0]!.polygons;
    const receive = pieceReceiver();
    const piece = sendPiece(1, { city, compiled, rules, ...meshes, without, ms: {} })
      .map(([message, transfer]) => receive(structuredClone(message, { transfer }) as never))
      .at(-1);
    if (!piece) throw new Error('no piece came');
    expect(piece.walks[0]!.polygons[0]).toEqual(triangle!.map(({ x, y }) => ({ x, y })));
    expect(corners).toBeGreaterThan(100);
    expect(piece.made.context.detailedBuildings.getAttribute('position').count).toBe(corners);
    expect(piece.walks.length).toBeGreaterThan(0);
    for (const { link } of piece.walks) expect(piece.compiled.walk.links[link]).toBeDefined();
    expect(piece.compiled.lanes).toEqual(compiled.lanes);
    expect(piece.compiled.walk).toEqual(compiled.walk);
    const [road] = piece.compiled.roads;
    const { x, y } = road!.reference[0]!;
    expect(piece.compiled.laneSpatial.search(x - 5, y - 5, x + 5, y + 5).length).toBeGreaterThan(0);
  });
});

describe('a piece without a building', () => {
  it('has its land and streets', () => {
    const { city, compiled } = pieceOf({ box, streets, tiles: [], rules });
    const { context } = meshesOf(city, compiled, rules).made;
    expect(context.ground.getAttribute('position').count).toBeGreaterThan(0);
  });
});

describe('a tile of the plain town', () => {
  it('has a stretch of corners for each building, end to end', () => {
    const { stretches, buildings, roads, trees } = plainTile(houses, streets, rules);
    let at = 0;
    for (let i = 0; i < stretches.length; i += 4) {
      expect(stretches[i]).toBe(at);
      at += stretches[i + 1]!;
    }
    expect(at).toBe(buildings.position!.array.length / 3);
    expect(roads.length).toBeGreaterThan(0);
    for (const { matrices, colours } of trees)
      expect(matrices.length / 16).toBe(colours.length / 3);
  });
  it('stands where there is no building, as at sea', () => {
    const sea = plainTile({ ...houses, features: [] }, streets, rules);
    expect(sea.stretches).toHaveLength(0);
    expect(geometryOf(sea.buildings).getAttribute('position').count).toBe(0);
    expect(sea.ground.position!.array.length).toBeGreaterThan(0);
  });
});

describe('the map’s camera in the scene', () => {
  it('looks at the same place, as far away, the same way', () => {
    const origin = { lon: 7.85, lat: 48 };
    const geo = { origin, scale: Math.cos((48 * Math.PI) / 180) };
    const view = sceneView(geo, { ...origin, zoom: 16, bearing: 30, pitch: 50 });
    expect(view).toMatchObject({ centre: { x: 0, y: 0 }, pitch: 40, bearing: -30 });
    // 512 pixels to a tile of 40,075 km over 2^16, at the latitude's scale.
    expect(view.zoom).toBeCloseTo((512 * 65536) / (40_075_017 * geo.scale), 4);
  });
  it('stands over a slope behind it, and as it was wanted elsewhere', () => {
    // 900 px at 0.45 to a metre: 2.4 km off, 10 degrees over the horizon, so 420 m up.
    const view = { centre: { x: 0, y: 0 }, zoom: 0.45, pitch: 10, bearing: 0 };
    expect(overTheGround(view, 900, 600, () => 600)).toBe(10);
    // It lies to the south, where the ground rises by half.
    const slope = ({ y }: { y: number }) => 600 + Math.max(0, y) / 2;
    const pitch = (overTheGround(view, 900, 600, slope) * Math.PI) / 180;
    const away = 900 / (2 * Math.tan(Math.PI / 8) * 0.45);
    const over = away * Math.sin(pitch) - (away * Math.cos(pitch)) / 2;
    expect(over).toBeGreaterThan(19.9);
    expect(over).toBeLessThan(25);
    expect(overTheGround({ ...view, bearing: 180 }, 900, 600, slope)).toBe(10);
  });
  it('opens as the scene’s over a town only', () => {
    expect(fovAt(12)).toBe(SCENE_FOV);
    expect(fovAt(3)).toBeCloseTo(36.87);
    expect(fovAt(9)).toBeGreaterThan(fovAt(8));
  });
});
