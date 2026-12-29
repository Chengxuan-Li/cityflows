// Prototype (not for main): patch files, what they change in a tile's buildings, and what is
// reported of the patches that change nothing.
import { describe, expect, it, vi } from 'vitest';
import {
  assembleBuildings,
  drawnAs,
  neighboursNeeded,
  type TileBuildings,
} from '../../dev/globe/assemble';
import { terrainGrid } from '../../dev/globe/ground';
import { buildingMesh } from '../../dev/globe/job-build';
import {
  EXTENT,
  tileFrame,
  unitToLonLat,
  type Props,
  type RawFeature,
  type TileId,
  type Unit,
  type BuildingFacts,
} from '../../dev/globe/overture';
import {
  PATCH_FILE_BYTES,
  isLicenceExpression,
  patchSet,
  patchText,
  readPatchFile,
  wholeReport,
  type PatchValues,
} from '../../dev/globe/patches';
import { overviewOf, reportOf } from '../../dev/globe/patch-report';
import { creditOf, patchesSection, type PanelApp, type Report } from '../../dev/globe/panel';
import { resolve, scopeAt, worldSheet } from '../../dev/globe/sheets';
import { mappedRoofShape } from '../../src/render3d/facade-style';
import { createTerrain } from '../../src/render3d/terrain';

const here: TileId = { z: 14, x: 8549, y: 5695 },
  east: TileId = { ...here, x: here.x + 1 };
const sheets = { world: worldSheet };

/** Longitude and latitude of a place in a tile, in units from its corner. */
const at = (x: number, y: number, tile = here): [number, number] => {
  const { lon, lat } = unitToLonLat(tile.x * EXTENT + x, tile.y * EXTENT + y);
  return [lon, lat];
};

const header = {
  id: 'freiburg-roofs',
  licence: 'CC-BY-4.0',
  credit: 'A. Mapper',
  source: 'Seen from the street',
  date: '2026-12-01',
};
const fileOf = (patches: unknown[], changes: Record<string, unknown> = {}) =>
  readPatchFile(JSON.stringify({ header: { ...header, ...changes }, patches }));
const patch = (ref: string, set: PatchValues, anchor = at(150, 150)) => ({ ref, anchor, set });

/** A building in `tile`, `x` to `x + w` and `y` to `y + h` in units from its corner. */
const building = (
  way: number,
  [x, y, w, h]: [number, number, number, number],
  props: Props = {},
  tile = here,
): RawFeature => {
  const X = tile.x * EXTENT + x,
    Y = tile.y * EXTENT + y;
  const ring: Unit[] = [
    [X, Y],
    [X + w, Y],
    [X + w, Y + h],
    [X, Y + h],
  ];
  return {
    id: `gers-${way}`,
    type: 3,
    props: {
      ...props,
      sources: JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `w${way}@1` }]),
    },
    geometry: [ring],
    crosses: x <= 0 || y <= 0 || x + w >= EXTENT || y + h >= EXTENT,
  };
};
const tileOf = (...buildings: RawFeature[]): TileBuildings => ({ buildings, parts: [] });

describe('a patch file', () => {
  const one = patch('osm:way/1', { height: 12 });

  it('is refused without a named licence', () => {
    for (const licence of [undefined, '', '  ', 'NONE', 'NOASSERTION', 'CC BY 4.0', 7])
      expect(() => fileOf([one], { licence })).toThrow(/refused.*licence/i);
    expect(() => readPatchFile(JSON.stringify([one]))).toThrow(/refused/);
    expect(() => readPatchFile('{"header":')).toThrow(/refused.*JSON/);
  });

  it('is refused without a credit, a source or a date', () => {
    for (const key of ['id', 'credit', 'source', 'date'])
      expect(() => fileOf([one], { [key]: '' })).toThrow(key);
    expect(() => fileOf([one], { date: '1 December' })).toThrow('date');
  });

  it('takes a well-formed licence expression', () => {
    for (const good of [
      'ODbL-1.0',
      'GPL-2.0+',
      'MIT OR Apache-2.0',
      '(MIT AND CC0-1.0) OR (GPL-2.0-only WITH Classpath-exception-2.0)',
      'LicenseRef-city-of-freiburg',
      'DocumentRef-terms:LicenseRef-1',
    ])
      expect(isLicenceExpression(good), good).toBe(true);
    for (const bad of [
      'MIT OR',
      'OR MIT',
      'MIT Apache-2.0',
      '(MIT',
      'MIT)',
      '()',
      'a/b',
      'MIT WITH',
    ])
      expect(isLicenceExpression(bad), bad).toBe(false);
  });

  it('gives a reason for each patch it rejects and keeps the others', () => {
    const bad: [unknown, RegExp][] = [
      [patch('osm:way/2', { height: -5 }), /set\.height/],
      [patch('osm:way/2', { height: 100000 }), /set\.height/],
      [patch('osm:way/2', { levels: 2.5 }), /set\.levels/],
      [patch('osm:way/2', { roofShape: 'pointy' as 'flat' }), /set\.roofShape/],
      [patch('osm:way/2', { roofColour: 'reddish' }), /set\.roofColour/],
      [patch('osm:way/2', { wallMaterial: 'cheese' as 'brick' }), /set\.wallMaterial/],
      [patch('osm:way/2', { height: '12' as unknown as number }), /set\.height/],
      [patch('osm:way/2', { name: 'Town hall' } as PatchValues), /name/],
      [patch('osm:way/2', JSON.parse('{"__proto__":1,"height":4}') as PatchValues), /__proto__/],
      [patch('osm:way/2', {}), /set/],
      [patch('way/2', { height: 4 }), /ref/],
      [patch('osm:way/2#1', { height: 4 }), /ref/],
      [patch('osm:way/2', { height: 4 }, [200, 48]), /anchor/],
      [patch('osm:way/2', { height: 4 }, [7, 89]), /anchor/],
      [{ ...one, confidence: 2 }, /confidence/],
      [{ ...one, evidence: 5 }, /evidence/],
      ['height', /./],
    ];
    const file = fileOf([one, ...bad.map(([entry]) => entry)]);
    expect(file.patches).toEqual([one]);
    expect(file.rejected.map((r) => r.index)).toEqual(bad.map((_, i) => i + 1));
    file.rejected.forEach((r, i) => expect(r.reason).toMatch(bad[i]![1]));
    expect(file.rejected[0]!.ref).toBe('osm:way/2');
  });

  it('applies nothing of a patch with one bad value', () => {
    const file = fileOf([patch('osm:way/1', { height: 12, levels: 2.5 })]);
    expect(file.patches).toEqual([]);
    expect(file.rejected).toHaveLength(1);
  });
});

describe('the text of a patch file', () => {
  const most = new Uint8Array(PATCH_FILE_BYTES).fill(32);
  const over = /refused: it is longer than 4 MB/;
  /** A response that comes in pieces, and how many of them were asked for. */
  const inPieces = (pieces: number, headers = {}) => {
    const asked = { pieces: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        pull(to) {
          if (asked.pieces++ < pieces) to.enqueue(new Uint8Array(1e6).fill(32));
          else to.close();
        },
        cancel: () => void (asked.cancelled = true),
      },
      { highWaterMark: 0 },
    );
    return { asked, response: new Response(body, { headers }) };
  };

  it('is that of the file, dropped or fetched', async () => {
    const text = '{"credit": "Münster"}';
    expect(await patchText(new Blob([text]))).toBe(text);
    expect(await patchText(new Response(text))).toBe(text);
    expect(await patchText(new Response())).toBe('');
    expect(await patchText(new Blob([most]))).toHaveLength(PATCH_FILE_BYTES);
    expect(await patchText(inPieces(4).response)).toHaveLength(PATCH_FILE_BYTES);
  });

  it('is refused if it is too long, before it is all read', async () => {
    const dropped = new Blob([most, ' ']);
    const read = vi.spyOn(dropped, 'text');
    await expect(patchText(dropped)).rejects.toThrow(over);
    expect(read).not.toHaveBeenCalled();
    // By its header; and by what came, where there is none or it is wrong.
    const told = inPieces(9, { 'Content-Length': '9000000' });
    await expect(patchText(told.response)).rejects.toThrow(over);
    expect(told.asked).toEqual({ pieces: 0, cancelled: true });
    for (const headers of [{}, { 'Content-Length': '10' }]) {
      const { asked, response } = inPieces(9, headers);
      await expect(patchText(response)).rejects.toThrow(over);
      expect(asked).toEqual({ pieces: 5, cancelled: true });
    }
  });

  it('has its credit cut in the footer', () => {
    const of = (credit: string, licence = 'CC0-1.0') =>
      creditOf([
        { header: { credit, licence } } as unknown as Parameters<typeof creditOf>[0][number],
      ]);
    expect(of('A. Mapper')).toBe(' · A. Mapper (CC0-1.0)');
    expect(of('x'.repeat(120))).toBe(` · ${'x'.repeat(120)} (CC0-1.0)`);
    expect(of('x'.repeat(9000))).toBe(` · ${'x'.repeat(119)}… (CC0-1.0)`);
  });
});

describe('the resolved values', () => {
  const scope = scopeAt(sheets, 7.85, 48);
  const placed = (set: PatchValues, changes = {}) =>
    patchSet([fileOf([{ ...patch('osm:way/1', set), confidence: 0.8 }], changes)]).at(here).patches;
  const from = { source: 'patch', patch: { file: header, confidence: 0.8 } };

  it('a patch beats a rule, which is kept', () => {
    const { heightM, roofShape, why } = resolve(
      {},
      'osm:way/1',
      100,
      scope,
      placed({ height: 14.5, roofShape: 'mansard' }),
    );
    expect({ heightM, roofShape }).toEqual({ heightM: 14.5, roofShape: 'mansard' });
    const unpatched = resolve({}, 'osm:way/1', 100, scope).why;
    expect(why.height).toEqual({ ...from, value: '14.5 m', lost: [unpatched.height] });
    expect(why.roof).toEqual({ ...from, value: 'mansard', lost: [unpatched.roof] });
    expect(unpatched.height).toMatchObject({ source: 'rule', rule: 'height.default' });
  });

  it('a patch beats the map only where it sets a value', () => {
    const facts = { heightM: 21, roofShape: 'hipped', roofHeightM: 3, colour: '#ffffff' };
    const { heightM, roofShape, roofHeightM, wallColour, why } = resolve(
      facts,
      'osm:way/1',
      100,
      scope,
      placed({ height: 18, wallColour: '#aa3322' }),
    );
    expect({ heightM, roofShape, roofHeightM, wallColour }).toEqual({
      heightM: 18,
      roofShape: 'hipped',
      roofHeightM: 3,
      wallColour: '#aa3322',
    });
    expect(why).toEqual({
      height: { ...from, value: '18 m', lost: [{ value: '21 m', source: 'mapped' }] },
      roof: { value: 'hipped', source: 'mapped' },
      wallColour: { ...from, value: '#aa3322', lost: [{ value: '#ffffff', source: 'mapped' }] },
    });
  });

  it('patched floors take the storey rule, or stand under a mapped height', () => {
    const open = resolve({ levels: 2 }, 'osm:way/1', 100, scope, placed({ levels: 5 }));
    expect(open).toMatchObject({ heightM: undefined, levels: 5 });
    expect(open.why.height).toMatchObject({ source: 'rule', rule: 'storey.height' });
    expect(open.why.levels).toEqual({
      ...from,
      value: '5',
      lost: [{ value: '2', source: 'mapped' }],
    });
    const mapped = resolve({ heightM: 21 }, 'osm:way/1', 100, scope, placed({ levels: 5 }));
    expect(mapped).toMatchObject({ heightM: 21, levels: 5 });
    expect(mapped.why.height).toEqual({ value: '21 m', source: 'mapped' });
    expect(mapped.why.levels).toEqual({ ...from, value: '5' });
  });

  it('a patched height leaves the mapped floors as they are', () => {
    const { heightM, levels, why } = resolve(
      { levels: 5 },
      'osm:way/1',
      100,
      scope,
      placed({ height: 30 }),
    );
    expect({ heightM, levels }).toEqual({ heightM: 30, levels: 5 });
    expect(why.levels).toEqual({ value: '5', source: 'mapped' });
    expect(why.height.lost).toMatchObject([{ rule: 'storey.height' }]);
  });

  it('the later of two patches wins, whichever file is given first', () => {
    const older = fileOf([patch('osm:way/1', { height: 10, levels: 3 })], { id: 'older' }),
      newer = fileOf([patch('osm:way/1', { height: 12 })], { date: '2026-12-02' });
    for (const files of [
      [older, newer],
      [newer, older],
    ]) {
      const { patches } = patchSet(files).at(here);
      const { heightM, levels, why } = resolve({ heightM: 9 }, 'osm:way/1', 100, scope, patches);
      expect({ heightM, levels }).toEqual({ heightM: 12, levels: 3 });
      expect(why.height.lost!.map((w) => w.value)).toEqual(['10 m', '9 m']);
      expect(why.height.lost![0]!.patch!.file.id).toBe('older');
    }
  });

  it('is described anew for each property a patch changes', () => {
    const plain = drawnAs({}, resolve({}, 'osm:way/1', 100, scope));
    const seen = new Set([plain]);
    for (const set of allSeven)
      seen.add(drawnAs({}, resolve({}, 'osm:way/1', 100, scope, placed(set))));
    expect(seen.size).toBe(8);
  });

  it('is described by the roof it is drawn with, and not by who said so', () => {
    const drawn = (facts: BuildingFacts, set: PatchValues) =>
      drawnAs(facts, resolve(facts, 'osm:way/1', 100, scope, placed(set)));
    // To the last digit: what is drawn is not rounded.
    expect(drawn({}, { roofHeight: 2.04 })).not.toBe(drawn({}, { roofHeight: 2 }));
    // A roof that is flat on the map may have a height and tiles there; one made flat has none.
    const flat: BuildingFacts = { roofShape: 'flat', roofHeightM: 3, roofMaterial: 'roof_tiles' };
    expect(drawn(flat, { roofShape: 'flat' })).not.toBe(drawn(flat, {}));
    // What the map says already changes nothing.
    const said: BuildingFacts = { heightM: 9, roofShape: 'gabled', roofHeightM: 3 };
    const again = { height: 9, roofShape: 'gabled', roofHeight: 3 } as const;
    expect(drawn(said, again)).toBe(drawn(said, {}));
  });
});

/** One patch for each property of the first version. */
const allSeven: PatchValues[] = [
  { height: 25 },
  { levels: 6 },
  { roofShape: 'pyramidal' },
  { roofHeight: 2 },
  { roofColour: '#2040c0' },
  { wallColour: '#c02040' },
  { wallMaterial: 'brick' },
];

describe('the index', () => {
  const farEast: TileId = { ...here, x: here.x + 2 };
  const file = fileOf([
    patch('osm:way/1', { height: 12 }, at(2000, 2000)),
    patch('osm:way/2', { height: 12 }, at(2000, 2000, east)),
  ]);

  it('gives a tile the patches anchored in it and in its eight neighbours', () => {
    const set = patchSet([file]);
    const refs = (tile: TileId) => set.at(tile).patches.map((p) => p.ref);
    expect(refs(here)).toEqual(['osm:way/1', 'osm:way/2']);
    expect(refs({ ...here, y: here.y + 1 })).toEqual(['osm:way/1', 'osm:way/2']);
    // Its object may reach over the edge and be drawn there.
    expect(refs(farEast)).toEqual(['osm:way/2']);
    expect(refs({ ...here, x: here.x - 2 })).toEqual([]);
    expect(set.at({ ...here, x: here.x - 2 }).hash).toBe('');
    // A coarse tile has those of the zoom-14 tiles below it.
    expect(refs({ z: 12, x: here.x >> 2, y: here.y >> 2 })).toEqual(['osm:way/1', 'osm:way/2']);
    expect(refs({ z: 12, x: 0, y: 0 })).toEqual([]);
  });

  it('changes the hash of the touched tiles alone', () => {
    const before = patchSet([file]);
    const other = fileOf([patch('osm:way/3', { height: 5 }, at(2000, 2000))], { id: 'other' });
    const after = patchSet([file, other]);
    expect(after.at(here).hash).not.toBe(before.at(here).hash);
    expect(after.at(east).hash).not.toBe(before.at(east).hash);
    expect(after.at(farEast).hash).toBe(before.at(farEast).hash);
    // Anything that reaches a stored tile counts, the credit included.
    const credited = fileOf([...file.patches], { credit: 'B. Mapper' });
    expect(patchSet([credited]).at(farEast).hash).not.toBe(before.at(farEast).hash);
  });

  it('gives the near detail those of the tiles beside it too, but for what only paints there', () => {
    const at2 = (x: number, y = 0): TileId => ({ ...here, x: here.x - x, y: here.y - y });
    const list = (set: PatchValues[], id = 'x') =>
      fileOf(
        set.map((values, i) => patch(`osm:way/${i + 1}`, values, at(9, 9))),
        { id },
      );
    const set = patchSet([list([{ height: 12 }, { wallColour: '#112233' }])]);
    const refs = (tile: TileId) => set.round(tile).patches.map((p) => p.ref);
    // As for any view in the tile of the anchor and the eight round it, the hash too.
    for (const tile of [here, at2(1), at2(-1, 1)]) expect(set.round(tile)).toEqual(set.at(tile));
    // Two tiles off it can be a building of the tile between, which is drawn there: its height tells.
    expect(refs(at2(2))).toEqual(['osm:way/1']);
    expect(refs(at2(-1, 2))).toEqual(['osm:way/1']);
    expect(set.at(at2(2)).hash).toBe('');
    expect(refs(at2(3))).toEqual([]);
    expect(set.round(at2(3)).hash).toBe('');
    const hash = (values: PatchValues) => patchSet([list([values])]).round(at2(2)).hash;
    expect(hash({ height: 12 })).not.toBe(hash({ height: 13 }));
    expect(hash({ height: 12, wallColour: '#112233' })).toBe(hash({ height: 12 }));
    expect(hash({ wallColour: '#112233' })).toBe('');
    // The later one still wins, whichever is nearer.
    const near = {
      ...list([{ height: 5 }], 'near'),
      header: { ...header, id: 'near', date: '2026-12-02' },
    };
    const far = fileOf([patch('osm:way/1', { height: 6 }, at(9, 9, at2(2)))]);
    expect(
      patchSet([near, far])
        .round(here)
        .patches.map((p) => p.set.height),
    ).toEqual([6, 5]);
  });

  it('hashes the same patches the same, in whatever order they come', () => {
    const other = fileOf([patch('osm:way/3', { height: 5, levels: 1 })], { id: 'other' });
    const turned = fileOf(
      [{ set: { levels: 1, height: 5 }, anchor: at(150, 150), ref: 'osm:way/3' }],
      {
        id: 'other',
      },
    );
    expect(patchSet([file, other]).at(here).hash).toBe(patchSet([turned, file]).at(here).hash);
  });

  it('takes the last file of an id', () => {
    const next = fileOf([patch('osm:way/9', { height: 3 })]);
    expect(
      patchSet([file, next])
        .at(here)
        .patches.map((p) => p.ref),
    ).toEqual(['osm:way/9']);
  });
});

describe('a tile with patches', () => {
  const own = tileOf(
    building(1, [100, 100, 100, 60], { height: 9 }),
    building(2, [400, 100, 100, 60], { height: 9 }),
  );
  const frame = tileFrame(here);
  const assemble = (patches: unknown[], buildings = own) =>
    assembleBuildings(frame, buildings, [], sheets, patchSet([fileOf(patches)]).at(here).patches);

  it('draws the patched values on the object with that ref and on no other', () => {
    const plain = assembleBuildings(frame, own, [], sheets);
    const { features, picks, patches } = assemble([
      patch('osm:way/1', {
        height: 14,
        levels: 4,
        roofShape: 'gabled',
        roofHeight: 4,
        roofColour: '#883322',
        wallColour: '#eeeedd',
        wallMaterial: 'plaster',
      }),
    ]);
    expect(features[0]).toMatchObject({
      heightM: 14,
      levels: 4,
      roof: { shape: 'gabled', heightM: 4, colour: '#883322' },
      colour: '#eeeedd',
      material: 'plaster',
    });
    expect(picks[0]!.topM).toBe(14);
    // The map's own values stay what they were.
    expect(picks[0]!.facts.heightM).toBe(9);
    expect(picks[0]!.why.height.patch!.file).toEqual(header);
    expect(features[1]).toEqual(plain.features[1]);
    expect(picks[1]).toEqual(plain.picks[1]);
    expect(patches).toEqual({
      applied: [{ file: 'freiburg-roofs', ref: 'osm:way/1', anchor: at(150, 150) }],
      unmatched: [],
    });
  });

  it('goes by the ref even where the anchor lies on another building', () => {
    const { features } = assemble([patch('osm:way/1', { height: 14 }, at(450, 130))]);
    expect(features.map((f) => f.heightM)).toEqual([14, 9]);
  });

  it('reports a patch with no object, and the nearest one, and applies nothing', () => {
    const plain = assembleBuildings(frame, own, [], sheets);
    const { features, patches } = assemble([
      patch('osm:way/77', { height: 14 }, at(520, 130)),
      patch('osm:way/78', { height: 14 }, at(150, 130)),
    ]);
    expect(features).toEqual(plain.features);
    expect(patches.applied).toEqual([]);
    expect(patches.unmatched).toEqual([
      {
        file: 'freiburg-roofs',
        ref: 'osm:way/77',
        anchor: at(520, 130),
        tile: '14/8549/5695',
        reason: 'no-object',
        nearest: { ref: 'osm:way/2', distanceM: Math.round(200 * frame.mPerUnit) / 10 },
      },
      expect.objectContaining({ nearest: { ref: 'osm:way/1', distanceM: 0 } }),
    ]);
    const empty = assemble([patch('osm:way/77', { height: 14 })], tileOf()).patches.unmatched;
    expect(empty).toHaveLength(1);
    expect(empty[0]).not.toHaveProperty('nearest');
  });

  it('patches every outline of an object with several', () => {
    const [a, b] = own.buildings as [RawFeature, RawFeature];
    const both = tileOf({ ...a, geometry: [...a.geometry, ...b.geometry] });
    const { features, patches } = assemble([patch('osm:way/1', { height: 14 })], both);
    expect(features.map((f) => [f.ref, f.heightM])).toEqual([
      ['osm:way/1#0', 14],
      ['osm:way/1#1', 14],
    ]);
    expect(patches.applied).toHaveLength(1);
  });

  describe('and a building tile edges cut', () => {
    /** Overture's pieces reach this far past their tile's edge. */
    const MARGIN = 64;
    /** A building over a row of tiles from `here` eastward, `x0` to `x1` in units from the corner
     * of `here`, as each tile holds it: the piece in the tile and in its margin. */
    const cut = (x0: number, x1: number, tiles: number): TileBuildings[] =>
      Array.from({ length: tiles }, (_, i) => {
        const from = Math.max(x0 - i * EXTENT, -MARGIN),
          to = Math.min(x1 - i * EXTENT, EXTENT + MARGIN);
        const tile = { ...here, x: here.x + i };
        return from < to ? tileOf(building(5, [from, 100, to - from, 60], {}, tile)) : tileOf();
      });
    /** Each tile of the row built with the patches it is given, and the one report of them all. */
    const build = (row: TileBuildings[], anchor: [number, number], ref = 'osm:way/5') => {
      const set = patchSet([fileOf([patch(ref, { height: 14 }, anchor)])]);
      const built = row.map((mine, i) => {
        const tile = { ...here, x: here.x + i };
        const near = neighboursNeeded(tile, mine).map(([dx]) => row[i + dx] ?? tileOf());
        return assembleBuildings(tileFrame(tile), mine, near, sheets, set.at(tile).patches);
      });
      return {
        heights: built.map(({ features }) => features.map((f) => f.heightM)),
        reports: built.map(({ patches }) => patches),
        whole: wholeReport(built.map(({ patches }) => patches)),
      };
    };
    const applied = (anchor: [number, number]) => [
      { file: 'freiburg-roofs', ref: 'osm:way/5', anchor },
    ];

    // Overhangs shorter and longer than the margin, drawn by the one tile and by the other.
    for (const [x0, x1, drawer] of [
      [EXTENT - 20, EXTENT + 300, 1],
      [EXTENT - 200, EXTENT + 600, 1],
      [EXTENT - 300, EXTENT + 20, 0],
      [EXTENT - 600, EXTENT + 200, 0],
    ] as const)
      for (const x of [x0 + 5, x1 - 5])
        it(`patches it from ${x0 - EXTENT} to ${x1 - EXTENT}, anchored at ${x - EXTENT}`, () => {
          const anchor = at(x, 130);
          const { heights, reports, whole } = build(cut(x0, x1, 2), anchor);
          expect(heights).toEqual(drawer ? [[], [14]] : [[14], []]);
          expect(reports.map((r) => r.unmatched)).toEqual([[], []]);
          expect(whole).toEqual({ applied: applied(anchor), unmatched: [] });
        });

    it('patches one that crosses a whole tile, from its far end', () => {
      const anchor = at(EXTENT - 90, 130);
      const { heights, whole } = build(cut(EXTENT - 100, 2 * EXTENT + 900, 3), anchor);
      expect(heights).toEqual([[], [14], []]);
      expect(whole).toEqual({ applied: applied(anchor), unmatched: [] });
    });

    it('says so where one is too large to be patched whole', () => {
      // Over four tiles or more, several tiles draw a stretch each, patched or not.
      const { heights, whole } = build(
        cut(EXTENT - 100, 5 * EXTENT + 900, 6),
        at(EXTENT - 90, 130),
      );
      expect(heights[1]).toEqual([14]);
      expect(heights[4]).toEqual([worldSheet['height.default']]);
      expect(whole.applied).toHaveLength(1);
      expect(whole.unmatched).toMatchObject([
        { ref: 'osm:way/5', reason: 'too-large', nearest: { ref: 'osm:way/5', distanceM: 0 } },
      ]);
    });

    it('says so where the tile that draws it is just out of reach', () => {
      // From the last units of the anchor's tile through three more: that tile takes the next for the
      // one that draws it, and the next one knows better.
      const anchor = at(EXTENT - 5, 130);
      const row = cut(EXTENT - 10, 4 * EXTENT, 4);
      const { heights, reports, whole } = build(row, anchor);
      expect(heights).toEqual([[], [], [worldSheet['height.default']], []]);
      expect(reports.map(({ unmatched }) => unmatched.length)).toEqual([0, 1, 0, 0]);
      expect(whole.applied).toEqual([]);
      expect(whole.unmatched).toMatchObject([
        { ref: 'osm:way/5', reason: 'too-large', nearest: { ref: 'osm:way/5', distanceM: 0 } },
      ]);
    });

    it('goes by the ref where the anchor misses the tile of its building', () => {
      const row = [own, tileOf(building(6, [300, 100, 120, 60], {}, east))];
      const { heights, reports, whole } = build(row, at(EXTENT - 20, 130), 'osm:way/6');
      expect(heights[1]).toEqual([14]);
      // The anchor's tile cannot see the building; the whole report knows better.
      expect(reports[0]!.unmatched).toMatchObject([{ ref: 'osm:way/6', reason: 'no-object' }]);
      expect(whole.applied).toHaveLength(1);
      expect(whole.unmatched).toEqual([]);
    });
  });

  it('draws a patched flat roof as a flat roof the map gives', () => {
    const tiled = tileOf(
      building(1, [100, 100, 100, 60], {
        height: 9,
        roof_shape: 'gabled',
        roof_height: 4,
        roof_material: 'roof_tiles',
      }),
    );
    const roofBy = (set: PatchValues) =>
      assemble([patch('osm:way/1', set)], tiled).features[0]!.roof!;
    expect(roofBy({ height: 12 })).toEqual({
      shape: 'gabled',
      heightM: 4,
      material: 'roof_tiles',
    });
    expect(roofBy({ roofShape: 'flat' })).toEqual({ shape: 'flat' });
    expect(mappedRoofShape(roofBy({ roofShape: 'flat', roofHeight: 1 }))).toBe('flat');
    // A material a flat roof can have stays.
    const gravel = tileOf(building(1, [100, 100, 100, 60], { roof_material: 'gravel' }));
    const { features } = assemble([patch('osm:way/1', { roofShape: 'flat' })], gravel);
    expect(features[0]!.roof).toEqual({ shape: 'flat', material: 'gravel' });
  });

  it('counts the parts that may hide a patch', () => {
    const part = (way: number, box: [number, number, number, number], props: Props = {}) =>
      building(way, box, { ...props, building_id: 'gers-1' });
    const parts = [
      part(11, [100, 100, 40, 60], { height: 20 }),
      part(12, [140, 100, 30, 60], { num_floors: 3 }),
      part(13, [170, 100, 30, 60]),
    ];
    const { patches } = assemble([patch('osm:way/1', { height: 14 })], { ...own, parts });
    expect(patches.applied).toEqual([
      {
        file: 'freiburg-roofs',
        ref: 'osm:way/1',
        anchor: at(150, 150),
        parts: { total: 3, ownHeight: 2 },
      },
    ]);
  });

  describe('is built', () => {
    const terrain = createTerrain(
      terrainGrid(frame, () => 280),
      [],
    );
    const bytes = (detail: 'near' | 'far', set?: PatchValues, which?: 'vertices' | 'rows') => {
      const assembled = assemble(set ? [patch('osm:way/1', set)] : []);
      const { packed } = buildingMesh(frame, assembled, terrain, detail, '');
      // The vertices, and the rows of their colours.
      const arrays = Object.values(packed.attributes).map(({ array }) => array);
      const rows = [packed.painting!.texels];
      return Buffer.concat(
        [...(which === 'rows' ? [] : arrays), ...(which === 'vertices' ? [] : rows)].map((a) =>
          Buffer.from(a.buffer as ArrayBuffer, a.byteOffset, a.byteLength),
        ),
      );
    };
    for (const set of allSeven) {
      const name = Object.keys(set)[0]!;
      it(`with ${name}, in the mesh with windows and roofs`, () => {
        // A roof's height shows on a pitched roof alone.
        const roof: PatchValues = { roofShape: 'gabled' };
        expect(bytes('near', { ...roof, ...set }).equals(bytes('near', roof))).toBe(false);
      });
    }
    it('with the height alone in the vertices of plain blocks, and with all else in their colours', () => {
      const shown = (which: 'vertices' | 'rows') => {
        const plain = bytes('far', undefined, which);
        return allSeven.filter((set) => !bytes('far', set, which).equals(plain));
      };
      expect(shown('vertices')).toEqual([{ height: 25 }]);
      expect(shown('rows').map((set) => Object.keys(set)[0])).toEqual([
        'levels',
        'roofShape',
        'roofColour',
        'wallColour',
        'wallMaterial',
      ]);
    });
  });
});

describe('the report of all tiles', () => {
  const around = [-1, 0, 1].flatMap((dy) =>
    [-1, 0, 1].map((dx): TileId => ({ z: 14, x: here.x + dx, y: here.y + dy })),
  );
  const same = (a: TileId, b: TileId) => a.x === b.x && a.y === b.y;
  /** What the tiles say of patches: `here` has building 1, and the tile east of it building 6. */
  const overview = (patches: unknown[], tiles: TileId[]) => {
    const set = patchSet([fileOf(patches)]);
    const held = (tile: TileId) =>
      same(tile, here)
        ? tileOf(building(1, [100, 100, 100, 60]))
        : same(tile, east)
          ? tileOf(building(6, [300, 100, 120, 60], {}, east))
          : tileOf();
    const reports = tiles.map(
      (tile) =>
        assembleBuildings(tileFrame(tile), held(tile), [], sheets, set.at(tile).patches).patches,
    );
    return overviewOf(set, reports, (tile) => tiles.some((t) => same(t, tile)));
  };
  // Its building is in the tile east of its anchor.
  const missing = patch('osm:way/6', { height: 14 }, at(EXTENT - 20, 130));

  it('calls a patch without a building provisional until the tiles round its anchor are built', () => {
    expect(overview([missing], [])).toMatchObject({ applied: [], unmatched: [], waiting: 1 });
    expect(overview([missing], [here])).toMatchObject({
      applied: [],
      unmatched: [{ ref: 'osm:way/6', provisional: true }],
      waiting: 0,
    });
    // It was in the tile next door.
    expect(overview([missing], [here, east])).toMatchObject({
      applied: [{ ref: 'osm:way/6' }],
      unmatched: [],
      waiting: 0,
    });
    const none = patch('osm:way/77', { height: 14 });
    expect(overview([none], around.slice(1)).unmatched[0]).toMatchObject({ provisional: true });
    expect(overview([none], around).unmatched).toMatchObject([
      { ref: 'osm:way/77', provisional: false, nearest: { ref: 'osm:way/1' } },
    ]);
  });

  it('is the same of a tile that was only painted anew', () => {
    const frame = tileFrame(here);
    const own: TileBuildings = {
      buildings: [
        building(1, [100, 100, 100, 60], { height: 9 }),
        building(2, [400, 100, 100, 60], { height: 9 }),
      ],
      parts: [
        building(11, [100, 100, 40, 60], { height: 20, building_id: 'gers-1' }),
        building(12, [140, 100, 30, 60], { building_id: 'gers-1' }),
      ],
    };
    const paint: PatchValues = { roofColour: '#112233' };
    const set = patchSet([
      fileOf([
        patch('osm:way/1', paint),
        patch('osm:way/2', paint, at(450, 130)),
        patch('osm:way/77', paint, at(560, 130)),
        patch('osm:way/78', paint, at(60, 130, east)),
      ]),
    ]).at(here);
    const { picks } = assembleBuildings(frame, own, [], sheets);
    const { patches } = assembleBuildings(frame, own, [], sheets, set.patches);
    expect(patches.applied).toHaveLength(2);
    expect(patches.unmatched).toHaveLength(1);
    expect(reportOf(frame, picks, set)).toEqual({ hash: set.hash, ...patches });
  });

  const panel = (patches: unknown[], tiles: TileId[], refused: string[] = []) => {
    const patchFiles = patches.length
      ? [fileOf(patches, { credit: '<img src=x onerror="alert(1)">', source: 'https://a.example' })]
      : [];
    const app = { state: { patchFiles, refusedPatches: refused } } as unknown as PanelApp;
    return patchesSection(app).html({
      patches: patches.length ? overview(patches, tiles) : undefined,
    } as Report);
  };
  it('is in the panel, with what may still change', () => {
    expect(panel([missing], [here])).toMatch(/osm:way\/6: provisional/);
    expect(panel([patch('osm:way/77', { height: 14 })], around)).toMatch(
      /osm:way\/77: no building with this ref at its anchor; the nearest is osm:way\/1/,
    );
    expect(panel([missing, { ref: 'way/<b>' }], [here])).toMatch(
      /1 not valid.*Entry 2, way\/&lt;b&gt;/s,
    );
  });
  it('shows what a file says as text, and no link', () => {
    const html = panel([missing], [here], ['<b>.json: Patch file refused']);
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).toContain('&lt;b&gt;.json: Patch file refused');
    expect(html).not.toMatch(/<img|<a |href|<b>\.json/);
    expect(html).toContain('https://a.example');
    expect(panel([], [])).toMatch(/Drop a patch file/);
  });
});
