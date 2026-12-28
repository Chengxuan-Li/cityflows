// Prototype (not for main): patch files, what they change in a tile's buildings, and what is
// reported of the patches that change nothing.
import { describe, expect, it } from 'vitest';
import { assembleBuildings, neighboursNeeded, type TileBuildings } from '../../dev/globe/assemble';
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
} from '../../dev/globe/overture';
import {
  isLicenceExpression,
  patchSet,
  readPatchFile,
  type PatchValues,
} from '../../dev/globe/patches';
import { drawnAs, resolve, scopeAt, worldSheet } from '../../dev/globe/sheets';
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
    const plain = drawnAs(resolve({}, 'osm:way/1', 100, scope));
    const seen = new Set([plain]);
    for (const set of allSeven)
      seen.add(drawnAs(resolve({}, 'osm:way/1', 100, scope, placed(set))));
    expect(seen.size).toBe(8);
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
  const file = fileOf([
    patch('osm:way/1', { height: 12 }, at(2000, 2000)),
    patch('osm:way/2', { height: 12 }, at(EXTENT - 20, 2000)),
  ]);

  it('gives a tile only the patches that touch it', () => {
    const set = patchSet([file]);
    const refs = (tile: TileId) => set.at(tile).patches.map((p) => p.ref);
    expect(refs(here)).toEqual(['osm:way/1', 'osm:way/2']);
    // Its object may reach over the edge and be drawn there.
    expect(refs(east)).toEqual(['osm:way/2']);
    expect(refs({ ...here, x: here.x - 1 })).toEqual([]);
    expect(set.at({ ...here, x: here.x - 1 }).hash).toBe('');
    // A coarse tile has those of the zoom-14 tiles below it.
    expect(refs({ z: 12, x: here.x >> 2, y: here.y >> 2 })).toEqual(['osm:way/1', 'osm:way/2']);
    expect(refs({ z: 12, x: 0, y: 0 })).toEqual([]);
  });

  it('changes the hash of the touched tiles alone', () => {
    const before = patchSet([file]);
    const other = fileOf([patch('osm:way/3', { height: 5 }, at(2000, 2000))], { id: 'other' });
    const after = patchSet([file, other]);
    expect(after.at(here).hash).not.toBe(before.at(here).hash);
    expect(after.at(east).hash).toBe(before.at(east).hash);
    // Anything that reaches a stored tile counts, the credit included.
    const credited = fileOf([...file.patches], { credit: 'B. Mapper' });
    expect(patchSet([credited]).at(east).hash).not.toBe(before.at(east).hash);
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
      applied: [{ file: 'freiburg-roofs', ref: 'osm:way/1' }],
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

  describe('and a building its edge cuts', () => {
    // Most of it lies in the eastern tile, which draws it.
    const west = tileOf(building(5, [EXTENT - 40, 100, 40, 60])),
      rest = tileOf(building(5, [0, 100, 120, 60], {}, east));
    const both = (anchor: [number, number], parts = [west, rest] as const) => {
      const { at: patchesAt } = patchSet([fileOf([patch('osm:way/5', { height: 14 }, anchor)])]);
      const [w, e] = parts;
      expect(neighboursNeeded(here, w)).toContainEqual([1, 0]);
      return {
        west: assembleBuildings(frame, w, [e], sheets, patchesAt(here).patches),
        east: assembleBuildings(tileFrame(east), e, [w], sheets, patchesAt(east).patches),
      };
    };

    it('holds for it from either tile, and is reported once', () => {
      for (const anchor of [at(EXTENT - 20, 130), at(60, 130, east)]) {
        const drawn = both(anchor);
        expect(drawn.west.features).toEqual([]);
        expect(drawn.east.features.map((f) => f.heightM)).toEqual([14]);
        expect(drawn.west.patches).toEqual({ applied: [], unmatched: [] });
        expect(drawn.east.patches.applied).toHaveLength(1);
        expect(drawn.east.patches.unmatched).toEqual([]);
      }
    });

    it('is not applied where the anchor tile holds none of it', () => {
      const inside = tileOf(building(6, [30, 100, 120, 60], {}, east));
      const set = patchSet([fileOf([patch('osm:way/6', { height: 14 }, at(EXTENT - 20, 130))])]);
      const drawn = assembleBuildings(tileFrame(east), inside, [], sheets, set.at(east).patches);
      expect(drawn.features[0]!.heightM).toBe(worldSheet['height.default']);
      expect(drawn.patches).toEqual({ applied: [], unmatched: [] });
      const anchored = assembleBuildings(frame, own, [], sheets, set.at(here).patches);
      expect(anchored.patches.unmatched).toMatchObject([
        { ref: 'osm:way/6', reason: 'no-object', nearest: { ref: 'osm:way/2' } },
      ]);
    });

    it('is reported where the tile that draws it is too far from the anchor', () => {
      const long = [
        tileOf(building(5, [EXTENT - 1500, 100, 1500, 60])),
        tileOf(building(5, [0, 100, 2000, 60], {}, east)),
      ] as const;
      const drawn = both(at(EXTENT - 1400, 130), long);
      expect(drawn.east.features[0]!.heightM).toBe(worldSheet['height.default']);
      expect(drawn.west.patches.unmatched).toMatchObject([
        { reason: 'drawn-elsewhere', nearest: { ref: 'osm:way/5', distanceM: 0 } },
      ]);
    });
  });

  describe('is built', () => {
    const terrain = createTerrain(
      terrainGrid(frame, () => 280),
      [],
    );
    const bytes = (detail: 'near' | 'far', set?: PatchValues) => {
      const { features } = assemble(set ? [patch('osm:way/1', set)] : []);
      const { packed } = buildingMesh(frame, features, terrain, detail);
      return Buffer.concat(
        Object.values(packed.attributes).map(({ array: a }) =>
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
    it('with the height alone, as plain blocks', () => {
      const plain = bytes('far');
      const shown = allSeven.filter((set) => !bytes('far', set).equals(plain));
      expect(shown).toEqual([{ height: 25 }]);
    });
  });
});
