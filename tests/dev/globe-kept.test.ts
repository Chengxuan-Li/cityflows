// Prototype (not for main): what a worker keeps of the near detail it built last (dev/globe/kept.ts), so
// that an edit of the tile imports and compiles no more than it must: each edit gives the bytes that a
// worker makes which keeps nothing, and what is kept goes when it is of no more use.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import './globe-town';
import type { Core } from '../../dev/globe/detail';
import type { DetailJob, DetailMessage, PartMessage } from '../../dev/globe/job-detail';
import { EXTENT, unitToLonLat, type TileId, type Unit } from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import { worldSheet, type Property, type Sheet, type Sheets } from '../../dev/globe/sheets';

// Canvases that note what is drawn on them: a picture is those notes. Before the town's own, which note
// nothing.
vi.hoisted(() => {
  class Notes {
    log: unknown[] = [];
    constructor(
      public width = 1,
      public height = 1,
    ) {}
    getContext() {
      const { log } = this;
      const plain = (value: unknown): unknown => (value instanceof Notes ? value.log : value);
      return new Proxy({} as Record<string, unknown>, {
        get:
          (_, name) =>
          (...args: unknown[]) =>
            void log.push([name, ...args.map(plain)]),
        set: (_, name, value) => log.push([name, value]) > 0,
      });
    }
    transferToImageBitmap() {
      return { width: this.width, height: this.height, picture: JSON.stringify(this.log) };
    }
  }
  Object.assign(globalThis, {
    OffscreenCanvas: Notes,
    document: { createElement: () => new Notes() },
  });
});
const made = vi.hoisted(() => ({
  /** Imports and compiles since the last look. */
  imports: 0,
  compiles: 0,
  /** Tiles of streets that were read. */
  streets: 0,
  /** The makers of what is to be hosted that were called since the last look. */
  hosted: [] as string[],
  /** Set: called at each compile. */
  atCompile: undefined as (() => void) | undefined,
  /** Set: the next import finds the memory full. */
  full: false,
  posted: [] as { type: string }[],
  /** Set: a house stands elsewhere on the map. */
  moved: false,
  /** So many more aprons lie one over the other. */
  aprons: 0,
  cancelled: false,
  /** Set: called at each part that is posted. */
  atPart: undefined as (() => void) | undefined,
  /** Set: the store has every near detail, of no parts. */
  stored: false,
}));
vi.mock('../../src/importers/osm/index', async (original) => {
  const real = await original<typeof import('../../src/importers/osm/index')>();
  return {
    ...real,
    importOsmData: (...args: Parameters<typeof real.importOsmData>) => {
      made.imports++;
      if (made.full) throw new RangeError('Array buffer allocation failed');
      return real.importOsmData(...args);
    },
  };
});
vi.mock('../../src/network/compile', async (original) => {
  const real = await original<typeof import('../../src/network/compile')>();
  return {
    ...real,
    compile: (...args: Parameters<typeof real.compile>) => {
      made.compiles++;
      made.atCompile?.();
      return real.compile(...args);
    },
  };
});
/** A module whose makers are noted as they are called. */
const heard = vi.hoisted(() => (...names: string[]) => async (original: () => Promise<object>) => {
  const real = (await original()) as Record<string, (...args: unknown[]) => unknown>;
  const noted = names.map((name) => {
    if (typeof real[name] !== 'function') throw new Error(`no ${name}`);
    const note = (...args: unknown[]) => (made.hosted.push(name), real[name]!(...args));
    return [name, note];
  });
  return { ...real, ...(Object.fromEntries(noted) as object) };
});
vi.mock('../../src/render3d/geometry', heard('buildGeometryParts'));
vi.mock('../../src/render3d/heights', heard('cityHeights', 'gradedGround'));
vi.mock('../../src/render3d/rail', heard('buildRail'));
vi.mock('../../src/render3d/catenary', heard('buildCatenary'));
vi.mock('../../src/render3d/tunnels', heard('buildTunnels'));
vi.mock('../../src/render3d/walk', heard('buildWalkParts'));
vi.mock('../../src/render/street', heard('placeStreetParts'));
vi.mock('../../src/render/road-paint', heard('paintedCity'));
vi.mock('../../dev/globe/near-live', heard('summaryOf'));
vi.mock('../../dev/globe/cancel', async (original) => {
  const real = await original<typeof import('../../dev/globe/cancel')>();
  return {
    ...real,
    checkpoint: (id: number) =>
      made.cancelled ? Promise.reject(new real.JobCancelled(id)) : Promise.resolve(),
  };
});
vi.mock('../../dev/globe/stored', async (original) => {
  const real = await original<typeof import('../../dev/globe/stored')>();
  const stats = { ok: true, errors: [], uses: {}, lanes: [] };
  return {
    ...real,
    storedTile: (key: string, open: (stored: object) => unknown) =>
      Promise.resolve(made.stored && key ? open({ parts: [], stats }) : undefined),
    used: () => Promise.resolve(),
  };
});
vi.mock('../../dev/globe/worker-data', async (original) => {
  const { town } = await import('./globe-town');
  const { EXTENT } = await import('../../dev/globe/overture');
  const homes = [
    { x: 8549, y: 5695 },
    { x: 8203, y: 5450 },
  ];
  const isHome = ({ x, y }: TileId) => homes.some((home) => home.x === x && home.y === y);
  /** The town with what is drawn by its buildings: a mast on a roof, a covered footbridge through one, two
   * garages side by side, a house of which the floors alone are known, two streets with a sign at their entry,
   * and an airport's terminal whose stand has a jet bridge if it is 8 m high. Its flats say nothing of their
   * height. */
  const place = (tile: TileId) => {
    const { own, facts, heightAt } = town(tile);
    const at = (x: number, y: number): Unit => [tile.x * EXTENT + x, tile.y * EXTENT + y];
    const osm = (record: string) =>
      JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]);
    const feature = (record: string, geometry: Unit[], props: object, type = 0) => ({
      ...{ id: `gers-${record}`, crosses: false, geometry: [geometry] },
      type: type || (geometry.length > 2 ? 3 : geometry.length),
      props: { sources: osm(record), ...props },
    });
    const box = (x: number, y: number, w: number, h: number) => [
      at(x, y),
      at(x + w, y),
      at(x + w, y + h),
      at(x, y + h),
    ];
    for (const { id, props } of own.buildings)
      if (/^gers-w2/.test(id)) {
        delete props.height;
        delete props.num_floors;
      }
    if (made.moved) own.buildings[0]!.geometry = [box(300, 1650, 32, 24)];
    const terminal = box(2600, 2600, 300, 100);
    own.buildings.push(
      feature('w950', box(2300, 2010, 16, 37), { height: 3, roof_shape: 'flat' }),
      feature('w951', box(2300, 2047, 16, 52), { height: 3, roof_shape: 'flat' }),
      feature('w952', box(1500, 2100, 60, 40), { num_floors: 3 }),
      feature('w970', terminal, { height: 9 }),
    );
    const tagged = (record: string, geometry: Unit[], tags: object) =>
      feature(record, geometry, { source_tags: JSON.stringify(tags) });
    facts.infrastructure.push(
      tagged('n900', [at(2250, 1716)], { man_made: 'mast', height: '6' }),
      tagged('w971', [at(200, 3600), at(3900, 3600)], { aeroway: 'runway', ref: '09/27' }),
      tagged('w972', [at(200, 3300), at(3900, 3300)], { aeroway: 'taxiway', ref: 'A' }),
      tagged('w973', box(2500, 2750, 600, 450), { aeroway: 'apron' }),
      tagged('w974', terminal, { aeroway: 'terminal' }),
      tagged('n976', [at(2750, 2700)], { aeroway: 'gate', ref: '1' }),
      tagged('w975', [at(2750, 3300), at(2750, 2730)], { aeroway: 'parking_position', ref: '1' }),
    );
    for (let i = 0; i < made.aprons; i++)
      facts.infrastructure.push(
        tagged(`w98${i}`, box(100 + i, 2750, 3900, 1300), { aeroway: 'apron' }),
      );
    const ends = [at(2100, 1716), at(2340, 1716)];
    facts.segments.push(
      feature('w910', ends, {
        ...{ subtype: 'road', class: 'footway' },
        road_flags: JSON.stringify([{ values: ['is_bridge', 'is_covered'] }]),
        level_rules: JSON.stringify([{ value: 1 }]),
        connectors: JSON.stringify(ends.map((_, i) => ({ connector_id: `gers-n91${i}`, at: i }))),
      }),
    );
    facts.connectors.push(...ends.map((end, i) => feature(`n91${i}`, [end], {})));
    const signed = [
      { end: at(1500, 2550), access_type: 'allowed', when: { recognized: ['as_private'] } },
      { end: at(1400, 1750), access_type: 'denied', when: { mode: ['motor_vehicle'] } },
    ];
    for (const [i, { end, ...rule }] of signed.entries()) {
      const nodes = ['gers-n100', `gers-n92${i}`];
      facts.segments.push(
        feature(`w92${i}`, [at(2000, 2000), end], {
          ...{ subtype: 'road', class: 'residential' },
          access_restrictions: JSON.stringify([rule]),
          connectors: JSON.stringify(nodes.map((connector_id, at) => ({ connector_id, at }))),
        }),
      );
      facts.connectors.push(feature(`n92${i}`, [end], {}));
    }
    return { own, facts, heightAt };
  };
  const none = { landCover: [], water: [], land: [], landUse: [], infrastructure: [] };
  return {
    ...(await original<object>()),
    loadBuildings: (_: number, tile: TileId) =>
      Promise.resolve(isHome(tile) ? place(tile).own : { buildings: [], parts: [] }),
    loadBase: (_: number, { x, y }: TileId) => {
      const home = homes.find((home) => home.x >> 1 === x && home.y >> 1 === y);
      return Promise.resolve(home ? place({ z: 14, ...home }).facts : none);
    },
    loadStreets: (_: number, tile: TileId) => {
      made.streets++;
      return Promise.resolve(isHome(tile) ? place(tile).facts : { segments: [], connectors: [] });
    },
    request: () => Promise.resolve(undefined),
    loadHeights: () => Promise.resolve(undefined),
    heightAt: town({ z: 14, ...homes[0]! }).heightAt,
    post: (message: { type: string }, transfer: Transferable[] = []) => {
      if (message.type === 'part') made.atPart?.();
      made.posted.push(
        structuredClone(message, { transfer: transfer.filter((t) => t instanceof ArrayBuffer) }),
      );
    },
  };
});
const { detail } = await import('../../dev/globe/job-detail');
const { KeptCity, kept: held } = await import('../../dev/globe/kept');

const home: TileId = { z: 14, x: 8549, y: 5695 };
const elsewhere: TileId = { z: 14, x: 8203, y: 5450 };
const world: Sheets = { world: worldSheet };
const withRule = <K extends Property>(rule: K, value: Sheet[K]): Sheets => ({
  world: { ...worldSheet, [rule]: value },
});
const at = (x: number, y: number): Unit => [home.x * EXTENT + x, home.y * EXTENT + y];
const patch = (record: number, x: number, y: number, set: PatchValues) => {
  const { lon, lat } = unitToLonLat(...at(x, y));
  const header = { id: 'a', licence: 'CC0-1.0', credit: 'a', source: 'a', date: '2026-12-01' };
  const patches = [{ ref: `osm:way/${record}`, anchor: [lon, lat], set }];
  return { patches: patchSet([readPatchFile(JSON.stringify({ header, patches }))]).round(home) };
};
/** A region over the whole tile. */
const region = (sheet: Partial<Sheet>): Sheets => {
  const [from, to] = [unitToLonLat(...at(-300, -300)), unitToLonLat(...at(4400, 4400))];
  const polygon: [number, number][] = [
    [from.lon, from.lat],
    [to.lon, from.lat],
    [to.lon, to.lat],
    [from.lon, to.lat],
  ];
  return { ...world, region: { name: 'r', polygon, sheet } };
};

/** The pictures that the last jobs drew, each as what was drawn. */
const pictures: { picture: string }[] = [];
let next = 0;
const jobOf = (more: Partial<DetailJob> = {}): DetailJob => ({
  ...{ type: 'detail', id: ++next, tile: home, sheets: world, release: 'test', useCache: false },
  layers: [
    ...['streets', 'ground', 'buildings', 'water', 'trees'],
    ...['bridges', 'rail', 'greenery', 'airport', 'decor'],
  ] as DetailJob['layers'],
  ...{ cells: 80, landCover: false, crowns: 'kit', keepsCity: true },
  ...more,
});
/** Does a job: what it draws by layer and block, as text, and what it took. */
async function run(more: Partial<DetailJob> = {}) {
  Object.assign(made, { imports: 0, compiles: 0, streets: 0, posted: [], hosted: [] });
  await detail(jobOf(more));
  const drawn = new Map<string, string>();
  for (const message of made.posted) {
    if (message.type !== 'part') continue;
    const { layer, name, block, rest, place, density } = message as PartMessage;
    const buffers = layer.buffers.map((buffer) => Buffer.from(buffer).toString('base64'));
    const bytes = JSON.stringify([
      { ...layer, buffers },
      ...[place, density && { ...density, data: Buffer.from(density.data).toString('base64') }],
    ]);
    drawn.set(`${name} ${block}${rest ? ' rest' : ''}`, bytes);
  }
  const { stats } = made.posted.at(-1) as unknown as DetailMessage;
  const { imports, streets } = made;
  for (const message of made.posted)
    if (message.type === 'part')
      for (const { kind, bitmap, width } of (message as PartMessage).layer.textures)
        if (kind === 'bitmap') pictures.push(bitmap as unknown as { picture: string });
        else expect(width).toBeGreaterThan(0);
  const { counts, osm, lanes, errors, lasting, ok, uses, stages } = stats;
  return {
    drawn,
    imports,
    streets,
    stages,
    said: { counts, osm, lanes, errors, lasting, ok, uses },
  };
}
/** As a worker does it that keeps nothing. */
async function afresh(more: Partial<DetailJob> = {}) {
  held.letGo();
  const run_ = await run(more);
  held.letGo();
  expect(run_.imports).toBeGreaterThan(0);
  return run_;
}
type Done = Awaited<ReturnType<typeof run>>;
const changed = (a: Done, b: Done) =>
  [...b.drawn].flatMap(([name, bytes]) => (a.drawn.get(name) === bytes ? [] : [name]));
function expectSame(a: Done, b: Done) {
  expect([...a.drawn.keys()]).toEqual([...b.drawn.keys()]);
  expect(changed(a, b)).toEqual([]);
  expect(a.said).toEqual(b.said);
}

beforeEach(() => {
  held.letGo();
  Object.assign(made, { full: false, moved: false, cancelled: false, stored: false, aprons: 0 });
  Object.assign(made, { atCompile: undefined, atPart: undefined });
});

const usesIt: [string, Partial<DetailJob>, string[]][] = [
  ['a roof shape', { sheets: withRule('roof.shape', { hipped: 1 }) }, ['buildings 0']],
  ['a wall colour', { sheets: withRule('wall.colour', { '#2255cc': 1 }) }, ['buildings 0']],
  ['a roof colour', { sheets: withRule('roof.colour', { '#2255cc': 1 }) }, ['buildings 0']],
  [
    'a default height',
    { sheets: withRule('height.default', 2) },
    ['buildings 0', 'bridges 0 rest', 'decor 0 rest'],
  ],
  [
    'the height of a terminal, by a patch',
    patch(970, 2750, 2650, { height: 5 }),
    ['buildings 0', 'airport 0'],
  ],
  ['floors, by a patch', patch(200, 2250, 1716, { levels: 9 }), ['buildings 0']],
  [
    'a roof height, by a patch',
    patch(100, 316, 1712, { roofShape: 'gabled', roofHeight: 4 }),
    ['buildings 0'],
  ],
  [
    'a wall material, by a patch',
    patch(200, 2250, 1716, { wallMaterial: 'brick' }),
    ['buildings 0'],
  ],
  ['the height of a storey', { sheets: withRule('storey.height', 4) }, ['buildings 0']],
  ['a wall material', { sheets: withRule('wall.material', { brick: 1 }) }, ['buildings 0']],
  ['a roof, by a patch', patch(100, 316, 1712, { roofShape: 'pyramidal' }), ['buildings 0']],
  ['a garage that is none any more', patch(951, 2308, 2073, { height: 9 }), ['buildings 0']],
  ['a colour, by a patch', patch(200, 2250, 1716, { wallColour: '#2255cc' }), ['buildings 0']],
  ['a region of its own heights', { sheets: region({ 'height.default': 22 }) }, ['buildings 0']],
  ['lanes that no street here asks', { sheets: withRule('lanes.primary.one-way', 3) }, []],
];

describe('an edit of a tile whose city is kept', () => {
  it.each(usesIt)('uses it, and is the same to the byte: %s', async (_, edit, parts) => {
    const before = await run();
    expect(before.imports).toBe(1);
    expect(before.said).toMatchObject({ ok: true, errors: [] });
    const kept = await run(edit);
    expect([kept.imports, made.compiles, kept.streets]).toEqual([0, 0, 0]);
    expect(changed(before, kept)).toEqual(expect.arrayContaining(parts));
    if (!parts.length) expect(changed(before, kept)).toEqual([]);
    // Nor is it another one after the edit: the first rules give the first build.
    const back = await run();
    expect(back.imports).toBe(0);
    expectSame(back, before);
    expectSame(kept, await afresh(edit));
  });

  it('is compared by its pictures too', async () => {
    pictures.length = 0;
    await run();
    expect(pictures.every(({ picture }) => picture.length > 100)).toBe(true);
    expect(new Set(pictures.map(({ picture }) => picture)).size).toBe(2);
  });

  it('is the same where it asks for some layers and quarters', async () => {
    const quarters = [2, 0, 1, 3];
    const first = await run({ quarters });
    expect(first.imports).toBe(4);
    const edit = {
      ...patch(200, 2250, 1716, { height: 30 }),
      only: { layers: ['buildings', 'bridges', 'decor'], blocks: [1] },
      quarters: [1, 0, 2, 3],
    } satisfies Partial<DetailJob>;
    const kept = await run(edit);
    expect(kept.imports).toBe(0);
    expect([...kept.drawn.keys()]).toEqual(['buildings 1', 'decor 1 rest', 'bridges 1 rest']);
    expectSame(kept, await afresh(edit));
  });

  it('takes other cells, crowns and layers too, which the city knows nothing of', async () => {
    await run({ layers: ['streets'] });
    const other = { cells: 60, crowns: 'model' } as const;
    const kept = await run(other);
    expect(kept.imports).toBe(0);
    expectSame(kept, await afresh(other));
  });

  it.each<[string, () => Partial<DetailJob>]>([
    ['the lanes of a street', () => ({ sheets: withRule('lanes.minor.two-way', 2) })],
    ['the lanes of a region', () => ({ sheets: region({ 'lanes.minor.two-way': 2 }) })],
    ['the land cover', () => ({ landCover: true })],
    ['the release', () => ({ release: 'later' })],
    ['quarters', () => ({ quarters: [0, 1, 2, 3] })],
  ])('imports again: %s', async (_, edit) => {
    await run();
    const more = edit();
    const now = await run(more);
    expect(now.imports).toBe(more.quarters ? 4 : 1);
    // What it made is what is kept now.
    expect((await run(more)).imports).toBe(0);
    expectSame(now, await afresh(more));
  });
});

/** The kerbs, lamps and signs are placed in one stage: with the streets it has the kerbs' name, without this. */
const placement = 'decor: lamps and signs, placement';
/** The stages that are to be hosted later (detail.ts): no edit of a building may run one. */
const hosted = [
  ...['core: facts with a margin', 'core: facts as OSM data', 'core: import'],
  ...['core: network compile', 'core: water round the block', 'core: terrain grid'],
  ...['core: heights and graded ground', 'rail: tracks and structures', 'rail: overhead wires'],
  ...['streets: road and junction surfaces', 'streets: places and signals', 'streets: markings'],
  ...['streets: surfaces draped on terrain', 'streets: footpaths', 'streets: parking'],
  ...['streets: kerbs', 'ground: mesh, cut to the tile', 'ground: land cover cut into the mesh'],
  ...['bridges: tunnels', placement, 'core: what the local half needs'],
];

describe('what is to be hosted', () => {
  it('knows no building: the city is as good for one that stands elsewhere', async () => {
    const before = await run();
    made.moved = true;
    const now = await run();
    expect(now.imports).toBe(0);
    expect(changed(before, now)).toContain('buildings 0');
    for (const name of ['streets 0', 'streets 0 rest', 'ground 0', 'rail 0', 'bridges 0'])
      expect(changed(before, now)).not.toContain(name);
    expectSame(now, await afresh());
  });

  it('places the lamps in a stage of its own, and which give way is another', async () => {
    const { stages } = await run({ layers: ['decor'] });
    expect(hosted).not.toContain('decor: lamps, given way');
    expect(Object.keys(stages)).toEqual(
      expect.arrayContaining([placement, 'decor: lamps, given way']),
    );
  });

  const edits: [string, Partial<DetailJob>, DetailJob['layers']][] = [
    ['a colour', patch(200, 2250, 1716, { wallColour: '#2255cc' }), ['buildings']],
    ['a roof', patch(100, 316, 1712, { roofShape: 'pyramidal' }), ['buildings']],
    [
      'a height',
      { sheets: withRule('height.default', 2) },
      ['buildings', 'bridges', 'decor', 'airport'],
    ],
    ['the height of a terminal', patch(970, 2750, 2650, { height: 5 }), ['airport']],
  ];
  it.each(edits)('is not made again by an edit of %s', async (_, edit, layers) => {
    const whole = await run();
    // They are the names of the stages that a whole build has.
    const inWhole = hosted.filter((stage) => stage !== placement);
    expect(Object.keys(whole.stages)).toEqual(expect.arrayContaining(inWhole));
    expect([...new Set(made.hosted)].sort()).toEqual(
      [
        ...['buildCatenary', 'buildGeometryParts', 'buildRail', 'buildTunnels', 'buildWalkParts'],
        ...['cityHeights', 'gradedGround', 'paintedCity', 'placeStreetParts', 'summaryOf'],
      ].sort(),
    );
    const only = { ...edit, only: { layers, blocks: [0] } };
    const kept = await run(only);
    expect(hosted.filter((stage) => stage in kept.stages)).toEqual([]);
    expect([kept.imports, made.compiles, made.hosted]).toEqual([0, 0, []]);
    // It is what a build makes that has nothing, and so again from what the edit leaves.
    const again = await run(only);
    expect(hosted.filter((stage) => stage in again.stages)).toEqual([]);
    expect(made.hosted).toEqual([]);
    expectSame(again, kept);
    expectSame(kept, await afresh(only));
  });

  it('stays whole after an edit whose buffers go to the page as they are', async () => {
    made.aprons = 6;
    const cells = 160;
    await run({ cells });
    const airport = made.posted.find(
      (m) => m.type === 'part' && (m as PartMessage).name === 'airport',
    );
    const sizes = (airport as PartMessage).layer.buffers.map(({ byteLength }) => byteLength);
    // Smaller ones are copied (pack.ts `KEEP_BELOW`).
    expect(Math.max(...sizes)).toBeGreaterThan(512 * 1024);
    const done: [Partial<DetailJob>, Done][] = [];
    for (const height of [5, 6, 5]) {
      const edit = {
        ...patch(970, 2750, 2650, { height }),
        ...{ cells, only: { layers: ['buildings', 'airport'], blocks: [0] } },
      } satisfies Partial<DetailJob>;
      const now = await run(edit);
      expect(now.said).toMatchObject({ ok: true, errors: [] });
      expect(hosted.filter((stage) => stage in now.stages)).toEqual([]);
      done.push([edit, now]);
    }
    for (const [edit, now] of done) expectSame(now, await afresh(edit));
  });

  it('is made again for another grid of the ground', async () => {
    await run({ cells: 60 });
    const only = { layers: ['buildings', 'bridges'], blocks: [0] } satisfies DetailJob['only'];
    const now = await run({ only });
    expect(now.imports).toBe(0);
    expectSame(now, await afresh({ only }));
  });

  it('is made once by an edit that finds none of it, as after a visit from the store', async () => {
    const edit = {
      ...patch(200, 2250, 1716, { height: 30 }),
      only: { layers: ['buildings', 'bridges', 'decor'], blocks: [0] },
    } satisfies Partial<DetailJob>;
    const first = await run(edit);
    expect(first.imports).toBe(1);
    expect('core: heights and graded ground' in first.stages).toBe(true);
    const second = await run(edit);
    expect(hosted.filter((stage) => stage in second.stages)).toEqual([]);
    expectSame(second, first);
  });
});

describe('what is kept', () => {
  it('is there for an edit that comes while the first build still runs', async () => {
    // The first job stops at its next look after the compile.
    made.atCompile = () => (made.cancelled = true);
    await expect(run()).rejects.toThrow('cancelled');
    Object.assign(made, { cancelled: false, atCompile: undefined });
    const edit = { sheets: withRule('height.default', 22) };
    const kept = await run(edit);
    expect(kept.imports).toBe(0);
    expectSame(kept, await afresh(edit));
  });

  it('in quarters, of which not all were made, is what one build of them makes', async () => {
    const quarters = [0, 1, 2, 3];
    await run({ quarters });
    const { bytes } = held;
    expect(bytes).toBeGreaterThan(0);
    held.letGo();
    // Stopped after the second quarter's compile.
    let compiles = 0;
    made.atCompile = () => (made.cancelled = ++compiles === 2);
    await expect(run({ quarters })).rejects.toThrow('cancelled');
    Object.assign(made, { cancelled: false, atCompile: undefined });
    expect(held.bytes).toBeGreaterThan(0);
    // None of it lies beside what is imported in its place.
    let beside = Infinity;
    made.atCompile = () => (beside = Math.min(beside, held.bytes));
    const again = await run({ quarters });
    made.atCompile = undefined;
    expect(again.imports).toBe(4);
    expect(beside).toBe(0);
    expect(held.bytes).toBe(bytes);
  });

  it('of a quarter stays while another one is made, and is used if it still fits', async () => {
    const quarters = [0, 1, 2, 3];
    const of = (block: number, more: Partial<DetailJob> = {}): Partial<DetailJob> => ({
      ...more,
      ...{ quarters, only: { layers: ['streets', 'buildings'], blocks: [block] } },
    });
    const importsOf = async (...jobs: Partial<DetailJob>[]) => {
      const imports: number[] = [];
      for (const job of jobs) imports.push((await run(job)).imports);
      return imports;
    };
    // Nothing is kept, as after a visit that found the near detail in the store.
    expect(await importsOf(of(1))).toEqual([1]);
    const one = held.bytes;
    const taller = { sheets: withRule('height.default', 22) };
    expect(await importsOf(of(2, taller), of(1, taller), of(2))).toEqual([1, 0, 0]);
    const both = held.bytes;
    expect(both).toBeGreaterThan(one);
    // With other lanes neither fits any more: each is made anew when it is asked for, and counted once.
    const lanes = { sheets: withRule('lanes.minor.two-way', 2) };
    expect(await importsOf(of(1, lanes))).toEqual([1]);
    const second = await run(of(2, lanes));
    expect(second.imports).toBe(1);
    expect(await importsOf(of(1, lanes), of(2, lanes))).toEqual([0, 0]);
    const after = held.bytes;
    expectSame(second, await afresh(of(2, lanes)));
    await importsOf(of(1, lanes), of(2, lanes));
    expect(held.bytes).toBe(after);
    // All of them: what is there of some is let go first.
    expect(await importsOf({ quarters })).toEqual([4]);
    const { bytes } = held;
    held.letGo();
    await run({ quarters });
    expect(held.bytes).toBe(bytes);
  });

  it('stays with the job that began with it, though it is let go meanwhile', async () => {
    const quarters = [0, 1, 2, 3];
    await run({ quarters });
    const edit = { quarters, sheets: withRule('height.default', 22) };
    made.atPart = () => held.letGo(home);
    const kept = await run(edit);
    made.atPart = undefined;
    expect(kept.imports).toBe(0);
    expect(held.bytes).toBe(0);
    expectSame(kept, await afresh(edit));
  });

  it('is told of also by a near detail that comes from the store', async () => {
    await run();
    const { bytes } = held;
    made.stored = true;
    const job = jobOf({ useCache: true });
    made.posted = [];
    await detail(job);
    made.stored = false;
    expect(made.posted.at(-1)).toMatchObject({
      ...{ type: 'detail', stats: { cache: 'hit' }, kept: { bytes, used: false } },
    });
  });

  it('is nothing of a job that does not ask for it, as the baker does not (bake.ts)', async () => {
    const alone = { keepsCity: undefined };
    const first = await run(alone);
    expect([held.bytes, made.posted.at(-1)!.type]).toEqual([0, 'detail']);
    expect(made.posted.at(-1)).not.toHaveProperty('kept');
    const again = await run(alone);
    expect([first.imports, again.imports]).toEqual([1, 1]);
    expectSame(first, again);
    // Nor does it take what another job has kept, or make it go.
    await run();
    expect((await run(alone)).imports).toBe(1);
    expect((await run()).imports).toBe(0);
  });

  it('goes with the first job of another tile', async () => {
    await run();
    expect((await run({ tile: elsewhere })).imports).toBe(1);
    expect((await run({ tile: elsewhere })).imports).toBe(0);
    expect((await run()).imports).toBe(1);
  });

  it('goes when the page says so, of its own tile and no other', async () => {
    await run();
    expect(held.letGo(elsewhere)).toBe(false);
    expect((await run()).imports).toBe(0);
    expect(held.letGo(home)).toBe(true);
    expect(held.letGo(home)).toBe(false);
    expect((await run()).imports).toBe(1);
  });

  it('is nothing if the page lets the tile go while it is made', async () => {
    made.atCompile = () => held.letGo(home);
    await run();
    made.atCompile = undefined;
    expect((await run()).imports).toBe(1);
  });

  it('is not what an import made that found no room', async () => {
    made.full = true;
    const { said } = await run({ layers: ['streets'] });
    expect(said.errors[0]).toContain('streets and rails left out');
    expect(said.lasting).toBeUndefined();
    made.full = false;
    expect((await run()).imports).toBe(1);
  });
});

describe('the place where it is kept', () => {
  const core = (corners: number) =>
    ({
      city: {},
      compiled: {
        lanes: [{ polyline: Array.from({ length: corners }, () => ({ x: 0, y: 0 })), normals: [] }],
        ...{ roads: [], movements: [], nodes: [], walk: { links: [] } },
      },
      waters: [],
      streets: [],
    }) as unknown as Core;
  const basis = { tile: home, release: 'test', landCover: false, quartered: true };
  const ground = {} as never;

  it('holds no more than it may, and then nothing of the tile', () => {
    const kept = new KeptCity(10_000);
    kept.claim(basis);
    kept.keep(basis, ground, 0, core(10));
    expect(kept.of(basis, [0])!.cores.size).toBe(1);
    expect(kept.bytes).toBeGreaterThan(0);
    kept.keep(basis, ground, 1, core(10_000));
    expect(kept.of(basis, [0])).toBeUndefined();
    expect(kept.bytes).toBe(0);
    // Nor a small one after it: each edit would import most of the tile again.
    kept.keep(basis, ground, 2, core(10));
    expect(kept.of(basis, [2])).toBeUndefined();
  });

  const left = (bytes: number) => ({ left: { cells: 80, summary: new Uint8Array(bytes) } });

  it('goes without what the streets left, where there is room for the city alone', () => {
    const kept = new KeptCity(20_000);
    kept.claim(basis);
    kept.keep(basis, ground, 0, core(10));
    const { bytes } = kept;
    kept.keep(basis, ground, 0, { ...core(10), ...left(80_000) } as Core);
    expect(kept.of(basis, [0])!.cores.get(0)).toEqual(core(10));
    expect(kept.bytes).toBe(bytes);
    // What fits stays, until the city of another block needs the room.
    kept.keep(basis, ground, 0, { ...core(10), ...left(8000) } as Core);
    expect(kept.of(basis, [0])!.cores.get(0)).toHaveProperty('left');
    kept.keep(basis, ground, 1, core(150));
    const { cores } = kept.of(basis, [0, 1])!;
    expect([cores.get(0), cores.get(1)]).toEqual([core(10), core(150)]);
    expect(kept.bytes).toBeLessThanOrEqual(20_000);
  });

  it('counts the rails, an airport, the car parks and the water round a block too', () => {
    const line = Array.from({ length: 100 }, () => ({ x: 0, y: 0 }));
    const bytesOf = (compiled: object, rest: object = {}) => {
      const kept = new KeptCity(1e9),
        plain = core(1);
      kept.claim(basis);
      const all = { ...plain, compiled: { ...plain.compiled, ...compiled }, ...rest };
      kept.keep(basis, ground, 0, all as Core);
      return kept.bytes;
    };
    const none = bytesOf({});
    for (const more of [
      bytesOf({ rail: { nodes: [], tracks: [{ line }] } }),
      bytesOf({ airside: { nodes: [], edges: [{ line }] } }),
      bytesOf({ walk: { links: [], nodes: line } }),
      bytesOf({ parking: line }),
      bytesOf({}, { waters: [{ kind: 'area', rings: [line] }] }),
      bytesOf({}, left(8000)),
    ])
      expect(more).toBeGreaterThan(none + 1500);
  });

  it('counts a block once, whose streets leave something after its city was kept', () => {
    const kept = new KeptCity(1e9);
    kept.claim(basis);
    kept.keep(basis, ground, 0, core(10));
    const { bytes } = kept;
    kept.keep(basis, ground, 0, core(10));
    expect(kept.bytes).toBe(bytes);
    kept.drop([0]);
    expect(kept.bytes).toBe(0);
  });

  it('gives all the blocks that are asked, or none', () => {
    const kept = new KeptCity(1e9);
    kept.claim(basis);
    kept.keep(basis, ground, 0, core(1));
    expect(kept.of(basis, [0, 1])).toBeUndefined();
    kept.keep(basis, ground, 1, core(1));
    expect(kept.of(basis, [0, 1])).toBeDefined();
    expect(kept.of({ ...basis, landCover: true }, [0, 1])).toBeUndefined();
  });
});
