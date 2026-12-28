// Prototype (not for main): what a building's explanation says of each value, in which order, and
// that it agrees with what is drawn.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import {
  explain as explainWith,
  explainSection,
  lostReasons,
  type Candidate,
  type ExplainedProperty,
} from '../../dev/globe/explain';
import {
  EXTENT,
  factsOf,
  tileFrame,
  unitToLonLat,
  type BuildingFacts,
  type Props,
  type Unit,
} from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import { buildingPieces } from '../../src/render3d/roofs';
import {
  resolve,
  scopeAt,
  sheetVersion,
  worldSheet,
  type Region,
  type Sheets,
} from '../../dev/globe/sheets';

const here = { z: 14, x: 8549, y: 5695 };
const anchor = (() => {
  const { lon, lat } = unitToLonLat(here.x * EXTENT + 150, here.y * EXTENT + 130);
  return [lon, lat] as [number, number];
})();
const region: Region = {
  name: 'Freiburg',
  polygon: [
    [7, 47],
    [9, 47],
    [9, 49],
    [7, 49],
  ],
  sheet: { 'roof.shape': { hipped: 1 } },
};
const world = scopeAt({ world: worldSheet }, 0, 0),
  regional = scopeAt({ world: worldSheet, region }, ...anchor);

const osm = { provider: 'osm', dataset: 'OpenStreetMap', record_id: 'w104321754@7' },
  microsoft = { provider: 'microsoft', dataset: 'Microsoft ML Buildings', confidence: 0.97 };
const mapped = (props: Props, ...others: Record<string, unknown>[]) =>
  factsOf({ ...props, sources: JSON.stringify([{ property: '', ...osm }, ...others]) });
const ref = 'osm:way/104321754';
const noParts = { total: 0, ownHeight: 0 };
type Asked = Parameters<typeof explainWith>;
/** Of a building with no parts, unless they are given. */
const explain = (
  facts: Asked[0],
  ref: string,
  areaM2: number,
  scope: Asked[3],
  patches: Asked[4] = [],
  parts: Asked[5] = noParts,
) => explainWith(facts, ref, areaM2, scope, patches, parts);

const header = {
  id: 'freiburg-roofs',
  licence: 'CC0-1.0',
  credit: 'A. Mapper',
  source: 'Seen from the street',
  date: '2026-12-28',
};
const fileOf = (set: PatchValues, changes = {}, more = {}) =>
  readPatchFile(
    JSON.stringify({ header: { ...header, ...changes }, patches: [{ ref, anchor, set, ...more }] }),
  );
const placed = (...files: ReturnType<typeof fileOf>[]) => patchSet(files).at(here).patches;

/** The candidates in short: kind and value, `*` before the one that is drawn. */
const order = ({ candidates }: ExplainedProperty) =>
  candidates.map(({ kind, value, won }) => `${won ? '*' : ''}${kind} ${value}`);
/** Why each candidate lost, as its code; nothing for the winner. */
const codes = ({ candidates }: ExplainedProperty) => candidates.map((c) => c.lostCode);

describe('the sources of the map', () => {
  it('are kept for the whole feature and for single properties', () => {
    const facts = mapped({ height: 10.5 }, { property: '/properties/height', ...microsoft });
    expect(facts.sources).toEqual([
      { dataset: 'OpenStreetMap', record: 'w104321754@7' },
      { property: 'height', dataset: 'Microsoft ML Buildings', confidence: 0.97 },
    ]);
  });

  it('are left out where the attribute is missing or not as expected', () => {
    expect(factsOf({})).toEqual({});
    for (const bad of ['{not json', 'null', '7', '{}', '[null, 4, {"dataset": 3}]'])
      expect(factsOf({ sources: bad }), bad).toEqual({});
    const odd = JSON.stringify([{ dataset: 'X', record_id: 4, confidence: 'high', property: '' }]);
    expect(factsOf({ sources: odd }).sources).toEqual([{ dataset: 'X' }]);
  });
});

describe('explain', () => {
  it('tells a mapped height, a ruled roof and a default colour', () => {
    const facts = mapped({ height: 10.5 }, { property: '/properties/height', ...microsoft });
    const { properties, ...building } = explain(facts, ref, 120.04, regional);
    expect(building).toEqual({
      ref,
      areaM2: 120,
      scope: 'Freiburg',
      source: { dataset: 'OpenStreetMap', record: 'w104321754@7' },
      parts: noParts,
    });

    expect(properties.height).toEqual({
      value: 10.5,
      text: '10.5 m',
      unit: 'm',
      from: 'map',
      candidates: [
        {
          kind: 'map',
          value: 10.5,
          text: '10.5 m',
          won: true,
          origin: { attribute: 'height', dataset: 'Microsoft ML Buildings', confidence: 0.97 },
        },
        {
          kind: 'rule',
          value: 10,
          text: '10 m',
          won: false,
          lostCode: 'map-over-rule',
          lost: 'a mapped value is never changed by a rule',
          origin: {
            sheet: 'world',
            scope: 'world',
            rule: 'height.default',
            setting: 10,
            version: sheetVersion(worldSheet),
          },
        },
      ],
    });
    expect(properties.roofShape).toMatchObject({ value: 'hipped', from: 'rule' });
    expect(properties.roofShape.candidates).toEqual([
      {
        kind: 'rule',
        value: 'hipped',
        text: 'hipped',
        won: true,
        origin: {
          sheet: 'Freiburg',
          scope: 'region',
          rule: 'roof.shape',
          setting: { hipped: 1 },
          version: sheetVersion(region.sheet),
        },
      },
    ]);
    expect(properties.wallColour).toMatchObject({ value: null, from: 'default' });
    expect(order(properties.wallColour)).toEqual(['*default null']);
  });

  it('orders patch, map, rule: the later patch first', () => {
    const facts = mapped({ height: 9, roof_shape: 'gabled', facade_color: '#ffffff' });
    const older = fileOf({ height: 10, roofShape: 'mansard' }, { id: 'older', date: '2026-12-01' }),
      newer = fileOf({ height: 12, wallColour: '#ffd200' }, {}, { confidence: 0.8 });
    for (const patches of [placed(older, newer), placed(newer, older)]) {
      const { height, roofShape, wallColour } = explain(facts, ref, 100, world, patches).properties;
      expect(order(height)).toEqual(['*patch 12', 'patch 10', 'map 9', 'rule 10']);
      expect(codes(height)).toEqual([
        undefined,
        'later-patch',
        'patch-over-map',
        'patch-over-rule',
      ]);
      expect(height.candidates[0]!.origin).toEqual({ ...header, confidence: 0.8 });
      expect(order(roofShape).slice(0, 2)).toEqual(['*patch mansard', 'map gabled']);
      expect(order(wallColour)).toEqual(['*patch #ffd200', 'map #ffffff', 'default null']);
    }
  });

  it('leaves the properties a patch does not set to the map and the rules', () => {
    const { properties } = explain(
      mapped({ roof_shape: 'gabled' }),
      ref,
      100,
      world,
      placed(fileOf({ wallMaterial: 'brick' })),
    );
    expect(properties.wallMaterial.from).toBe('patch');
    expect(properties.roofShape.from).toBe('map');
    expect(properties.height.from).toBe('rule');
  });

  it('orders the rules among themselves', () => {
    const { height } = explain({ levels: 5 }, ref, 100, world).properties;
    expect(order(height)).toEqual(['*rule 15', 'rule 10']);
    expect(height.text).toBe('5 floors × 3 m, roof on top');
    expect(codes(height)).toEqual([undefined, 'floors-known']);

    const hall = explain({}, ref, 5000, regional).properties.roofShape;
    expect(order(hall)).toEqual(['*rule flat', 'rule hipped']);
    expect(hall.candidates[0]!.origin).toMatchObject({ rule: 'roof.flat-above-m2', setting: 600 });
    expect(codes(hall)).toEqual([undefined, 'large-footprint']);

    // That an outbuilding's roof is flat stands in the code, not in a sheet.
    const shed = explain({ sub: 'garage' }, ref, 20, world).properties;
    expect(order(shed.height)).toEqual(['*rule 3', 'rule 10']);
    expect(codes(shed.height)).toEqual([undefined, 'outbuilding']);
    expect(order(shed.roofShape)[0]).toBe('*default flat');
    expect(shed.roofShape.candidates).toHaveLength(2);
    expect(codes(shed.roofShape)).toEqual([undefined, 'outbuilding']);
  });

  it('gives a losing outbuilding’s flat roof the reason of a rule, not of a last resort', () => {
    const shed = { sub: 'garage' };
    const roofOf = (facts: BuildingFacts, areaM2 = 20, patches = placed()) =>
      explain(facts, ref, areaM2, regional, patches).properties.roofShape;
    const mappedShape = roofOf({ ...shed, roofShape: 'gabled' });
    expect(order(mappedShape)).toEqual(['*map gabled', 'default flat', 'rule hipped']);
    expect(codes(mappedShape)).toEqual([undefined, 'map-over-rule', 'map-over-rule']);
    const patched = roofOf(shed, 20, placed(fileOf({ roofShape: 'mansard' })));
    expect(codes(patched)).toEqual([undefined, 'patch-over-rule', 'patch-over-rule']);
    // The footprint is asked before the kind.
    const large = roofOf(shed, 5000);
    expect(order(large)).toEqual(['*rule flat', 'default flat', 'rule hipped']);
    expect(codes(large)).toEqual([undefined, 'large-footprint', 'large-footprint']);
  });

  it('names the attribute a start height was read from', () => {
    const start = (props: Props) => {
      const { minHeight } = explain(
        mapped(props, { property: '/properties/min_floor', ...microsoft }),
        ref,
        100,
        world,
      ).properties;
      return minHeight!.candidates[0]!;
    };
    expect(start({ min_height: 4, min_floor: 2 })).toMatchObject({
      value: 4,
      text: '4 m',
      origin: { attribute: 'min_height', dataset: 'OpenStreetMap' },
    });
    expect(start({ min_floor: 2 })).toMatchObject({
      value: 6,
      text: '2 floors × 3 m',
      origin: { attribute: 'min_floor', dataset: 'Microsoft ML Buildings' },
    });
  });

  it('says what the generator gets of floors at another storey height', () => {
    const scope = scopeAt({ world: { ...worldSheet, 'storey.height': 4 } }, 0, 0);
    const { levels, height } = explain({ levels: 5 }, ref, 100, scope).properties;
    expect(height.value).toBe(20);
    expect(levels).toMatchObject({ value: 5, given: { value: 6.67 } });
    expect(levels.given!.note).toMatch(/3 m.*4 m/);
    expect(explain({ levels: 5 }, ref, 100, world).properties.levels).not.toHaveProperty('given');
    // Under a height the floors are given as they are.
    const patches = placed(fileOf({ height: 30 }));
    expect(explain({ levels: 5 }, ref, 100, scope, patches).properties.levels).not.toHaveProperty(
      'given',
    );
  });

  it('says that mapped floors are not used beside a mapped height', () => {
    const { levels, height } = explain({ heightM: 21, levels: 5 }, ref, 100, world).properties;
    expect(order(levels)).toEqual(['map 5', '*default null']);
    expect(levels).toMatchObject({ value: null, from: 'default' });
    expect(codes(levels)).toEqual(['floors-beside-height', undefined]);
    expect(order(height)).toEqual(['*map 21', 'rule 15', 'rule 10']);
    // Under a patched height, or with no height, they are.
    const patches = placed(fileOf({ height: 30 }));
    expect(order(explain({ levels: 5 }, ref, 100, world, patches).properties.levels)[0]).toBe(
      '*map 5',
    );
    expect(order(explain({ levels: 5 }, ref, 100, world).properties.levels)[0]).toBe('*map 5');
  });

  it('gives no height to a roof a patch made flat', () => {
    const facts = { roofShape: 'gabled', roofHeightM: 4, roofMaterial: 'roof_tiles' };
    const patches = placed(fileOf({ roofShape: 'flat' }));
    const { roofHeight, roofMaterial } = explain(facts, ref, 100, world, patches).properties;
    expect(order(roofHeight)).toEqual(['map 4', '*default null']);
    expect(order(roofMaterial!)).toEqual(['map roof_tiles', '*default null']);
    expect(codes(roofHeight)).toEqual(['roof-made-flat', undefined]);
    const gravel = explain({ roofMaterial: 'gravel' }, ref, 100, world, patches).properties;
    expect(order(gravel.roofMaterial!)[0]).toBe('*map gravel');
  });

  it('names a region called like the world sheet for what it is', () => {
    const scope = scopeAt(
      { world: worldSheet, region: { ...region, name: 'world', sheet: { 'height.default': 7 } } },
      ...anchor,
    );
    expect(explain({}, ref, 100, scope).properties.height.candidates[0]!.origin).toMatchObject({
      scope: 'region',
      setting: 7,
    });
  });

  it('is plain JSON, and changes nothing it is given', () => {
    const facts = mapped({ height: 9, num_floors: 3 });
    const patches = placed(fileOf({ height: 12, levels: 4 }));
    const before = structuredClone({ facts, patches });
    const explanation = explain(facts, ref, 100, regional, patches);
    expect(JSON.parse(JSON.stringify(explanation))).toEqual(explanation);
    expect({ facts, patches }).toEqual(before);
  });

  it('takes a tile’s whole list of patches, and an outline’s ref', () => {
    const other = readPatchFile(
      JSON.stringify({
        header: { ...header, id: 'other' },
        patches: [{ ref: 'osm:way/2', anchor, set: { height: 99 } }],
      }),
    );
    const patches = patchSet([other, fileOf({ height: 12 })]).at(here).patches;
    expect(order(explain({}, `${ref}#1`, 100, world, patches).properties.height)).toEqual([
      '*patch 12',
      'rule 10',
    ]);
  });
});

describe('an explanation and the drawn building', () => {
  const pick = <T>(list: readonly T[], n: number) => list[n % list.length]!;
  /** Every mix of a few mapped values and patches. */
  const cases: [Props, PatchValues[]][] = [];
  const maps: Props[] = [
    {},
    { height: 9 },
    { num_floors: 4 },
    { height: 9, num_floors: 4, roof_shape: 'gabled', roof_height: 2, roof_material: 'roof_tiles' },
    { class: 'garage', facade_color: '#ffffff' },
    { roof_color: '#883322', facade_material: 'brick', roof_material: 'gravel' },
  ];
  const sets: PatchValues[] = [
    { height: 14 },
    { levels: 6 },
    { roofShape: 'flat' },
    { roofShape: 'pyramidal', roofHeight: 5, roofColour: '#1f6fd0' },
    { wallColour: '#ffd200', wallMaterial: 'stone', height: 20 },
  ];
  for (const props of maps) {
    cases.push([props, []]);
    sets.forEach((set, i) => cases.push([props, [set]], [props, [set, pick(sets, i + 1)]]));
  }

  // In units: some 380 m² and 960 m², either side of the rule for flat roofs.
  for (const [storey, width] of [
    [3, 40],
    [3, 100],
    [4, 40],
  ] as const)
    it(`agree in every value, at ${storey} m a storey and ${width} units wide`, () => {
      agree(storey, width);
    });

  /** Compares them for every mix, and gives the reasons met. */
  function agree(storey: number, width: number) {
    const seen = new Set<string>();
    const sheets: Sheets = { world: { ...worldSheet, 'storey.height': storey }, region };
    const scope = scopeAt(sheets, ...anchor);
    const areaM2 = width * 60 * tileFrame(here).mPerUnit ** 2;
    const cm = (n: number) => Math.round(n * 100) / 100;
    const [x, y] = [here.x * EXTENT + 100, here.y * EXTENT + 100];
    const ring: Unit[] = [
      [x, y],
      [x + width, y],
      [x + width, y + 60],
      [x, y + 60],
    ];
    for (const [props, given] of cases) {
      const patches = placed(
        ...given.map((set, i) => fileOf(set, { id: `f${i}`, date: `2026-12-0${i + 1}` })),
      );
      const raw = { id: 'g', type: 3, geometry: [ring], crosses: false };
      const own = {
        buildings: [{ ...raw, props: { ...props, sources: JSON.stringify([osm]) } }],
        parts: [],
      };
      const { features, picks } = assembleBuildings(tileFrame(here), own, [], sheets, patches);
      const feature = features[0]!,
        { facts, why } = picks[0]!;
      const { properties: p } = explain(facts, picks[0]!.ref, areaM2, scope, patches);
      const said = {
        heightM: p.height.value,
        shape: p.roofShape.value,
        roofHeightM: p.roofHeight.value,
        roofColour: p.roofColour.value,
        roofMaterial: p.roofMaterial?.value ?? null,
        colour: p.wallColour.value,
        material: p.wallMaterial.value,
      };
      const name = JSON.stringify([props, given]);
      expect(said, name).toEqual({
        heightM: feature.heightM ?? cm(feature.levels! * 3),
        shape: feature.roof!.shape,
        roofHeightM: feature.roof!.heightM ?? null,
        roofColour: feature.roof!.colour ?? null,
        roofMaterial: feature.roof!.material ?? null,
        colour: feature.colour ?? null,
        material: feature.material ?? null,
      });
      expect(p.levels.given?.value ?? p.levels.value, name).toBe(
        feature.levels === undefined ? null : cm(feature.levels),
      );

      // One candidate wins, and the order is that of the resolver's own record.
      for (const property of Object.values(p))
        expect(property.candidates.filter((c) => c.won)).toHaveLength(1);
      const kinds = { patch: 'patch', mapped: 'map', rule: 'rule' };
      for (const [record, property] of [
        [why.height, p.height],
        [why.roof, p.roofShape],
      ] as const)
        [record, ...(record.lost ?? [])].forEach(({ source, value, scope }, i) => {
          const candidate = property.candidates[i]!;
          const builtIn = source === 'rule' && scope === undefined;
          expect(candidate.kind, name).toBe(builtIn ? 'default' : kinds[source]);
          expect(candidate.text, name).toBe(value);
        });

      for (const { candidates } of Object.values(p))
        for (const { won, lost, lostCode } of candidates) {
          expect(lost, name).toBe(won ? undefined : lostReasons[lostCode!]);
          if (lostCode) seen.add(lostCode);
        }
    }
    return seen;
  }

  it('meet every reason of the closed set, and no other', () => {
    const seen = new Set([...agree(3, 40), ...agree(3, 100)]);
    expect([...seen].sort()).toEqual(Object.keys(lostReasons).sort());
  });

  it('never let a lower kind win over a higher one that can be used', () => {
    const rank: Record<Candidate['kind'], number> = { patch: 0, map: 1, rule: 2, default: 3 };
    const facts: BuildingFacts = { heightM: 9, roofShape: 'gabled', colour: '#ffffff' };
    const patches = placed(fileOf({ height: 12, roofShape: 'hipped', wallColour: '#ffd200' }));
    for (const { candidates } of Object.values(
      explain(facts, ref, 100, world, patches).properties,
    )) {
      const ranks = candidates.map(({ kind }) => rank[kind]);
      expect(ranks).toEqual([...ranks].sort());
    }
  });
});

describe('the panel, of a building that is still drawn by older rules', () => {
  it('says that it is being rebuilt', () => {
    const picked = { explanation: explain({ heightM: 9 }, ref, 100, world) };
    const html = (more: object) =>
      explainSection(() => ({ ...picked, ...more })).html(undefined as never);
    expect(html({ rebuilding: true })).toMatch(/Being rebuilt\. This says how it is drawn now/);
    expect(html({})).not.toMatch(/rebuilt/);
  });
});

describe('a building mapped in parts', () => {
  const box = (w: number): Unit[] => {
    const [x, y] = [here.x * EXTENT + 100, here.y * EXTENT + 100];
    return [
      [x, y],
      [x + w, y],
      [x + w, y + 60],
      [x, y + 60],
    ];
  };
  const raw = (props: Props, w = 100) => ({
    id: 'g',
    type: 3,
    props: { sources: JSON.stringify([osm]), ...props },
    geometry: [box(w)],
    crosses: false,
  });
  /** What is drawn of the building and its one part over all of it, and the explanation. */
  const drawn = (
    props: Props,
    part: Props,
    set: PatchValues = { wallColour: '#ffd200' },
    storey = 3,
  ) => {
    const sheets: Sheets = { world: { ...worldSheet, 'storey.height': storey } };
    const scope = scopeAt(sheets, ...anchor);
    const own = {
      buildings: [raw(props)],
      parts: [{ ...raw({ ...part, building_id: 'g' }), id: 'p' }],
    };
    const patches = placed(fileOf(set));
    const built = assembleBuildings(tileFrame(here), own, [], sheets, patches);
    const { facts } = built.picks[0]!;
    return {
      pieces: buildingPieces(built.features[0]! as Parameters<typeof buildingPieces>[0]),
      explanation: explain(facts, ref, 868, scope, patches, built.patches.applied[0]!.parts),
    };
  };

  it('says that a value which won is not on the parts', () => {
    const { pieces, explanation } = drawn({ height: 20, roof_shape: 'gabled' }, { height: 8 });
    expect(pieces[0]).toMatchObject({ heightM: 8, roof: { shape: 'flat' } });
    expect(explanation.parts).toEqual({ total: 1, ownHeight: 1 });
    expect(explanation.properties.height).toMatchObject({ value: 20, onParts: 'not-used' });
    expect(explanation.properties.roofShape).toMatchObject({
      value: 'gabled',
      onParts: 'not-used',
    });
  });

  it('says so where there are none, and marks no property', () => {
    const explanation = explain({ heightM: 9 }, ref, 100, world);
    expect(explanation.parts).toEqual({ total: 0, ownHeight: 0 });
    for (const property of Object.values(explanation.properties))
      expect(property).not.toHaveProperty('onParts');
  });

  it('says so where the parts are not known, everywhere', () => {
    const explanation = explainWith({ heightM: 20 }, ref, 100, world, [], undefined);
    expect(explanation.parts).toBe('not-known');
    for (const property of Object.values(explanation.properties))
      expect(property.onParts).toBe('not-known');
    expect(JSON.parse(JSON.stringify(explanation))).toEqual(explanation);
    // @ts-expect-error Leaving the parts out does not compile.
    expect(explainWith({ heightM: 20 }, ref, 100, world, []).parts).toBe('not-known');
  });

  for (const storey of [3, 4])
    it(`says what a part gets of floors, at ${storey} m a storey`, () => {
      const { pieces, explanation } = drawn({ num_floors: 5 }, {}, undefined, storey);
      const { height, levels } = explanation.properties;
      expect(height).toMatchObject({ value: 5 * storey, onParts: 'unless-own' });
      expect(height.partsGet!.value).toBe(5 * storey + 4);
      expect(pieces[0]!.heightM).toBe(height.partsGet!.value);
      // The floors reach the part as that height, and not as floors.
      expect(levels.onParts).toBe('unless-own');
      expect(levels.partsGet!.value).toBeNull();
      expect(pieces[0]!.levels).toBeUndefined();
      expect(drawn({ num_floors: 6 }, {}, undefined, storey).pieces[0]!.heightM).toBe(
        6 * storey + 4,
      );
      // A part with floors of its own takes neither.
      const own = drawn({ num_floors: 5 }, { num_floors: 2 }, undefined, storey).explanation;
      for (const { onParts, partsGet } of [own.properties.height, own.properties.levels])
        expect([onParts, partsGet]).toEqual(['not-used', undefined]);
    });

  it('has nothing to add where the height is known', () => {
    const { pieces, explanation } = drawn({ height: 20 }, {});
    expect(pieces[0]!.heightM).toBe(20);
    expect(explanation.properties.height).not.toHaveProperty('partsGet');
  });

  it('goes by the count for the height', () => {
    const onParts = (total: number, ownHeight: number) =>
      explain({}, ref, 100, world, [], { total, ownHeight }).properties.height.onParts;
    expect([onParts(3, 3), onParts(3, 1), onParts(3, 0)]).toEqual([
      'not-used',
      'unless-own',
      'unless-own',
    ]);
  });

  it('marks each property as the parts are drawn', () => {
    const props: Props = {
      roof_material: 'slate',
      roof_orientation: 'along',
      roof_direction: 10,
      min_height: 1,
    };
    const set: PatchValues = {
      height: 20,
      levels: 5,
      roofShape: 'gabled',
      roofHeight: 3,
      roofColour: '#111111',
      wallColour: '#222222',
      wallMaterial: 'brick',
    };
    const plain = drawn(props, {}, set);
    /** Whether a part with nothing of its own is drawn otherwise once the building's value is. */
    const follows = (changed: Props, patched: PatchValues = {}) =>
      JSON.stringify(drawn({ ...props, ...changed }, {}, { ...set, ...patched }).pieces[0]) !==
      JSON.stringify(plain.pieces[0]);
    const found: Record<string, boolean> = {
      height: follows({}, { height: 25 }),
      levels: follows({}, { levels: 6 }),
      roofShape: follows({}, { roofShape: 'hipped' }),
      roofHeight: follows({}, { roofHeight: 4 }),
      roofColour: follows({}, { roofColour: '#333333' }),
      wallColour: follows({}, { wallColour: '#333333' }),
      wallMaterial: follows({}, { wallMaterial: 'stone' }),
      roofMaterial: follows({ roof_material: 'gravel' }),
      roofOrientation: follows({ roof_orientation: 'across' }),
      roofDirection: follows({ roof_direction: 20 }),
      minHeight: follows({ min_height: 2 }),
    };
    const said = Object.entries(plain.explanation.properties);
    expect(said).toHaveLength(11);
    for (const [key, { onParts }] of said)
      expect(onParts, key).toBe(found[key] ? 'unless-own' : 'not-used');
  });
});

describe('the version of a sheet', () => {
  it('changes with any of its rules, and not with their order', () => {
    const { 'height.default': height, ...rest } = worldSheet;
    expect(sheetVersion({ ...rest, 'height.default': height })).toBe(sheetVersion(worldSheet));
    expect(sheetVersion({ ...worldSheet, 'height.default': 11 })).not.toBe(
      sheetVersion(worldSheet),
    );
    // The resolver itself does not see it: the values are the same with and without a version.
    expect(resolve({}, ref, 100, world).heightM).toBe(worldSheet['height.default']);
  });
});

describe('the section', () => {
  const report = undefined as never;

  it('asks for a click where nothing is picked', () => {
    expect(explainSection(() => undefined).html(report)).toMatch(/Click a building/);
  });

  it('shows values with their origin and what they won over', () => {
    const facts = mapped({ height: 9, class: 'house' });
    const patches = placed(fileOf({ height: 12 }));
    const parts = { total: 3, ownHeight: 1 };
    const explanation = explain(facts, ref, 100, world, patches, parts);
    const html = explainSection(() => ({ explanation, gers: 'abc' })).html(report);
    for (const text of ['12 m', 'A. Mapper', 'CC0-1.0', '2026-12-28', 'OpenStreetMap', 'abc'])
      expect(html).toContain(text);
    expect(html).toContain('a patch wins over the map');
    expect(html).toMatch(/3 parts \(1 with a mapped height or floors\)/);
    expect(html).toContain('not on its parts');
  });

  it('says in words that the parts are not known, and what a part gets of floors', () => {
    const unknown = explainWith({ heightM: 9 }, ref, 100, world, [], undefined);
    expect(explainSection(() => ({ explanation: unknown })).html(report)).toMatch(
      /not known whether it is mapped in parts/,
    );
    const floors = explain({ levels: 5 }, ref, 100, world, [], { total: 2, ownHeight: 1 });
    expect(explainSection(() => ({ explanation: floors })).html(report)).toMatch(/get 19 m/);
    const whole = explain({ heightM: 9 }, ref, 100, world);
    expect(explainSection(() => ({ explanation: whole })).html(report)).not.toMatch(/parts/);
  });

  it('says where a tile kept no sources', () => {
    const explanation = explain({ heightM: 9 }, ref, 100, world);
    const html = explainSection(() => ({ explanation })).html(report);
    expect(html).toMatch(/mapped: source not recorded for this tile/);
  });

  it('escapes what comes from the map and from patch files', () => {
    const evil = `<img src=x onerror="alert('1')">&`;
    const facts: BuildingFacts = {
      name: evil,
      sub: evil,
      colour: evil,
      material: evil,
      roofMaterial: evil,
      sources: [{ dataset: evil, record: evil }],
    };
    const patches = placed(
      fileOf({ height: 12 }, { id: evil, credit: evil, source: evil }, { evidence: evil }),
    );
    const scope = scopeAt({ world: worldSheet, region: { ...region, name: evil } }, ...anchor);
    const html = explainSection(() => ({
      explanation: { ...explain(facts, ref, 100, scope, patches), ref: evil },
      gers: evil,
      updated: evil,
      tile: evil,
    })).html(report);
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/&(?!amp;|lt;|gt;|quot;|#39;)/);
  });
});
