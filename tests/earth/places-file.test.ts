import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { frameOf } from '../../src/earth/contract';
import { applyPlaces } from '../../src/earth/places/apply';
import { matchBuilding, overlap } from '../../src/earth/places/match';
import { move, reversals } from '../../src/earth/places/move';
import { readPlace } from '../../src/earth/places/read';
import type { Place } from '../../src/earth/places/types';
import type { ContextAreaFeature } from '../../src/schema/city';
import { building, tile } from './made-up';
import { area, box, one, place } from './places-made-up';

const example = readFileSync(
  new URL('../../src/earth/places/example.json', import.meta.url),
  'utf8',
);
const errorsOf = (json: unknown) => {
  const read = readPlace(json);
  return read.ok ? [] : read.errors;
};

describe('a place file', () => {
  const files = new URL('../../src/earth/places/files/', import.meta.url);
  const names = readdirSync(files).filter((name) => name.endsWith('.json'));
  it.each(names)('%s, which the page shows, is in order', (name) => {
    const text = readFileSync(new URL(name, files), 'utf8');
    expect(errorsOf(text)).toEqual([]);
    for (const { edit } of (JSON.parse(text) as Place).entries) {
      if (!('model' in edit)) continue;
      const model = readFileSync(new URL(edit.model.file, files));
      expect(createHash('sha256').update(model).digest('hex')).toBe(edit.model.sha256);
      expect(model.subarray(0, 4).toString()).toBe('glTF');
    }
  });

  it('is read as it was written: the example holds each kind of entry', () => {
    const read = readPlace(example);
    expect(errorsOf(example)).toEqual([]);
    expect(read.ok && read.place).toMatchObject(JSON.parse(example) as object);
    const kinds = (read as { place: Place }).place.entries.map(({ affects, edit }) =>
      'model' in edit ? 'model' : Object.keys(affects)[0],
    );
    expect(new Set(kinds)).toEqual(new Set(['area', 'building', 'model', 'junction']));
  });

  it('needs no more of an entry than what it is about, what it says and whose it is', () => {
    const { affects, edit } = one('x', 'a', { set: { levels: 2 } });
    const { at } = { at: (affects.building.outline ?? [])[0]! };
    const least = {
      ...{ affects: { building: { at } }, edit, history: { id: 'my-house' } },
      ...{ author: 'Zoë', source: 'A visit', licence: 'CC0 1.0', date: '2027-01-04' },
    };
    const read = readPlace({ ...place(), entries: [least] });
    expect(errorsOf({ ...place(), entries: [least] })).toEqual([]);
    expect(read.ok && read.place.entries[0]!.history).toEqual({
      ...{ id: 'my-house', basedOn: null, rejected: [], state: 'proposed' },
      log: [{ state: 'proposed', by: 'Zoë', date: '2027-01-04' }],
    });
  });
  it('says the same in schema.json, for a program', () => {
    const text = readFileSync(
      new URL('../../src/earth/places/schema.json', import.meta.url),
      'utf8',
    );
    const schema = z.fromJSONSchema(JSON.parse(text) as Parameters<typeof z.fromJSONSchema>[0]);
    for (const json of [
      example,
      ...names.map((name) => readFileSync(new URL(name, files), 'utf8')),
    ])
      expect(schema.safeParse(JSON.parse(json)).error).toBeUndefined();
    const wrong = [
      { edit: { set: { chimneys: 2 } } },
      { licence: undefined },
      { affects: { building: { osm: 'osm:way/1' } } },
      { edit: { model: { file: '../x.glb' } } },
      { affects: {} },
    ];
    const [entry] = (JSON.parse(example) as Place).entries;
    for (const change of wrong) {
      const file = { ...JSON.parse(example), entries: [{ ...entry, ...change }] } as object;
      expect(schema.safeParse(JSON.parse(JSON.stringify(file))).success).toBe(false);
      expect(errorsOf(JSON.stringify(file))).not.toEqual([]);
    }
  });

  const good = () =>
    JSON.parse(
      JSON.stringify(
        place(
          area('rule', { set: { roofPitchDeg: 30 } }),
          one('roof', 'a', { set: { roof: { shape: 'gabled' } } }),
        ),
      ),
    ) as { entries: Record<string, never>[] } & Record<string, unknown>;
  type Any = Record<string, Record<string, unknown>>;
  const broken = (change: (rule: Any, roof: Any, file: Record<string, unknown>) => void) => {
    const file = good();
    change(file.entries[0] as unknown as Any, file.entries[1] as unknown as Any, file);
    return errorsOf(file).join(' ');
  };
  it.each<[string, Parameters<typeof broken>[0], RegExp]>([
    ['another format', (_, __, file) => (file.format = 'x'), /format/],
    ['an unknown field', (rule) => (rule.script = {}), /script/],
    ['an unknown rule', (rule) => (rule.edit = { set: { chimneys: 2 } }), /chimneys/],
    ['a field of a building in an area', (rule) => (rule.edit = { set: { colour: 1 } }), /colour/],
    [
      'a rule in a building',
      (_, roof) => (roof.edit = { set: { wallColours: [] } }),
      /wallColours/,
    ],
    [
      'an outline without its own terms',
      (_, roof) => delete (roof.affects!.building as Record<string, unknown>).outlineLicence,
      /outlineLicence/,
    ],
    ['an edit that changes nothing', (_, roof) => (roof.edit = { set: {} }), /nothing/],
    [
      'a field both set and cleared',
      (_, roof) => (roof.edit = { set: { heightM: 9 }, clear: ['heightM'] }),
      /both/,
    ],
    ['a colour that is CSS', (_, roof) => (roof.edit = { set: { colour: 'url(//x)' } }), /colour/],
    ['a material nobody draws', (_, r) => (r.edit = { set: { material: 'cheese' } }), /material/],
    ['a height over the limit', (_, roof) => (roof.edit = { set: { heightM: 999 } }), /heightM/],
    [
      'a model from elsewhere',
      (_, r) => (r.edit = { model: { file: '../x.glb', sha256: 'a'.repeat(64), heightM: 9 } }),
      /file/,
    ],
    ['no author', (_, r) => Object.assign(r, { author: undefined }), /author/],
    ['evidence that is no text', (_, r) => Object.assign(r, { evidence: ['x'] }), /evidence/],
    [
      'a building without a place',
      (_, r) => (r.affects = { building: { osm: 'osm:way/1' } }),
      /"at"/,
    ],
    [
      'a decision of nobody knows whom',
      (r) => delete (r.history!.log as { reviewer?: string }[])[1]!.reviewer,
      /reviewer/,
    ],
    ['two entries with one id', (rule) => (rule.history!.id = 'roof'), /twice/],
    ['a base that is not there', (_, roof) => (roof.history!.basedOn = 'gone'), /gone/],
    [
      'a state the log does not end in',
      (r) => (r.history!.state = 'locked'),
      /last one of the log/,
    ],
    [
      'one who accepts their own',
      (rule) => ((rule.history!.log as { by: string }[])[1]!.by = 'Agent One'),
      /accepted by its own author/,
    ],
    [
      'an area as large as a country',
      (r) =>
        (r.affects!.area = [
          [0, 0],
          [9, 0],
          [9, 9],
        ]),
      /large/,
    ],
  ])('is refused with a reason: %s', (_, change, reason) => {
    expect(broken(() => {})).toBe('');
    expect(broken(change)).toMatch(reason);
  });
});

describe('finding a building again', () => {
  const square = (ref: string, x: number, more: Partial<ContextAreaFeature> = {}) =>
    building(ref, x, 0, 10, 10, more);
  const ring = square('', 0).rings[0]!;
  const mark = {
    ...{ ref: 'overture:building/1', osm: 'osm:way/7', outline: [] },
    ...{ outlineSource: 'OpenStreetMap contributors', outlineLicence: 'ODbL 1.0' },
  };
  const osm = { sources: { rings: { source: 'osm:way/7' } } };

  it('goes by the id first, then by the map object, then by where it stands', () => {
    const [byRef, byOsm, there] = [square(mark.ref, 1), square('new', 1, osm), square('near', 0)];
    expect(matchBuilding(mark, { outline: ring }, [there, byOsm, byRef])).toMatchObject({
      by: 'ref',
    });
    expect(matchBuilding(mark, { outline: ring }, [there, byOsm])).toMatchObject({
      by: 'osm',
      found: byOsm,
    });
    const last = matchBuilding(mark, { outline: ring }, [there]);
    expect(last).toMatchObject({ by: 'overlap', found: there });
    expect(last.note).toMatch(/now near/);
  });
  it('tells that it is not sure, and takes none', () => {
    for (const [buildings, note] of [
      [[], /no building/],
      // Split into two halves; one that stands half aside; an id that went elsewhere.
      [[building('l', 0, 0, 5, 10), building('r', 5, 0, 5, 10)], /surely/],
      [[square('aside', 4)], /surely/],
      [[square(mark.ref, 400), square('near', 0)], /elsewhere/],
    ] as const)
      expect(matchBuilding(mark, { outline: ring }, buildings)).toEqual({
        note: expect.stringMatching(note) as string,
      });
  });
  it('goes by a point within it, where that is all there is', () => {
    const at = { x: 5, y: 5 };
    const [here, next] = [square('here', 0), square('next', 10)];
    expect(matchBuilding({}, { at }, [here, next])).toEqual({ found: here, by: 'point' });
    expect(
      matchBuilding({ osm: 'osm:way/7' }, { at }, [square('b', 0, osm), next]).found?.ref,
    ).toBe('b');
    // A wrong id is found out, whether it is of another building or of none.
    expect(matchBuilding({ osm: 'osm:way/7' }, { at }, [here, square('b', 10, osm)])).toEqual({
      note: expect.stringMatching(/elsewhere/) as string,
    });
    expect(matchBuilding({ osm: 'osm:way/8' }, { at }, [here])).toMatchObject({
      ...{ found: here, note: expect.stringMatching(/of no building here/) as string },
    });
    expect(matchBuilding({}, { at }, [square('far', 50)])).toEqual({
      note: 'no building stands there',
    });
  });
  it('tells of an outline that was drawn anew', () => {
    const wider = building(mark.ref, 0, 0, 16, 10);
    expect(overlap(ring, wider.rings[0]!)).toBeCloseTo(0.625, 3);
    expect(matchBuilding(mark, { outline: ring }, [wider])).toMatchObject({
      found: wider,
      note: /62%|63%/,
    });
  });
  it('of an entry that fits no building, none is drawn and it is told', () => {
    const { told, tile: made } = applyPlaces(tile([building('made:z', 500, 500, 10, 10)]), [
      place(one('lost', 'a', { set: { heightM: 30 } })),
    ]);
    expect(told).toEqual([{ entry: 'lost', what: 'missing', note: 'no building stands there' }]);
    expect(made.features[0]).not.toHaveProperty('heightM');
  });
});

describe('the way of an entry', () => {
  const start = place(
    area('rule', { set: { roofPitchDeg: 30 } }, { state: 'proposed' }),
    area('rule-2', { set: { roofPitchDeg: 40 } }, { state: 'proposed', basedOn: 'rule' }),
    one('roof', 'a', { set: { roof: { shape: 'gabled' } } }),
    one('rival', 'a', { set: { roof: { shape: 'hipped' } } }, { basedOn: 'roof' }),
  );
  const day = (n: number) => `2027-02-0${n}`;
  const go = (
    place: Place,
    ...step: Parameters<typeof move> extends [Place, ...infer R] ? R : never
  ) => {
    const moved = move(place, ...step);
    if (!moved.ok) throw new Error(moved.reason);
    return moved.place;
  };
  const stateOf = (place: Place, id: string) =>
    place.entries.find(({ history }) => history.id === id)!.history.state;

  it('needs another than its author to be accepted', () => {
    expect(
      move(start, 'rule', 'accepted', { by: 'Agent One', reviewer: 'AI', date: day(1) }),
    ).toMatchObject({
      ok: false,
    });
    const taken = go(start, 'rule', 'accepted', { by: 'Agent Two', reviewer: 'AI', date: day(1) });
    expect(stateOf(taken, 'rule')).toBe('accepted');
    expect(stateOf(start, 'rule')).toBe('proposed');
    expect(errorsOf(JSON.stringify(taken))).toEqual([]);
  });
  it('lets a revision take the place of an area rule, and no rival that of a building’s entry', () => {
    const taken = go(start, 'rule', 'accepted', { by: 'Agent Two', reviewer: 'AI', date: day(1) });
    const by = { by: 'Agent Two', reviewer: 'AI' as const, date: day(2) };
    expect(move(taken, 'rule', 'replaced', by)).toMatchObject({ ok: false });
    expect(stateOf(go(taken, 'rule', 'replaced', { ...by, for: 'rule-2' }), 'rule')).toBe(
      'replaced',
    );
    expect(move(start, 'roof', 'replaced', { ...by, for: 'rival' })).toMatchObject({ ok: false });
    expect(stateOf(go(start, 'roof', 'replaced', { ...by, reviewer: 'person' }), 'roof')).toBe(
      'replaced',
    );
  });
  it('lets a rule about walls that came of a roof rule not take its place', () => {
    const walls = { set: { wallColours: [{ colour: '#224466', share: 1 }] } };
    const both = place(
      area('roofs', { set: { roofPitchDeg: 30 } }),
      area('walls', walls, { basedOn: 'roofs' }),
    );
    const step = { by: 'Agent Two', reviewer: 'AI' as const, date: day(2), for: 'walls' };
    expect(move(both, 'roofs', 'replaced', step)).toMatchObject({ ok: false });
  });
  it('locks an entry at its second reversal, still drawn, until a person decides', () => {
    const to = (place: Place, state: 'accepted' | 'replaced', n: number) =>
      go(place, 'rule', state, { by: 'Agent Two', reviewer: 'AI', date: day(n), for: 'rule-2' });
    const back = to(to(to(start, 'accepted', 1), 'replaced', 2), 'accepted', 3);
    expect(reversals(back.entries[0]!)).toBe(1);
    const locked = to(back, 'replaced', 4);
    expect(stateOf(locked, 'rule')).toBe('locked');
    const again = { by: 'Agent Two', reviewer: 'AI' as const, date: day(5) };
    expect(move(locked, 'rule', 'replaced', again)).toMatchObject({ ok: false });
    expect(stateOf(go(locked, 'rule', 'replaced', { ...again, reviewer: 'person' }), 'rule')).toBe(
      'replaced',
    );
  });
});

it('an area over the edge of a tile reaches the buildings on both sides', () => {
  const here = tile([building('made:w', 0, 0, 10, 10)]);
  const { sideM } = here.frame;
  const id = { ...here.tile, x: here.tile.x + 1 };
  const next = {
    ...{ ...here, tile: id, frame: frameOf(id) },
    features: [building('made:e', -sideM / 2 + 5, 0, 10, 10)],
  };
  const over = area(
    'over',
    { set: { roofPitchDeg: 40 } },
    { where: box(-50, -50, sideM / 2 + 50, 50) },
  );
  const town = { ...place(over), area: box(-50, -50, sideM / 2 + 50, 50) };
  for (const [of, ref] of [
    [here, 'made:w'],
    [next, 'made:e'],
  ] as const)
    expect(applyPlaces(of, [town]).tile.edits).toEqual([
      { edit: { set: { roofPitchDeg: 40 } }, refs: [ref] },
    ]);
});

it('an area ends at each of its sides, wherever its outline begins', () => {
  const round = tile([
    building('made:in', -5, -5, 10, 10),
    ...[building('made:west', -105, -5, 10, 10), building('made:east', 95, -5, 10, 10)],
    ...[building('made:north', -5, -105, 10, 10), building('made:south', -5, 95, 10, 10)],
  ]);
  const where = box(-50, -50, 50, 50);
  for (const first of [0, 1, 2, 3]) {
    const turned = [...where.slice(first), ...where.slice(0, first)];
    const rule = area('rule', { set: { roofPitchDeg: 40 } }, { where: turned });
    expect(applyPlaces(round, [place(rule)]).tile.edits?.map(({ refs }) => refs)).toEqual([
      ['made:in'],
    ]);
  }
});
