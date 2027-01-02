import { BoxGeometry, Group, InstancedMesh, Material, Matrix4, type Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import type { LayerVisibility } from '../../src/render/types';
import { groups } from '../../src/ui/show-layers';
import { rulesFor } from '../../src/earth/rules/regional';
import { arraysOf, geometryOf, packed, type Arrays } from '../../src/earth/scene/arrays';
import { meshesOf } from '../../src/earth/scene/meshes';
import { groundOf, pieceOf } from '../../src/earth/scene/piece';
import { plainTile } from '../../src/earth/scene/plain';
import { Around } from '../../src/earth/scene/around';
import { offers, useLayers, type Shows } from '../../src/earth/scene/layers';
import { keepStretches, RoofParts } from '../../src/earth/scene/roof-details';
import type { PropKit } from '../../src/earth/scene/roofs';
import type { DrawnMapStyle } from '../../src/render/lighting';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { roofRegion } from '../../src/render3d/roof-finish';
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

it('takes the heights to the eaves and the ridges into the detailed town', () => {
  const [one] = houses.features.filter((f) => f.kind === 'area' && f.class === 'building');
  const height = { sub: 'house', heightM: 9, levels: undefined, roof: undefined };
  const town = (of: object) => {
    const features = [{ ...one!, ...height, ...of } as (typeof houses.features)[number]];
    const gabled = { ...rules, defaultHeightM: 7, roofShapes: { gabled: 1 } };
    const made = pieceOf({ box, streets, tiles: [{ ...houses, features }], rules: gabled });
    const { context } = meshesOf(made.city, made.compiled, gabled).made;
    return context.roofs[0]!;
  };
  // Mapped: the guessed roof is in the 9 m. By the rule: the mapped roof is on the 7 m.
  const mapped = town({});
  expect(mapped.guess!.heightM + mapped.guess!.roofM).toBeCloseTo(9);
  expect(mapped.wallM).toBeCloseTo(mapped.guess!.heightM);
  const ruled = town({ heightM: undefined, roof: { shape: 'gabled' } });
  expect(ruled.wallM).toBeCloseTo(7);
  expect(ruled.topM).toBeGreaterThan(8);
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
  it('has the roofs and what is on them that the piece has', () => {
    const { city, compiled } = pieceOf({ box, streets, tiles: [houses], rules });
    const { roofs } = meshesOf(city, compiled, rules).made.context;
    const here = { x: 0, y: 0 };
    const own = guessedRoofs(
      ...([roofs, city.context!.features!, here, Infinity, new Material()] as const),
      roofRegion('de', SPECIMEN_AT),
      1,
      Infinity,
    );
    const [mesh] = own.group.children as Mesh[];
    const tile = plainTile(houses, streets, rules);
    const flat = plainTile(houses, streets, rules, undefined, false);
    const corners = (arrays: Arrays) => arrays.position!.array.length / 3;
    const parts = tile.roofs.blocks.reduce((sum, { arrays }) => sum + corners(arrays), 0);
    const walls = meshesOf(city, compiled, rules).made.context.detailedBuildings;
    expect(own.count).toBeGreaterThan(0);
    expect(parts).toBe(own.accessories * 3);
    expect(corners(tile.buildings) + parts).toBe(
      walls.getAttribute('position').count + mesh!.geometry.getAttribute('position').count,
    );
    expect(tile.roofs.props.length).toBeGreaterThan(0);
    for (const { matrices, middles } of tile.roofs.props) {
      expect(matrices.length / 16).toBe(middles.length / 2);
      expect(Math.max(...middles)).toBeLessThan(2000);
    }
    expect(corners(flat.buildings)).toBe(corners(tile.buildings));
    expect(flat.roofs).toEqual({ blocks: [], props: [] });
  });
  it('has the parts of the types of its houses, also where all are of one shape', () => {
    // Stacks and balconies are boxes: there is no tank in the town, and no cone.
    const typed = (type?: string) => ({
      ...houses,
      features: houses.features.map((f) =>
        f.kind === 'area' && f.class === 'building' && type ? { ...f, type } : f,
      ),
    });
    const boxes = (type?: string) =>
      plainTile(typed(type), streets, rules).roofs.props.reduce(
        (sum, { shape, colours }) => sum + (shape === 'box' ? colours.length / 3 : 0),
        0,
      );
    expect(boxes('paris-haussmann')).toBeGreaterThan(boxes());
  });
  it('draws what stands on the roofs round what the camera looks at, less what the piece has', () => {
    const { roofs } = plainTile(houses, streets, rules);
    // The made-up houses have no chimneys.
    const cube = arraysOf(new BoxGeometry(2, 3, 4).toNonIndexed());
    roofs.blocks.push({ arrays: cube, stretches: new Float64Array([0, 36, 50, 60]) });
    const into = new Group();
    const parts = new RoofParts(into);
    const roofing = parts.stand(roofs, new Material());
    const instances = () =>
      (into.children as InstancedMesh[]).reduce((sum, { count }) => sum + count, 0);
    const all = (wanted: PropKit) =>
      roofs.props
        .filter(({ kit }) => kit === wanted)
        .flatMap(({ middles }) =>
          Array.from({ length: middles.length / 2 }, (_, i) =>
            Math.hypot(middles[2 * i]!, middles[2 * i + 1]!),
          ),
        )
        .filter((away) => away < 800).length;
    expect(all('guessed')).toBeGreaterThan(0);
    expect(all('mapped')).toBeGreaterThan(0);
    parts.keep(roofing, { x: 0, y: 0, k: 1 }, () => true);
    parts.focus(0, 0, 300);
    expect(instances()).toBe(all('guessed'));
    parts.kind = 'mapped';
    parts.focus(0, 0, 300);
    expect(instances()).toBe(all('mapped'));
    parts.kind = undefined;
    parts.focus(0, 0, 300);
    expect(instances()).toBe(0);
    parts.kind = 'guessed';
    parts.focus(0, 0, 300);
    expect(roofing.blocks.some(({ mesh }) => mesh.visible)).toBe(true);
    parts.focus(5000, 0, 300);
    expect(instances()).toBe(0);
    expect(roofing.blocks.some(({ mesh }) => mesh.visible)).toBe(false);
    parts.keep(roofing, { x: 0, y: 0, k: 1 }, () => false);
    parts.focus(0, 0, 300);
    expect(instances()).toBe(0);
    expect(roofing.blocks.some(({ mesh }) => mesh.visible)).toBe(false);
  });
  it('knows how many of its corners are of mapped walls, also of those that stand', () => {
    const geometry = new BoxGeometry(1, 1, 1).toNonIndexed();
    // Two houses' walls, then the two roofs that the app guesses for them.
    const stretches = new Float64Array([0, 12, 1, 0, 12, 6, 2, 0, 18, 12, 1, 0, 30, 6, 2, 0]);
    expect(keepStretches(geometry, stretches, () => true, 18)).toBe(18);
    expect(geometry.index).toBeNull();
    expect(keepStretches(geometry, stretches, (x) => x === 2, 18)).toBe(6);
    expect([...geometry.index!.array]).toEqual([12, 13, 14, 15, 16, 17, 30, 31, 32, 33, 34, 35]);
    expect(keepStretches(geometry, stretches, () => false, 18)).toBe(0);
  });
  it('has of a style what the piece has of it, at once and without another tile', () => {
    const into = new Group();
    const around = new Around(into, () => {});
    // The made-up houses have no pitch, no grove and nothing on their mapped roofs to tell by.
    const made = plainTile(houses, streets, rules);
    const pitch = packed(arraysOf(new BoxGeometry(9, 1, 9)));
    const [cone] = made.trees;
    const grove = {
      ...{ ...cone!, own: 1 },
      matrices: new Float32Array(
        [1, 2].flatMap((x) => new Matrix4().setPosition(x, 0, 0).elements),
      ),
      colours: new Float32Array(6).fill(0.5),
    };
    around.setGround(createGeoReference(SPECIMEN_AT));
    around.add('here', {
      made: { ...made, pitches: pitch, trees: [grove] },
      frame: SPECIMEN_AT,
    });
    const meshes = () => [
      ...into.children.flatMap(({ children }) => children as Mesh[]),
      ...(into.children as Mesh[]),
    ];
    const drawn = (wanted: DrawnMapStyle, shown = wanted) => {
      around.setStyle(wanted, shown);
      around.focus({ x: 0, y: 0 }, 300);
      const of = (element: string) =>
        meshes().filter(({ userData, visible }) => userData.element === element && visible);
      const [walls] = of('building').filter(({ geometry }) => geometry.hasAttribute('windowInfo'));
      const trees = meshes().filter(({ name }) => name.startsWith(cone!.kit)) as InstancedMesh[];
      return {
        corners: Math.min(
          walls!.geometry.getAttribute('position').count,
          walls!.geometry.drawRange.count,
        ),
        pitches: of('marking').length,
        props: (into.children as InstancedMesh[]).some(
          ({ geometry, count }) => geometry instanceof BoxGeometry && count > 0,
        ),
        near: around.detailedTrees,
        trees: trees.reduce((sum, { count, visible }) => sum + (visible ? count : 0), 0),
      };
    };
    const all = made.buildings.position!.array.length / 3;
    const plain = { corners: made.walls, pitches: 0, props: false, near: 0, trees: 1 };
    const model = drawn('model');
    expect(made.walls).toBeLessThan(all);
    expect(model).toMatchObject({ corners: all, pitches: 1, props: true });
    expect(model.near).toBe(2);
    for (const style of ['standard', 'cartoon', 'line', 'lowpoly'] as const)
      expect(drawn(style), style).toEqual(plain);
    expect(drawn('diorama')).toEqual({ ...plain, props: true });
    // While the next style is not ready, what either lacks is not drawn.
    expect(drawn('model', 'standard')).toEqual(plain);
    expect(drawn('standard', 'model')).toEqual(plain);
    expect(drawn('white')).toEqual(model);
    expect(drawn('model')).toEqual(model);
    around.destroy();
  });
  it('leaves out what the visitor does not want to see, and has it back whole', () => {
    const into = new Group();
    const around = new Around(into, () => {});
    const standing = { made: plainTile(houses, streets, rules), frame: SPECIMEN_AT };
    around.setGround(createGeoReference(SPECIMEN_AT));
    around.add('here', standing);
    const seen = () => {
      const meshes: Record<string, boolean> = {};
      for (const { children } of into.children)
        for (const child of children) {
          const { element } = child.userData;
          if (element) meshes[element] ||= child.visible;
        }
      return meshes;
    };
    const windows = () =>
      into.children
        .flatMap(({ children }) => children as Mesh[])
        .find(({ userData }) => userData.element === 'building')!
        .geometry.hasAttribute('windowInfo');
    const all = useLayers.getInitialState();
    const without = (...names: (keyof LayerVisibility)[]) => ({
      ...all,
      layers: { ...all.layers, ...Object.fromEntries(names.map((name) => [name, false])) },
    });
    const show = (shows: Shows) => {
      around.setLayers(shows);
      around.focus({ x: 0, y: 0 }, 300);
    };
    show(all);
    const whole = seen();
    expect(whole).toMatchObject({ building: true, walk: true, road: true, tree: true });
    expect(windows()).toBe(true);
    show({ ...all, buildings: false });
    expect(seen()).toEqual({ ...whole, building: false });
    show(without('trees'));
    expect(seen()).toEqual({ ...whole, tree: false });
    expect(around.detailedTrees).toBe(0);
    show(without('sidewalks'));
    expect(seen()).toEqual(whole);
    show(without('sidewalks', 'footways'));
    expect(seen()).toEqual({ ...whole, walk: false });
    show(without('buildingDetails'));
    expect(windows()).toBe(false);
    // A tile that comes later follows too.
    around.remove('here');
    around.add('here', standing);
    expect(windows()).toBe(false);
    show(all);
    expect(windows()).toBe(true);
    expect(seen()).toEqual(whole);
    around.destroy();
  });
  it('stands where there is no building, as at sea', () => {
    const sea = plainTile({ ...houses, features: [] }, streets, rules);
    expect(sea.stretches).toHaveLength(0);
    expect(geometryOf(sea.buildings).getAttribute('position').count).toBe(0);
    expect(sea.ground.position!.array.length).toBeGreaterThan(0);
  });
});

describe('the Show page', () => {
  it('offers only what the app has in its groups, and less where only the plain town comes', () => {
    const inGroups = groups.flatMap(({ layers }) => layers);
    expect(inGroups.filter(offers(false))).toEqual(['buildingDetails', 'trees']);
    const offered = inGroups.filter(offers(true));
    expect(offered).toHaveLength(14);
    // All of them show at first.
    expect(offered.filter((layer) => !useLayers.getState().layers[layer])).toEqual([]);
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
    // Nothing nearer than a tenth of the way is drawn: the ground under it is further off.
    expect((over / Math.sin(pitch + Math.PI / 8)) * Math.cos(Math.PI / 8)).toBeGreaterThan(
      away / 10,
    );
    expect(over).toBeLessThan(away / 5);
    // Level ground changes no view of the map's, whose pitch goes to 82.
    for (const zoom of [0.2, 1, 5, 40])
      for (const pitch of [8, 30, 60, 90])
        expect(overTheGround({ ...view, zoom, pitch }, 900, 600, () => 600)).toBe(pitch);
    expect(overTheGround({ ...view, bearing: 180 }, 900, 600, slope)).toBe(10);
  });
  it('opens as the scene’s over a town only', () => {
    expect(fovAt(12)).toBe(SCENE_FOV);
    expect(fovAt(3)).toBeCloseTo(36.87);
    expect(fovAt(9)).toBeGreaterThan(fovAt(8));
  });
});
