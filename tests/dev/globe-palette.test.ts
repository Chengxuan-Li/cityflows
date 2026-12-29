// Prototype (not for main): wall and roof colours in a texture's rows (dev/globe/palette.ts): what is
// drawn is what was baked into the vertices, and a new colour changes rows and nothing else.
import { BoxGeometry, Color, Mesh, ShaderLib, type MeshLambertMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { assembleBuildings, type Pick } from '../../dev/globe/assemble';
import { boxMesh, heldBoxes } from '../../dev/globe/coarse';
import { terrainGrid } from '../../dev/globe/ground';
import { rangeOf } from '../../dev/globe/ids';
import { buildingMesh, type Packed } from '../../dev/globe/job-build';
import {
  EXTENT,
  tileFrame,
  unitToLonLat,
  type Props,
  type RawFeature,
} from '../../dev/globe/overture';
import { ROWS_ACROSS, rowArray } from '../../dev/globe/layout';
import type { PlacedPatch } from '../../dev/globe/patches';
import {
  PLINTH_ROW,
  paintedWalls,
  paintingBytes,
  repaint,
  repaintSteps,
  rowTexture,
  rowsOf,
  type Painting,
} from '../../dev/globe/palette';
import {
  colourOnly,
  paintKey,
  shapeKey,
  nearKey,
  worldSheet,
  type Region,
  type Sheets,
} from '../../dev/globe/sheets';
import { TileLayers } from '../../dev/globe/tile-layer';
import { Packer } from '../../dev/globe/pack';
import { unpack } from '../../dev/globe/unpack';
import { buildContext, buildingMaterial } from '../../src/render3d/context';
import { roofRegion } from '../../src/render3d/roof-finish';
import { createTerrain } from '../../src/render3d/terrain';
import { mapPalettes } from '../../src/render/style';
import { cornersOf, vertexOf, type Corner as Unpacked } from './globe-corners';

const tile = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(tile);
const terrain = createTerrain(
  terrainGrid(frame, (ux) => 280 + (ux - tile.x * EXTENT) / 60),
  [],
);
const region = roofRegion(undefined, frame.origin);

type Corner = [number, number];
const ringAt = (x: number, y: number, corners: Corner[]): Corner[] =>
  corners.map(([dx, dy]) => [tile.x * EXTENT + x + dx, tile.y * EXTENT + y + dy]);
const rectangle = (w: number, h: number): Corner[] => [
  [0, 0],
  [w, 0],
  [w, h],
  [0, h],
];
const bent: Corner[] = [
  [0, 0],
  [80, 0],
  [80, 25],
  [25, 25],
  [25, 80],
  [0, 80],
];
let at = 0;
const feature = (id: string, corners: Corner[], props: Props): RawFeature => {
  const n = at++;
  return {
    id: `gers-${id}`,
    type: 3,
    crosses: false,
    geometry: [ringAt(200 + (n % 22) * 160, 200 + Math.floor(n / 22) * 170, corners)],
    props: {
      ...props,
      sources: JSON.stringify([
        { property: '', dataset: 'OpenStreetMap', record_id: `w${1000 + n}@1` },
      ]),
    },
  };
};

const shapes = ['flat', 'gabled', 'hipped', 'pyramidal', 'skillion', 'mansard', 'round', 'dome'];
const kinds = [
  ...['house', 'apartments', 'residential', 'office', 'retail', 'industrial', 'church', 'chapel'],
  ...['garage', 'roof', 'supermarket', 'school', 'warehouse', 'greenhouse'],
];
/** One of everything that has colours of its own, and many of what is common. */
const buildings = [
  ...Array.from({ length: 60 }, (_, i) =>
    feature(`house-${i}`, rectangle(26 + (i % 5) * 3, 20), { class: 'house', height: 5 + (i % 5) }),
  ),
  ...Array.from({ length: 40 }, (_, i) =>
    feature(`flats-${i}`, rectangle(110, 60), {
      class: 'apartments',
      height: 13 + (i % 9),
      num_floors: 4,
      ...(i % 2 && { roof_shape: 'flat' }),
    }),
  ),
  ...kinds.flatMap((kind) =>
    [6, 24].flatMap((height) =>
      [rectangle(40, 30), rectangle(130, 140), bent].map((corners, i) =>
        feature(`${kind}-${height}-${i}`, corners, { class: kind, height }),
      ),
    ),
  ),
  ...shapes.flatMap((shape) =>
    [rectangle(60, 40), bent].map((corners, i) =>
      feature(`${shape}-${i}`, corners, { roof_shape: shape, height: 14 }),
    ),
  ),
  feature('tower', rectangle(90, 90), { height: 60 }),
  feature('red', rectangle(50, 40), {
    height: 9,
    facade_color: '#aa3322',
    roof_color: '#223344',
    roof_shape: 'gabled',
  }),
  feature('brick', rectangle(50, 40), { height: 9, facade_material: 'brick' }),
  feature('slate', rectangle(50, 40), { height: 9, roof_material: 'slate', roof_shape: 'hipped' }),
  feature('glass', rectangle(130, 60), { height: 30, facade_material: 'glass' }),
];
/** A hall mapped in parts, one of them with colours of its own, one a canopy, and a body left over. */
const hall = feature('hall', rectangle(140, 90), { class: 'public', height: 12 });
const [hallX, hallY] = [
  hall.geometry[0]![0]![0] - tile.x * EXTENT,
  hall.geometry[0]![0]![1] - tile.y * EXTENT,
];
const part = (id: string, dx: number, props: Props): RawFeature => ({
  ...feature(id, [], { ...props, building_id: 'gers-hall' }),
  geometry: [ringAt(hallX + dx, hallY, rectangle(30, 40))],
});
const parts = [
  part('hall-tower', 0, { height: 40, facade_color: '#558844', roof_color: '#cc2222' }),
  part('hall-wing', 40, { height: 20, roof_shape: 'gabled' }),
  part('hall-porch', 80, { class: 'roof', height: 5 }),
];
const own = { buildings: [...buildings, hall], parts };

const world: Sheets = { world: worldSheet };
const repainted: Sheets = {
  world: {
    ...worldSheet,
    'roof.colour': { '#2255cc': 0.5, '#cc8822': 0.5 },
    'wall.colour': { '#77aa55': 1 },
    'wall.material': { glass: 0.4, brick: 0.6 },
  },
};
const build = (
  detail: 'near' | 'far',
  sheets: Sheets = world,
  patches: readonly PlacedPatch[] = [],
) => {
  const assembled = assembleBuildings(frame, own, [], sheets, patches);
  const { packed } = buildingMesh(frame, assembled, terrain, detail, paintKey(sheets, tile));
  return { ...assembled, packed, painting: packed.painting! };
};
const refOf = (id: string) => {
  const n = buildings.findIndex((b) => b.id === `gers-${id}`);
  const { record_id } = (JSON.parse(String(buildings[n]!.props.sources)) as Props[])[0]!;
  return `osm:way/${String(record_id).slice(1, -2)}`;
};

/** What the shader reads at a vertex, in the terms of the attributes that were baked. */
function drawnAt({ painting }: Packed, { row, facade }: Unpacked) {
  const [x, y, z, w] = painting!.texels.subarray(row * 4, row * 4 + 4) as unknown as number[];
  const colour = new Color(Math.abs(z!) - 1);
  if (z! < 0) return { colour, style: [x, y], facade: [facade[0] || w, ...facade.slice(1)] };
  return { colour, style: [0, 0], facade: x! > 0 ? [facade[0], x, y, w] : [y, 0, 0, 0] };
}

describe('the rows of a tile’s buildings', () => {
  const near = build('near'),
    far = build('far');

  it('are the same for a ref at every build, and at both levels', () => {
    const all = (painting: Painting) =>
      near.features.map(({ ref }) => [ref, rowsOf(painting, ref!)] as const);
    expect(all(build('near').painting)).toEqual(all(near.painting));
    expect(all(far.painting)).toEqual(all(near.painting));
    expect(all(build('near', repainted).painting)).toEqual(all(near.painting));
    // Each building has its own: two a piece, none shared.
    const taken = all(near.painting).flatMap(([, rows]) => rows.flatMap((r) => [r.wall, r.roof]));
    expect(new Set(taken).size).toBe(taken.length);
    expect(Math.min(...taken)).toBeGreaterThan(PLINTH_ROW);
    // The hall: three parts and the body left over.
    expect(rowsOf(near.painting, near.features.at(-1)!.ref!)).toHaveLength(4);
  });

  it('are those of the building that a vertex belongs to', () => {
    for (const { packed, painting, features } of [near, far])
      for (const { ref } of features) {
        const rows = new Set(rowsOf(painting, ref!).flatMap(({ wall, roof }) => [wall, roof]));
        for (const { start, count } of rangeOf(packed.ids!, ref!))
          for (let i = start; i < start + count; i++) {
            const { row } = vertexOf(packed, i);
            if (row !== PLINTH_ROW) expect(rows).toContain(row);
          }
      }
  });

  it('draw every vertex in the colour, style and finish that were baked', () => {
    const baked = buildContext(
      near.features,
      terrain,
      false,
      mapPalettes.light,
      undefined,
      false,
      region,
      false,
    ).detailedBuildings;
    const { packed } = near;
    const [colour, uv, facade] = ['color', 'uv', 'facade'].map(
      (name) => baked.getAttribute(name).array as Float32Array,
    ) as [Float32Array, Float32Array, Float32Array];
    const count = baked.getAttribute('position').count;
    const corners = cornersOf(packed);
    expect(corners).toHaveLength(count);
    let off = 0;
    const other: number[] = [];
    for (let i = 0; i < count; i++) {
      const drawn = drawnAt(packed, corners[i]!);
      drawn.colour.toArray().forEach((v, k) => {
        off = Math.max(off, Math.abs(v - colour[i * 3 + k]!));
      });
      const was = [...uv.subarray(i * 2, i * 2 + 2), ...facade.subarray(i * 4, i * 4 + 4)];
      if ([...drawn.style, ...drawn.facade].some((v, k) => v !== was[k])) other.push(i);
    }
    expect(off).toBeLessThan(1 / 255);
    expect(other).toEqual([]);
    // Every one of them by a rule that can be asked again, none kept as it was baked.
    expect(near.painting.fixed).toHaveLength(0);
  });

  it('take the colours out of the vertices', () => {
    for (const { packed } of [near, far]) {
      expect(packed.attributes).not.toHaveProperty('color');
      expect(packed.attributes).not.toHaveProperty('uv');
    }
  });

  it('paint the tops of the plain blocks as roofs and their sides as walls', () => {
    const { packed, painting } = far;
    expect(painting.texels).toEqual(near.painting.texels);
    const roofs = new Set(
      painting.buildings.flatMap(({ ref }) => rowsOf(painting, ref)).map((r) => r.roof),
    );
    const canopies = new Set(near.features.filter((f) => f.sub === 'roof').map((f) => f.ref!));
    for (const { ref } of far.features) {
      if (canopies.has(ref!)) continue;
      for (const { start, count } of rangeOf(packed.ids!, ref!))
        for (let i = start; i < start + count; i++) {
          const { normal, row } = vertexOf(packed, i);
          if (normal[1]! > 0.5) expect(roofs.has(row)).toBe(true);
          else if (Math.abs(normal[1]!) < 0.5 && ref !== far.features.at(-1)!.ref)
            expect(roofs.has(row)).toBe(false);
        }
    }
  });
});

describe('an edit that only paints', () => {
  const patch = (id: string, set: PlacedPatch['set']): PlacedPatch => ({
    ref: refOf(id),
    anchor: [frame.origin.lon, frame.origin.lat],
    set,
    file: { id: 'f', licence: 'CC0-1.0', credit: 'c', source: 's', date: '2026-01-01' },
  });
  const patches = [
    patch('house-3', { wallColour: '#112233', roofColour: '#eeddcc' }),
    patch('flats-2', { wallMaterial: 'glass' }),
  ];

  for (const detail of ['near', 'far'] as const)
    it(`changes texture rows and no vertex (${detail})`, () => {
      const before = build(detail);
      for (const [sheets, own] of [
        [repainted, []],
        [world, patches],
        [repainted, patches],
      ] as const) {
        const after = build(detail, sheets, own);
        expect(Object.keys(after.packed.attributes)).toEqual(Object.keys(before.packed.attributes));
        for (const [name, { array }] of Object.entries(after.packed.attributes))
          expect([
            name,
            Buffer.compare(bytesOf(array), bytesOf(before.packed.attributes[name]!.array)),
          ]).toEqual([name, 0]);
        expect(after.painting.texels).not.toEqual(before.painting.texels);
      }
    });

  it('gives on the page what a new build would, with its reasons', () => {
    for (const [sheets, own] of [
      [repainted, []],
      [world, patches],
      [repainted, patches],
    ] as const) {
      const { painting, picks } = build('near');
      const key = paintKey(sheets, tile);
      const after = build('near', sheets, own);
      const changed = repaint(painting, picks, sheets, key, own);
      expect(painting.texels).toEqual(after.painting.texels);
      expect(painting.key).toBe(after.painting.key);
      const shown = (list: readonly Pick[]) =>
        list.map(({ ref, why, drawn }) => ({ ref, why, drawn }));
      expect(shown(picks)).toEqual(shown(after.picks));
      // Every building has something left open that the rules of `repainted` fill.
      expect(changed).toBe(sheets === world ? 2 : picks.length);
      // And back again.
      repaint(painting, picks, world, paintKey(world, tile));
      expect(painting.texels).toEqual(build('near').painting.texels);
    }
  });

  it('is told from one that changes a shape', () => {
    const polygon: [number, number][] = [
      [7, 47],
      [9, 47],
      [9, 49],
      [7, 49],
    ];
    const taller = { world: { ...worldSheet, 'height.default': 14 } };
    const own = { name: 'r', polygon, sheet: { 'height.default': 9 } };
    const tinted = {
      ...own,
      sheet: { ...own.sheet, 'roof.colour': { '#223344': 1 } },
      levels: { 'roof.colour': { from: 'L1', to: 'L1' } } as const,
    };
    const is = (before: Sheets, after: Sheets) => colourOnly({ sheets: before }, { sheets: after });
    expect(is(world, repainted)).toBe(true);
    expect(is(repainted, world)).toBe(true);
    expect(is({ ...world, region: own }, { ...world, region: tinted })).toBe(true);
    expect(is(world, world)).toBe(false);
    expect(is(world, taller)).toBe(false);
    expect(is(world, { world: { ...worldSheet, 'lanes.primary.one-way': 3 } })).toBe(false);
    expect(is(world, { world: { ...repainted.world, 'height.default': 14 } })).toBe(false);
    // A region's outline is drawn on the ground.
    expect(is(world, { ...world, region: tinted })).toBe(false);
    const withPatches = (list: readonly PlacedPatch[]) => ({ sheets: world, patches: list });
    expect(colourOnly(withPatches([]), withPatches(patches))).toBe(true);
    const tall = patch('house-3', { height: 20 });
    expect(colourOnly(withPatches([]), withPatches([tall]))).toBe(false);
    const both = patch('house-3', { height: 20, wallColour: '#112233' });
    expect(colourOnly(withPatches([tall]), withPatches([both]))).toBe(true);
  });

  it('keeps the key of a tile’s shape and changes that of its paint', () => {
    expect(shapeKey(repainted, tile)).toBe(shapeKey(world, tile));
    // What stands in for buildings that a coarse tile lacks only paints as well.
    const denser = { world: { ...worldSheet, 'urban.built-missing': 0.4 } };
    expect(shapeKey(denser, tile)).toBe(shapeKey(world, tile));
    expect(paintKey(denser, tile)).not.toBe(paintKey(world, tile));
    // Lanes are the near detail's alone.
    const lanes = { world: { ...worldSheet, 'lanes.primary.one-way': 3 } };
    expect(shapeKey(lanes, tile)).toBe(shapeKey(world, tile));
    expect(paintKey(lanes, tile)).toBe(paintKey(world, tile));
    expect(nearKey(lanes, tile)).not.toBe(nearKey(world, tile));
    // The near detail has its colours in its geometry, and nothing of coarse tiles.
    expect(nearKey(repainted, tile)).not.toBe(nearKey(world, tile));
    expect(nearKey(denser, tile)).toBe(nearKey(world, tile));
    const polygon = [
      [7, 47],
      [9, 47],
      [9, 49],
      [7, 49],
    ] as [number, number][];
    const own = (sheet: Region['sheet']) => ({ ...world, region: { name: 'r', polygon, sheet } });
    expect(nearKey(own({ 'urban.built-missing': 0.4 }), tile)).toBe(nearKey(own({}), tile));
    expect(paintKey(repainted, tile)).not.toBe(paintKey(world, tile));
    const taller = { world: { ...worldSheet, 'height.default': 14 } };
    expect(paintKey(taller, tile)).toBe(paintKey(world, tile));
    expect(shapeKey(taller, tile)).not.toBe(shapeKey(world, tile));
    // A patch that paints, and one that only shapes.
    expect(paintKey(world, tile, patches)).not.toBe(paintKey(world, tile));
    const other = patch('house-3', { wallColour: '#112234' });
    expect(paintKey(world, tile, [other])).not.toBe(paintKey(world, tile, [patches[0]!]));
    expect(paintKey(world, tile, [patch('house-3', { height: 20 })])).toBe(paintKey(world, tile));
  });
});

describe('the key of the near detail', () => {
  const span = 360 / 2 ** 14;
  /** Sheets with a region that lies inside the tile `x` tiles east of `tile`. */
  const region = (x: number, sheet: Region['sheet'], name = 'r') => {
    const west = (tile.x + x) * span - 180;
    const north = unitToLonLat(0, (tile.y + 0.2) * EXTENT).lat,
      south = unitToLonLat(0, (tile.y + 0.8) * EXTENT).lat;
    const polygon = [
      [west + 0.2 * span, south],
      [west + 0.8 * span, south],
      [west + 0.8 * span, north],
      [west + 0.2 * span, north],
    ] as [number, number][];
    return nearKey({ world: worldSheet, region: { name, polygon, sheet } }, tile);
  };
  const plain = nearKey({ world: worldSheet }, tile);

  it('changes with the shapes of a region that a tile beside it lies in', () => {
    // The buildings there are read for the margin: a mast near the edge stands on one's roof.
    for (const x of [-1, 0, 1]) {
      expect(region(x, { 'height.default': 14 })).not.toBe(plain);
      expect(region(x, { 'height.default': 14 })).not.toBe(region(x, { 'height.default': 15 }));
    }
    for (const x of [-2, 2]) expect(region(x, { 'height.default': 14 })).toBe(plain);
  });

  it('does not change with its colours, which are drawn there', () => {
    const colour = { 'roof.colour': { '#2255cc': 1 } };
    expect(region(0, colour)).not.toBe(plain);
    expect(region(1, colour)).toBe(plain);
    expect(region(1, { 'urban.built-missing': 0.4 })).toBe(plain);
    expect(region(1, { ...colour, 'height.default': 14 })).toBe(
      region(1, { 'height.default': 14 }),
    );
    expect(region(1, { 'height.default': 14 }, 'other name')).toBe(
      region(1, { 'height.default': 14 }),
    );
  });
});

describe('the boxes of a coarse tile', () => {
  const coarse = tileFrame({ z: 12, x: tile.x >> 2, y: tile.y >> 2 });
  const held = (t: { x: number; y: number }) =>
    t.x === tile.x && t.y === tile.y ? own : undefined;
  const boxesOf = (sheets: Sheets) => heldBoxes(coarse, held, sheets, paintKey(sheets, tile));

  it('take the colours of their buildings', () => {
    const { boxes, painting } = boxesOf(world);
    const mesh = boxMesh(boxes, () => 0);
    const row = Uint32Array.from({ length: boxes.length * 20 }, (_, i) => vertexOf(mesh, i).row);
    expect(boxes.length).toBeGreaterThan(60);
    expect(mesh.attributes.wall!.array).toHaveLength(boxes.length * 40);
    expect(mesh.attributes).not.toHaveProperty('color');
    const fine = build('far').painting;
    const texel = (of: Painting, r: number) => [...of.texels.subarray(r * 4, r * 4 + 4)];
    let same = 0;
    for (const { ref } of painting.buildings) {
      const [here, there] = [rowsOf(painting, ref), rowsOf(fine, ref)];
      expect(here).toHaveLength(there.length);
      here.forEach(({ wall, roof }, i) => {
        // Footprints are measured in the coarse tile's metres: a guess may tip over by it.
        same += Number(String(texel(painting, roof)) === String(texel(fine, there[i]!.roof)));
        same += Number(String(texel(painting, wall)) === String(texel(fine, there[i]!.wall)));
      });
    }
    const all = painting.buildings.reduce((n, { pieces }) => n + pieces.length * 2, 0);
    expect(same / all).toBeGreaterThan(0.97);
    // Sixteen corners of walls, four of the roof.
    boxes.forEach(({ row: wall }, i) => {
      expect([...row.subarray(i * 20, i * 20 + 16)].every((r) => r === wall)).toBe(true);
      expect([...row.subarray(i * 20 + 16, i * 20 + 20)].every((r) => r === wall! + 1)).toBe(true);
    });
  });

  it('are painted anew as a tile is', () => {
    const { painting } = boxesOf(world);
    repaint(painting, [], repainted, paintKey(repainted, tile));
    expect(painting.texels).toEqual(boxesOf(repainted).painting.texels);
  });
});

describe('painting over several frames', () => {
  it('changes nothing before its last step', () => {
    const { painting, picks } = build('far');
    const before = structuredClone({ painting, picks });
    const steps = repaintSteps(painting, picks, repainted, 'other');
    let count = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next(), count++) expect({ painting, picks }).toEqual(before);
    expect(count).toBeGreaterThan(3);
    expect(step.value).toBeGreaterThan(0);
    expect(painting.key).toBe('other');
    expect(painting.texels).toEqual(build('far', repainted).painting.texels);
  });

  it('counts the facts that a tile keeps for it', () => {
    const { painting } = build('far');
    const facts = paintingBytes(painting) - 2 * painting.texels.byteLength;
    expect(facts / painting.buildings.length).toBeGreaterThan(200);
    expect(facts / painting.buildings.length).toBeLessThan(2000);
  });
});

describe('the numbers of the rows', () => {
  it('are of a type that the shader reads as a float, however many there are', () => {
    expect(rowArray(3, 0x10000)).toBeInstanceOf(Uint16Array);
    // three.js binds 32-bit integers as integers, which a float attribute does not match.
    const many = rowArray(3, 0x10001);
    expect(many).toBeInstanceOf(Float32Array);
    many[0] = 0x123457;
    expect(many[0]).toBe(0x123457);
  });
});

describe('the heights of plain walls', () => {
  it('go from the foot of the building to its top', () => {
    const { packed } = build('far');
    const range = rangeOf(packed.ids!, refOf('tower'));
    const ys = range.flatMap(({ start, count }) =>
      Array.from({ length: count }, (_, i) => vertexOf(packed, start + i).windowInfo[1]!),
    );
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(60);
    // It still has no windows.
    expect(packed).not.toHaveProperty('surfaces');
  });
});

describe('the material that reads the rows', () => {
  const written = (material: MeshLambertMaterial) => {
    const { vertexShader, fragmentShader } = ShaderLib.lambert;
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader, fragmentShader };
    material.onBeforeCompile(shader as never, undefined as never);
    return shader;
  };
  const wallsOf = (painting?: Painting) =>
    paintedWalls(buildingMaterial(), { value: rowTexture(painting) });

  it('has one program for all tiles, and a texture for each', () => {
    const [a, b] = [wallsOf(build('near').painting), wallsOf(build('far').painting)];
    expect(a.customProgramCacheKey()).toBe(b.customProgramCacheKey());
    expect(a.customProgramCacheKey()).not.toBe(buildingMaterial().customProgramCacheKey());
    const [one, two] = [written(a), written(b)];
    expect(one.vertexShader).toBe(two.vertexShader);
    expect(one.uniforms.paintRows).not.toBe(two.uniforms.paintRows);
    // Where the style pass looks (style-pass.ts `make`).
    expect(one.vertexShader).toContain('#include <begin_vertex>');
    expect(one.fragmentShader).toContain('varying vec3 vWindowInfo;\n');
  });

  it('holds the rows whole, and a row of its own where a mesh has none', () => {
    const { painting } = build('near');
    const { image } = rowTexture(painting);
    expect(image.width).toBe(ROWS_ACROSS);
    expect([...(image.data as Float32Array).subarray(0, painting.texels.length)]).toEqual([
      ...painting.texels,
    ]);
    expect([...painting.texels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    const blank = rowTexture().image;
    expect([blank.width, blank.height, ...(blank.data as Float32Array)]).toEqual([
      1, 1, 0, 0, 0, 0,
    ]);
  });

  it('keeps one copy of the rows in memory, and paints in it', () => {
    const { painting } = build('near');
    const texture = rowTexture(painting);
    const data = texture.image.data as Float32Array;
    expect(painting.texels.buffer).toBe(data.buffer);
    repaint(painting, [], repainted, 'other');
    expect(painting.texels.buffer).toBe(data.buffer);
    expect([...data.subarray(0, painting.texels.length)]).toEqual([
      ...build('near', repainted).painting.texels,
    ]);
  });

  it('is told that a plain block has no windows', () => {
    const layers = new TileLayers(new Map());
    const plainOf = (detail: 'near' | 'far') => {
      const { buildings } = layers.make(
        { buildings: build(detail).packed },
        { x: 0, z: 0, scale: 1 },
      );
      return written(buildings!.material as MeshLambertMaterial).uniforms.paintPlain;
    };
    expect([plainOf('near'), plainOf('far')]).toEqual([{ value: 0 }, { value: 1 }]);
  });

  it('is not that of the near detail’s walls, which keep the app’s attributes', () => {
    const layers = new TileLayers(new Map());
    const { packed } = build('near');
    const layer = layers.make({ buildings: packed }, { x: 0, z: 0, scale: 1 });
    const packer = new Packer().add('buildings', new Mesh(new BoxGeometry(), buildingMaterial()));
    const near = unpack(packer.done().layer).layers.get('buildings')!.children[0] as Mesh;
    const [tiles, detail] = [layer.buildings!, near].map(
      (mesh) => mesh.material as MeshLambertMaterial,
    ) as [MeshLambertMaterial, MeshLambertMaterial];
    expect(detail.customProgramCacheKey()).not.toBe(tiles.customProgramCacheKey());
    const [a, b, app] = [tiles, detail, buildingMaterial()].map(written);
    expect(b!.vertexShader).toBe(app!.vertexShader);
    expect(b!.vertexShader).not.toBe(a!.vertexShader);
    // What a wall looks like is written once, for both.
    expect(b!.fragmentShader).toBe(a!.fragmentShader);
  });
});

const bytesOf = (view: ArrayBufferView) =>
  Buffer.from(view.buffer, view.byteOffset, view.byteLength);
