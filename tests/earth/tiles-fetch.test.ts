import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameOf, ownerOf, type TileFeatures } from '../../src/earth/contract';
import { createTiles, OVERTURE_RELEASE, type TilesOptions } from '../../src/earth/tiles';
import { Host } from '../../src/earth/tiles/net';
import {
  archiveUrl,
  COPIED_THEMES,
  hostOf,
  OVERTURE_HOST,
  OVERTURE_OWN_HOST,
  overtureHost,
} from '../../src/earth/tiles/overture';
import type { StreetedTile } from '../../src/earth/tiles/openfreemap';
import type { Unit } from '../../src/earth/tiles/shapes';
import type { TypedBuilding } from '../../src/earth/types';
import type { ContextAreaFeature } from '../../src/schema/city';
import { box, HOME, hole, osm, serve, type Made, type Trouble, type World } from './tiles-served';

afterEach(() => vi.unstubAllGlobals());

const quick: TilesOptions = { pausesMs: [1, 1, 1], answerMs: 200, woods: false };
function open(world: World, trouble?: Trouble, options: TilesOptions = {}) {
  const { fetch, seen } = serve(world, trouble);
  vi.stubGlobal('fetch', fetch);
  return { ...createTiles({ ...quick, ...options }), seen };
}
type Opened = ReturnType<typeof open>;
const at = ({ fetchTile }: Opened, dx = 0, dy = 0, signal?: AbortSignal) =>
  fetchTile(14, HOME.x + dx, HOME.y + dy, signal);
const buildingsOf = ({ features }: TileFeatures) =>
  features.filter(
    (feature): feature is ContextAreaFeature =>
      feature.kind === 'area' && feature.class === 'building',
  );

/** A tile's rings back in units from home's corner, each from its least point on. */
function unitsOf({ rings }: Pick<ContextAreaFeature, 'rings'>, { tile, frame }: TileFeatures) {
  const m = frame.sideM / 4096;
  return rings.map((ring) => {
    expect(ring.at(-1)).toEqual(ring[0]);
    return fromLeast(
      ring
        .slice(0, -1)
        .map(({ x, y }): Unit => [
          Math.round(x / m + 2048) + (tile.x - HOME.x) * 4096,
          Math.round(y / m + 2048) + (tile.y - HOME.y) * 4096,
        ]),
    );
  });
}
function fromLeast(ring: Unit[]) {
  let sum = 0;
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length]!;
    sum += x * ny - nx * y;
  });
  const turned = sum < 0 ? [...ring].reverse() : ring;
  let least = 0;
  turned.forEach(([x, y], i) => {
    const [lx, ly] = turned[least]!;
    if (y < ly || (y === ly && x < lx)) least = i;
  });
  return [...turned.slice(least), ...turned.slice(0, least)];
}

/** The buildings of the 3 by 3 tiles round home, by ref, each with the tile that gave it. */
async function block(tiles: Opened) {
  const found = new Map<string, { tile: TileFeatures; feature: ContextAreaFeature }>();
  for (const dy of [-1, 0, 1])
    for (const dx of [-1, 0, 1]) {
      const tile = await at(tiles, dx, dy);
      for (const feature of buildingsOf(tile)) {
        expect(found.has(feature.ref!), `${feature.ref} twice`).toBe(false);
        found.set(feature.ref!, { tile, feature });
      }
    }
  return found;
}

describe('what a building says', () => {
  it('has every mapped field, and where it came from', async () => {
    const tiles = open({
      building: [
        {
          id: 'full',
          rings: [box(1000, 1000, 60, 40)],
          props: {
            class: 'apartments',
            subtype: 'residential',
            height: 14.5,
            num_floors: 4,
            min_height: 2,
            facade_color: '#AABBCC',
            facade_material: 'brick',
            roof_shape: 'half_hipped',
            roof_height: 3,
            roof_color: '#112233',
            roof_material: 'slate',
            roof_direction: 90,
            roof_orientation: 'across',
            is_underground: false,
            sources: JSON.stringify([
              { property: '', dataset: 'OpenStreetMap', provider: 'osm', record_id: 'w12@5' },
              { property: '/properties/height', dataset: 'Some Lidar', confidence: 0.9 },
            ]),
          },
        },
      ],
    });
    const tile = await at(tiles);
    const m = frameOf(HOME).sideM / 4096;
    expect(tile.frame).toEqual(frameOf(HOME));
    expect([tile.source, tile.release]).toEqual(['overture', OVERTURE_RELEASE]);
    const [feature] = buildingsOf(tile);
    // What is measured of it is not mapped (types-reader.test.ts).
    const { rings, facts, ...mapped } = feature as TypedBuilding;
    expect(facts).toBeDefined();
    expect(mapped).toEqual({
      kind: 'area',
      class: 'building',
      ref: 'overture:building/full',
      sub: 'apartments',
      heightM: 14.5,
      levels: 4,
      minHeightM: 2,
      colour: '#aabbcc',
      material: 'brick',
      roof: {
        shape: 'half-hipped',
        heightM: 3,
        colour: '#112233',
        material: 'slate',
        directionDeg: 90,
        orientation: 'across',
      },
      sources: {
        rings: { source: 'osm:way/12' },
        heightM: { source: 'Some Lidar', confidence: 0.9 },
      },
    });
    // Metres, x east and y south from the tile's centre.
    expect(rings[0]![0]!.x).toBeCloseTo((1000 - 2048) * m, 6);
    expect(rings[0]![2]!.y).toBeCloseTo((1040 - 2048) * m, 6);
  });

  it('sets nothing that is not mapped', async () => {
    const tiles = open({
      building: [
        { id: 'bare', rings: [box(1000, 1000, 60, 40)] },
        {
          id: 'odd',
          rings: [box(2000, 1000, 60, 40)],
          props: { height: 0, num_floors: 0, roof_shape: 'unheard_of', sources: 'not json' },
        },
        { id: 'kind', rings: [box(2000, 2000, 60, 40)], props: { subtype: 'civic', min_floor: 2 } },
      ],
    });
    const [bare, odd, kind] = buildingsOf(await at(tiles));
    const keys = ['kind', 'class', 'rings', 'ref', 'facts'];
    expect(Object.keys(bare!).sort()).toEqual([...keys].sort());
    expect(Object.keys(odd!).sort()).toEqual([...keys].sort());
    expect(kind).toMatchObject({ sub: 'civic', minHeightM: 6 });
  });

  it('takes a height or a number of floors that no building has for not mapped, and does not cap it', async () => {
    const from = (property: string) =>
      JSON.stringify([
        { property: '', dataset: 'OpenStreetMap', provider: 'osm', record_id: 'w1@1' },
        { property: `/properties/${property}`, dataset: 'Some Lidar' },
      ]);
    const house = (id: string, x: number, props: Made['props']): Made => ({
      id,
      rings: [box(x, 1000, 60, 40)],
      props,
    });
    const odd: Record<string, Made['props']> = {
      high: { height: 10_000_000, sources: from('height') },
      over: { height: 1000.5 },
      below: { height: -4, num_floors: -2, min_height: -1, roof_height: -3 },
      zero: { height: 0, num_floors: 0 },
      floors: { num_floors: 251, sources: from('num_floors') },
      lifted: { min_height: 2000, min_floor: 400 },
      spire: { roof_shape: 'pyramidal', roof_height: 5000 },
    };
    const tiles = open({
      building: [
        ...Object.entries(odd).map(([id, props], i) => house(id, 200 + i * 100, props)),
        house('most', 2000, { height: 1000, num_floors: 250 }),
      ],
      building_part: [
        { ...house('part', 2000, { building_id: 'most', height: 1e7, num_floors: 1e4 }) },
      ],
    });
    const found = new Map(buildingsOf(await at(tiles)).map((one) => [one.ref!.split('/')[1], one]));
    for (const id of Object.keys(odd)) {
      const one = found.get(id)!;
      expect(one, id).not.toHaveProperty('heightM');
      expect(one, id).not.toHaveProperty('levels');
      expect(one, id).not.toHaveProperty('minHeightM');
      // Nor does it say where a value came from that it does not have.
      expect(Object.keys(one.sources ?? {}), id).toEqual(one.sources ? ['rings'] : []);
    }
    expect(found.get('below')).not.toHaveProperty('roof');
    expect(found.get('spire')!.roof).toEqual({ shape: 'pyramidal' });
    expect(found.get('most')).toMatchObject({ heightM: 1000, levels: 250 });
    expect(found.get('most')!.parts![0]).not.toHaveProperty('heightM');
    expect(found.get('most')!.parts![0]).not.toHaveProperty('levels');
  });

  it('keeps holes, and each of several outlines', async () => {
    const court = [box(1000, 1000, 100, 100), hole(1030, 1030, 40, 40)];
    const tiles = open({
      building: [
        { id: 'court', rings: court },
        { id: 'two', rings: [box(2000, 1000, 50, 50), box(2100, 1000, 40, 40)] },
      ],
    });
    const tile = await at(tiles);
    const found = new Map(buildingsOf(tile).map((feature) => [feature.ref, feature]));
    expect([...found.keys()].sort()).toEqual([
      'overture:building/court',
      'overture:building/two#0',
      'overture:building/two#1',
    ]);
    expect(unitsOf(found.get('overture:building/court')!, tile)).toEqual(court.map(fromLeast));
  });

  it('gives a building its parts, and leaves out what is under the ground or no size', async () => {
    const part = (id: string, building_id: string, ring: Unit[], props = {}): Made => ({
      id,
      rings: [ring],
      props: { building_id, ...props },
    });
    const tiles = open({
      building: [
        { id: 'tower', rings: [box(1000, 1000, 100, 100)], props: { has_parts: true } },
        { id: 'cellar', rings: [box(1500, 1000, 100, 100)], props: { is_underground: true } },
        { id: 'speck', rings: [box(1700, 1000, 1, 1)] },
      ],
      building_part: [
        part('p1', 'tower', box(1000, 1000, 50, 100), { height: 30, sources: osm('w7@1') }),
        part('p2', 'tower', box(1050, 1000, 50, 100), { num_floors: 3, roof_shape: 'dome' }),
        part('p3', 'tower', box(1050, 1000, 50, 50), { is_underground: true }),
      ],
    });
    const found = buildingsOf(await at(tiles));
    expect(found.map(({ ref }) => ref)).toEqual(['overture:building/tower']);
    expect(found[0]!.parts).toMatchObject([
      {
        ref: 'overture:building_part/p1',
        heightM: 30,
        sources: { rings: { source: 'osm:way/7' } },
      },
      { ref: 'overture:building_part/p2', levels: 3, roof: { shape: 'dome' } },
    ]);
    expect(tiles.stats().leftOut).toEqual({ underground: 1, tooSmall: 1 });
  });
});

describe('buildings at the edges of tiles', () => {
  // Slanted, so that the cut ends are rounded.
  const cut: Record<string, Unit[]> = {
    east: [
      [3900, 1000],
      [4507, 1033],
      [4500, 1100],
      [3893, 1067],
    ],
    south: [
      [1000, 3500],
      [1070, 3507],
      [1033, 4801],
      [963, 4793],
    ],
    corner: [
      [3800, 3700],
      [4600, 3803],
      [4500, 4603],
      [3700, 4500],
    ],
    // Two wings round the corner of home that leave home itself free, whose tile owns it.
    wings: [
      [4400, -900],
      [4500, -900],
      [4500, 4500],
      [-900, 4500],
      [-900, 4400],
      [4400, 4400],
    ],
    // Whole in both tiles that hold it.
    small: [
      [4080, 2000],
      [4120, 2000],
      [4120, 2030],
      [4080, 2030],
    ],
    // Wider than a tile.
    long: [
      [-3000, 2500],
      [6000, 2507],
      [6000, 2540],
      [-3000, 2533],
    ],
  };
  const world: World = {
    building: Object.entries(cut).map(([id, ring]) => ({
      id,
      rings: [ring],
      props: { height: 9 },
    })),
  };

  it('gives each once, whole, from the tile that owns it', async () => {
    const found = await block(open(world));
    expect(found.size).toBe(Object.keys(cut).length);
    for (const [id, ring] of Object.entries(cut)) {
      const { feature, tile } = found.get(`overture:building/${id}`)!;
      expect(unitsOf(feature, tile), id).toEqual([fromLeast(ring)]);
      const xs = feature.rings[0]!.map(({ x }) => x),
        ys = feature.rings[0]!.map(({ y }) => y);
      const [minX, maxX] = [Math.min(...xs), Math.max(...xs)],
        [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
      expect(ownerOf(tile.tile, { minX, minY, maxX, maxY }), id).toEqual(tile.tile);
    }
    expect(found.get('overture:building/wings')!.tile.tile).toEqual(HOME);
  });

  it('gives the same whichever tile is asked for first', async () => {
    const forward = await at(open(world));
    const after = open(world);
    await at(after, 1, 1);
    await at(after, 1, 0);
    expect(await at(after)).toEqual(forward);
  });

  it('joins a courtyard and the parts that are cut', async () => {
    const outer = box(3900, 1000, 500, 300),
      court = hole(4000, 1100, 300, 100);
    const found = await block(
      open({
        building: [{ id: 'court', rings: [outer, court] }],
        building_part: [
          { id: 'wing', rings: [box(3900, 1000, 500, 100)], props: { building_id: 'court' } },
          { id: 'end', rings: [box(4300, 1100, 100, 200)], props: { building_id: 'court' } },
        ],
      }),
    );
    const { feature, tile } = found.get('overture:building/court')!;
    expect(unitsOf(feature, tile)).toEqual([outer, court].map(fromLeast));
    expect(feature.parts!.map((part) => unitsOf(part, tile))).toEqual([
      [fromLeast(box(3900, 1000, 500, 100))],
      [fromLeast(box(4300, 1100, 100, 200))],
    ]);
  });

  it('names one owner for a building whose centre lies on the edge', async () => {
    const found = await block(
      open({
        building: [
          { id: 'edge', rings: [box(4076, 1000, 40, 40)] },
          { id: 'point', rings: [box(3896, 3896, 400, 400)] },
        ],
      }),
    );
    expect(found.get('overture:building/edge')!.tile.tile.x).toBe(HOME.x + 1);
    expect(found.get('overture:building/point')!.tile.tile).toMatchObject({
      x: HOME.x + 1,
      y: HOME.y + 1,
    });
  });

  it('gives many buildings of all sizes once each', async () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const building = Array.from({ length: 300 }, (_, i): Made => {
      const [w, h] = [20 + random(600), 20 + random(600)];
      const [x, y] = [random(12000) - 4000, random(12000) - 4000];
      return {
        id: `b${i}`,
        rings: [
          [
            [x, y],
            [x + w, y + 9],
            [x + w - 9, y + h],
            [x + 7, y + h - 5],
          ],
        ],
      };
    });
    const found = await block(open({ building }));
    const owned = building.filter(({ rings }) => {
      const xs = rings[0]!.map(([x]) => x),
        ys = rings[0]!.map(([, y]) => y);
      const tileOf = (of: number[]) => Math.floor((Math.min(...of) + Math.max(...of)) / 2 / 4096);
      return Math.abs(tileOf(xs)) <= 1 && Math.abs(tileOf(ys)) <= 1;
    });
    expect([...found.keys()].sort()).toEqual(
      owned.map(({ id }) => `overture:building/${id}`).sort(),
    );
    for (const { id, rings } of owned) {
      const { feature, tile } = found.get(`overture:building/${id}`)!;
      expect(unitsOf(feature, tile)).toEqual(rings.map(fromLeast));
    }
  });

  it('goes on past the date line', async () => {
    const home = { x: 0, y: 5695 };
    const tiles = open({ home, building: [{ id: 'line', rings: [box(-300, 1000, 400, 50)] }] });
    expect(buildingsOf(await tiles.fetchTile(14, 0, 5695))).toEqual([]);
    expect(buildingsOf(await tiles.fetchTile(14, 16383, 5695))).toHaveLength(1);
  });
});

describe("the server of Overture's files", () => {
  it('is what a build names, and Overture own where it names none that can be read', () => {
    expect(OVERTURE_OWN_HOST).toBe(
      'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles',
    );
    // No build setting in the tests.
    expect(OVERTURE_HOST).toBe(OVERTURE_OWN_HOST);
    for (const none of [undefined, '', '  ', 'tiles.example.org', 'http://tiles.example.org'])
      expect(overtureHost(none)).toBe(OVERTURE_OWN_HOST);
    for (const bad of ['https://', 'https://x.test/?a=1', 'https://x.test/a b', 'javascript:1'])
      expect(overtureHost(bad)).toBe(OVERTURE_OWN_HOST);
    expect(overtureHost(' https://tiles.example.org/ ')).toBe('https://tiles.example.org');
    expect(overtureHost('https://files.example.org/overture//')).toBe(
      'https://files.example.org/overture',
    );
  });
  it('is in the address of the buildings, which alone are copied', () => {
    expect(archiveUrl('buildings')).toBe(
      `${OVERTURE_OWN_HOST}/${OVERTURE_RELEASE}/buildings.pmtiles`,
    );
    expect(COPIED_THEMES).toEqual(['buildings']);
    const ours = overtureHost('https://tiles.example.org/overture/');
    expect(archiveUrl('buildings', '2027-01-01.0', ours)).toBe(
      'https://tiles.example.org/overture/2027-01-01.0/buildings.pmtiles',
    );
    // The country, the land cover and the streets are not in our copy.
    for (const theme of ['divisions', 'base', 'transportation']) {
      expect(hostOf(theme, ours)).toBe(OVERTURE_OWN_HOST);
      expect(archiveUrl(theme, '2027-01-01.0', ours)).toBe(
        `${OVERTURE_OWN_HOST}/2027-01-01.0/${theme}.pmtiles`,
      );
    }
  });
});

describe('the network', () => {
  const world: World = { building: [{ id: 'one', rings: [box(1000, 1000, 60, 40)] }] };

  it('gives an empty list where nothing is built, also far from any tile', async () => {
    const tiles = open({});
    expect((await at(tiles)).features).toEqual([]);
    expect((await at(tiles, 40, 40)).features).toEqual([]);
  });

  it('fetches a tile once, and few at a time', async () => {
    const tiles = open(world);
    const [a, b] = await Promise.all([at(tiles), at(tiles)]);
    expect(a).toBe(b);
    // The headers and roots of two archives, nine tiles and one of borders.
    expect(tiles.seen.asked).toHaveLength(12);
    await at(tiles);
    expect(tiles.seen.asked).toHaveLength(12);
    await at(tiles, 1);
    expect(tiles.seen.asked).toHaveLength(15);
    expect(tiles.seen.most).toBeLessThanOrEqual(6);
  });

  it('aborts, for the one who asked only', async () => {
    const tiles = open(world, () => undefined);
    const [mine, other] = [new AbortController(), new AbortController()];
    const gone = at(tiles, 0, 0, mine.signal),
      kept = at(tiles, 0, 0, other.signal);
    mine.abort();
    await expect(gone).rejects.toMatchObject({ name: 'AbortError' });
    expect(buildingsOf(await kept)).toHaveLength(1);
    await expect(at(tiles, 0, 0, mine.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('ends the requests nobody waits for, and can be asked again', async () => {
    let hang = false;
    const tiles = open(world, () => (hang ? new Promise<Response>(() => {}) : undefined), {
      answerMs: 60_000,
    });
    await at(tiles, 40, 40);
    hang = true;
    const stop = new AbortController();
    const before = tiles.seen.asked.length;
    const asked = at(tiles, 0, 0, stop.signal);
    await vi.waitFor(() => expect(tiles.seen.asked.length).toBe(before + 6));
    stop.abort();
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(tiles.seen.aborted).toBe(6));
    hang = false;
    expect(buildingsOf(await at(tiles))).toHaveLength(1);
    expect(tiles.buildingSource().source).toBe('overture');
  });

  it('asks again after a failure that passes', async () => {
    const failed = new Set<number>();
    const tiles = open(world, (_, sent) => {
      if (![1, 3, 6].includes(sent)) return undefined;
      failed.add(sent);
      return sent === 3
        ? Promise.reject(new TypeError('no line'))
        : new Response('', { status: 503 });
    });
    expect(buildingsOf(await at(tiles))).toHaveLength(1);
    expect(failed.size).toBe(3);
    expect(tiles.buildingSource()).toEqual({ source: 'overture', release: OVERTURE_RELEASE });
  });

  /** An answer whose body comes in pieces, `everyMs` apart, and stalls after them if it is told to. */
  const inPieces = (pieces: Uint8Array[], everyMs: number, stalls: boolean) =>
    new Response(
      new ReadableStream<Uint8Array>({
        async start(body) {
          for (const piece of pieces) {
            await new Promise((done) => setTimeout(done, everyMs));
            body.enqueue(piece);
          }
          if (!stalls) body.close();
        },
      }),
    );

  it('gives up a body that stalls, and gives its place back', async () => {
    const host = new Host({ pausesMs: [], answerMs: 500, bodyMs: 30, atOnce: 6 });
    let asked = 0;
    vi.stubGlobal('fetch', () =>
      Promise.resolve(++asked > 6 ? new Response('here') : inPieces([new Uint8Array(3)], 0, true)),
    );
    const stalled = Array.from({ length: 6 }, (_, i) => host.read(`https://made.test/${i}`));
    const after = host.read('https://made.test/after');
    for (const one of await Promise.allSettled(stalled))
      expect(one).toMatchObject({ reason: { message: expect.stringContaining('no answer') } });
    expect(new TextDecoder().decode(await after)).toBe('here');
    expect(asked).toBe(7);
  }, 2000);

  it('asks again, past the cache, for a range that ends before all of it is there', async () => {
    const host = new Host({ pausesMs: [0], answerMs: 500, bodyMs: 500, atOnce: 1 });
    const caches: (string | undefined)[] = [];
    vi.stubGlobal('fetch', (_: string, init?: RequestInit) => {
      caches.push(init?.cache);
      return Promise.resolve(
        new Response(new Uint8Array(caches.length > 1 ? 100 : 7), {
          status: 206,
          headers: { 'content-range': 'bytes 50-149/9000' },
        }),
      );
    });
    const got = await host.read('https://made.test/a', undefined, { offset: 50, length: 100 });
    expect(got.byteLength).toBe(100);
    expect(caches).toEqual([undefined, 'no-store']);
  });

  it('waits for a slow body as long as pieces of it come', async () => {
    const host = new Host({ pausesMs: [], answerMs: 500, bodyMs: 150, atOnce: 6 });
    const pieces = [1, 2, 3, 4, 5, 6].map((n) => new Uint8Array([n, n]));
    vi.stubGlobal('fetch', () => Promise.resolve(inPieces(pieces, 50, false)));
    const got = await host.read('https://made.test/slow');
    expect([...new Uint8Array(got)]).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
    expect(host.bytes).toBe(12);
  });

  it('gives the place back at once when a stalled body is given up by who asked', async () => {
    const host = new Host({ pausesMs: [], answerMs: 500, bodyMs: 60_000, atOnce: 1 });
    let asked = 0;
    vi.stubGlobal('fetch', () =>
      Promise.resolve(++asked > 1 ? new Response('here') : inPieces([], 0, true)),
    );
    const stop = new AbortController();
    const stalled = host.read('https://made.test/0', stop.signal),
      after = host.read('https://made.test/1');
    setTimeout(() => stop.abort(), 20);
    await expect(stalled).rejects.toMatchObject({ name: 'AbortError' });
    expect((await after).byteLength).toBe(4);
  }, 2000);

  it('takes only tiles of zoom 14', async () => {
    await expect(open({}).fetchTile(13 as 14, 0, 0)).rejects.toThrow('zoom 14');
  });
});

describe('the quick first answer', () => {
  const roofless = { roof_color: '#112233' };
  const world: World = {
    building: [
      { id: 'inside', rings: [box(1000, 1000, 60, 40)], props: { height: 9, ...roofless } },
      // Over the edge, and whole in the tile's margin.
      { id: 'margin', rings: [box(4060, 2000, 60, 30)] },
      { id: 'cut', rings: [box(3900, 3000, 300, 50)], props: roofless },
      { id: 'cut-part', rings: [box(4000, 500, 150, 50)] },
      { id: 'theirs', rings: [box(4090, 2500, 60, 30)] },
    ],
    building_part: [
      { id: 'p', rings: [box(1000, 1000, 30, 40)], props: { building_id: 'inside', height: 12 } },
      { id: 'q', rings: [box(4100, 500, 61, 50)], props: { building_id: 'cut-part' } },
    ],
    division_area: [{ rings: [box(0, 0, 4096, 4096)], props: { country: 'DE', region: 'DE-BW' } }],
    free: {
      building: [
        { rings: [box(1000, 1000, 60, 40)], props: { render_height: 9, render_min_height: 0 } },
        { rings: [box(4060, 2000, 60, 30)], props: { render_height: 7, render_min_height: 0 } },
        { rings: [box(3900, 3000, 300, 50)], props: { render_height: 8, render_min_height: 0 } },
      ],
      landcover: [{ rings: [box(100, 100, 200, 300)], props: { class: 'wood' } }],
    },
  };
  const first = ({ fetchTileFirst }: Opened, signal?: AbortSignal) =>
    fetchTileFirst(14, HOME.x, HOME.y, signal);
  const refs = (tile: TileFeatures) => buildingsOf(tile).map(({ ref }) => ref);
  const paths = ({ seen }: Opened) => seen.asked.map((url) => url.split('/').at(-1));

  it('holds the whole buildings only, as the full answer has them', async () => {
    const tiles = open(world, undefined, { woods: true });
    const quickly = await first(tiles);
    expect(quickly.partial).toBe(true);
    expect('country' in quickly).toBe(false);
    expect(refs(quickly)).toEqual(['overture:building/inside', 'overture:building/margin']);
    expect(quickly.features).toHaveLength(2);
    expect(quickly.roofShapeUnmapped).toEqual(['overture:building/inside']);

    const full = await at(tiles);
    expect('partial' in full).toBe(false);
    expect(refs(full).sort()).toEqual(
      ['cut', 'cut-part', 'inside', 'margin'].map((id) => `overture:building/${id}`),
    );
    const byRef = new Map(buildingsOf(full).map((feature) => [feature.ref, feature]));
    for (const feature of buildingsOf(quickly)) expect(byRef.get(feature.ref)).toEqual(feature);
    expect([...full.roofShapeUnmapped!].sort()).toEqual([
      'overture:building/cut',
      'overture:building/inside',
    ]);
    // The full answer, once it is here, is the quickest.
    expect(await first(tiles)).toBe(full);
  });

  it('reads the header, then the tile, and the full answer reads neither again', async () => {
    const tiles = open(world);
    await first(tiles);
    expect(paths(tiles)).toEqual(['buildings.pmtiles', 'buildings.pmtiles']);
    await at(tiles);
    // Eight neighbours, and the borders: header and tile.
    expect(tiles.seen.asked).toHaveLength(2 + 8 + 2);
    expect(tiles.seen.twice).toBe(0);
  });

  it('needs one request after a warm start', async () => {
    const tiles = open(world);
    await tiles.warm();
    expect(paths(tiles).sort()).toEqual(['buildings.pmtiles', 'divisions.pmtiles']);
    await tiles.warm();
    await first(tiles);
    expect(tiles.seen.asked).toHaveLength(3);
    await at(tiles);
    expect(tiles.seen.asked).toHaveLength(3 + 8 + 1);
    expect(tiles.seen.twice).toBe(0);
  });

  it('goes before a full answer that is asked for at the same time', async () => {
    const tiles = open(world);
    let sent = 0;
    const quickly = first(tiles).then((tile) => {
      sent = tiles.seen.asked.length;
      return tile;
    });
    const full = at(tiles);
    expect((await quickly).partial).toBe(true);
    // Its own two alone until it was there.
    expect(sent).toBe(2);
    expect(buildingsOf(await full)).toHaveLength(4);
    expect(tiles.seen.twice).toBe(0);
  });

  it('says the country where it is known already', async () => {
    const tiles = open(world);
    const { lon, lat } = frameOf(HOME);
    await tiles.countryAt(lon, lat);
    expect(await first(tiles)).toMatchObject({ country: 'DE', subdivision: 'DE-BW' });
  });

  it('can be given up, and leaves the full answer be', async () => {
    const tiles = open(world);
    const stop = new AbortController();
    const quickly = first(tiles, stop.signal),
      full = at(tiles);
    stop.abort();
    await expect(quickly).rejects.toMatchObject({ name: 'AbortError' });
    await expect(first(tiles, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(buildingsOf(await full)).toHaveLength(4);
  });

  it('comes from OpenFreeMap too, with the same names', async () => {
    const tiles = open(world, (url) =>
      url.includes('overturemaps') ? new Response('', { status: 410 }) : undefined,
    );
    await expect(tiles.warm()).resolves.toBeUndefined();
    const quickly = await first(tiles);
    expect([quickly.source, quickly.partial]).toEqual(['openfreemap', true]);
    expect(tiles.buildingSource().source).toBe('openfreemap');
    expect(buildingsOf(quickly)).toHaveLength(2);
    const full = await at(tiles);
    expect(buildingsOf(full)).toHaveLength(3);
    // It gives no roofs, so it fills none in.
    expect('roofShapeUnmapped' in full).toBe(false);
    for (const feature of buildingsOf(quickly)) expect(full.features).toContainEqual(feature);
  });

  it('names the outlines and the parts whose own roof shape was filled in, and no others', async () => {
    const colour = { roof_color: '#112233' };
    const part = (id: string, building_id: string, x: number, props = {}): Made => ({
      id,
      rings: [box(x, 1000, 30, 40)],
      props: { building_id, ...props },
    });
    const tiles = open({
      building: [
        { id: 'flat', rings: [box(1000, 1000, 60, 40)], props: { roof_shape: 'flat', ...colour } },
        { id: 'plain', rings: [box(1500, 1000, 60, 40)] },
        // Its own shape is mapped, that of a part is not.
        {
          id: 'hipped',
          rings: [box(2000, 1000, 60, 40)],
          props: { roof_shape: 'hipped', ...colour },
        },
        // It says nothing of its roof, and one of its parts has a roof without a shape.
        { id: 'silent', rings: [box(2500, 1000, 60, 40)] },
        // Its own is not mapped, that of its part is.
        { id: 'painted', rings: [box(3000, 1000, 60, 40)], props: colour },
        // Over the edge, so that it is in the full answer alone.
        { id: 'cut', rings: [box(3900, 1000, 300, 40)], props: { roof_shape: 'gabled' } },
      ],
      building_part: [
        part('h1', 'hipped', 2000, colour),
        part('h2', 'hipped', 2030, { roof_shape: 'dome' }),
        part('s1', 'silent', 2500, { roof_material: 'slate' }),
        part('s2', 'silent', 2530),
        part('p1', 'painted', 3000, { roof_shape: 'gabled', ...colour }),
        part('c1', 'cut', 4150, colour),
      ],
    });
    const quickly = await first(tiles),
      full = await at(tiles);
    const named = [
      'overture:building/painted',
      'overture:building_part/h1',
      'overture:building_part/s1',
    ];
    expect([...quickly.roofShapeUnmapped!].sort()).toEqual(named);
    expect([...full.roofShapeUnmapped!].sort()).toEqual(
      [...named, 'overture:building_part/c1'].sort(),
    );
    // Each name is the `ref` of one outline or part, whose roof says `flat`.
    const all = buildingsOf(full).flatMap((building) => [building, ...(building.parts ?? [])]);
    for (const ref of full.roofShapeUnmapped!)
      expect(all.filter((one) => one.ref === ref).map(({ roof }) => roof!.shape)).toEqual(['flat']);
  });
});

describe('the country', () => {
  it('comes from the borders round the tile', async () => {
    const tiles = open({
      division_area: [
        { rings: [box(0, 0, 4096, 4096)], props: { country: 'DE' } },
        { rings: [box(0, 0, 4096, 4096)], props: { country: 'DE', region: 'DE-BW' } },
        { rings: [box(0, 0, 10, 10)], props: { country: 'FR', region: 'FR-GES' } },
      ],
    });
    expect(await at(tiles)).toMatchObject({ country: 'DE', subdivision: 'DE-BW' });
    const { lon, lat } = frameOf(HOME);
    expect(await tiles.countryAt(lon, lat)).toEqual({ country: 'DE', subdivision: 'DE-BW' });
  });

  it('is left out where it cannot be read, with the buildings there', async () => {
    const tiles = open({ building: [{ id: 'one', rings: [box(1000, 1000, 60, 40)] }] }, (url) =>
      url.includes('divisions') ? new Response('', { status: 500 }) : undefined,
    );
    const tile = await at(tiles);
    expect(buildingsOf(tile)).toHaveLength(1);
    expect('country' in tile).toBe(false);
  });
});

describe('OpenFreeMap', () => {
  const look = (rings: Unit[][], render_height: number, more = {}): Made => ({
    rings,
    props: { render_height, render_min_height: 0, ...more },
  });
  const slanted: Unit[] = [
    [3900, 1000],
    [4507, 1033],
    [4500, 1100],
    [3893, 1067],
  ];
  const corner: Unit[] = [
    [3800, 3700],
    [4600, 3803],
    [4500, 4603],
    [3700, 4500],
  ];
  const free: World = {
    building: [{ id: 'one', rings: [box(1000, 1000, 60, 40)] }],
    free: {
      building: [
        // One feature for all that look the same, a courtyard among them.
        look(
          [
            box(1000, 1000, 100, 100),
            hole(1030, 1030, 40, 40),
            slanted,
            // A neighbour that shares the wall of the slanted one, cut by the same edge.
            [
              [3893, 1067],
              [4500, 1100],
              [4493, 1167],
              [3886, 1134],
            ],
          ],
          12,
          { colour: 'orange' },
        ),
        look([corner, box(4080, 2000, 40, 30)], 5),
        look([box(3000, 3000, 50, 50)], 20, { hide_3d: true }),
        look([box(3000, 3000, 50, 25)], 20, { render_min_height: 8 }),
      ],
      landcover: [
        { rings: [box(3000, 100, 2000, 300)], props: { class: 'wood', subclass: 'forest' } },
        { rings: [box(0, 100, 200, 300)], props: { class: 'grass', subclass: 'park' } },
      ],
    },
  };
  const gone: Trouble = (url) =>
    url.includes('overturemaps') ? new Response('', { status: 410 }) : undefined;

  it('gives the middles of the streets that are driven on, from the tile with the woods', async () => {
    const line = (to: Unit, props: Record<string, string>): Made => ({
      ...{ rings: [[[2048, 2048], to]], line: true, props },
    });
    const world: World = {
      ...free,
      free: {
        ...free.free,
        transportation: [
          line([3048, 2048], { class: 'minor' }),
          line([2048, 1048], { class: 'service', service: 'alley' }),
          line([2048, 4000], { class: 'service', service: 'driveway' }),
          line([100, 2048], { class: 'path' }),
          line([100, 100], { class: 'motorway', brunnel: 'tunnel' }),
        ],
      },
    };
    const tiles = open(world, undefined, { woods: true });
    const { streets, frame } = (await at(tiles)) as StreetedTile;
    const thousand = Math.round((1000 * frame.sideM * 10) / 4096) / 10;
    expect(streets).toEqual([
      [
        { x: 0, y: 0 },
        { x: thousand, y: 0 },
      ],
      [
        { x: 0, y: 0 },
        { x: 0, y: -thousand },
      ],
    ]);
    const asked = tiles.seen.asked.filter((url) => url.includes('openfreemap'));
    expect(new Set(asked).size).toBe(asked.length);
    expect('streets' in (await at(open(free, undefined, { woods: true })))).toBe(false);
  });

  it('takes over for good when the archive is gone, and says so once', async () => {
    const tiles = open(free, gone);
    const heard = vi.fn();
    tiles.onSourceChange(heard);
    const found = await block(tiles);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(tiles.buildingSource()).toMatchObject({ source: 'openfreemap', release: 'v1' });
    expect(tiles.buildingSource().why).toContain('410');
    expect(heard).toHaveBeenCalledWith(tiles.buildingSource());
    const asked = tiles.seen.asked.length;
    await at(tiles, 2);
    expect(tiles.seen.asked.slice(asked).some((url) => url.includes('buildings'))).toBe(false);

    const all = [...found.values()];
    expect(all).toHaveLength(6);
    expect(
      all.every(
        ({ tile, feature }) =>
          tile.source === 'openfreemap' && /^openfreemap:building\//.test(feature.ref!),
      ),
    ).toBe(true);
    const by = (ring: Unit[]) =>
      all.find(
        ({ tile, feature }) =>
          JSON.stringify(unitsOf(feature, tile)[0]) === JSON.stringify(fromLeast(ring)),
      )?.feature;
    expect(by(slanted)).toMatchObject({ heightM: 12, colour: 'orange' });
    expect(by(box(1000, 1000, 100, 100))!.rings).toHaveLength(2);
    // 5 m is what these tiles say of a building without a mapped height.
    expect(by(corner)).not.toHaveProperty('heightM');
    expect(by(box(4080, 2000, 40, 30))).toBeDefined();
    expect(by(box(3000, 3000, 50, 25))).toMatchObject({ heightM: 20, minHeightM: 8 });
  });

  it('is not turned to for one tile that fails, nor when nothing can be read', async () => {
    let bad = true;
    // Its tiles fail; the archive's first bytes are there.
    const tiles = open(free, (url, _, from) =>
      bad && url.includes('buildings') && from > 0 ? new Response('', { status: 503 }) : undefined,
    );
    await expect(at(tiles)).rejects.toThrow('503');
    bad = false;
    expect((await at(tiles)).source).toBe('overture');

    // Three tiles running: the archive is there, and of no use.
    const useless = open(free, (url, _, from) =>
      url.includes('buildings') && from > 0 ? new Response('', { status: 503 }) : undefined,
    );
    await expect(at(useless)).rejects.toThrow('503');
    await expect(at(useless, 1)).rejects.toThrow('503');
    expect((await at(useless, -1)).source).toBe('openfreemap');

    const offline = open(free, () => Promise.reject(new TypeError('no line')));
    await expect(at(offline)).rejects.toThrow('no line');
    expect(offline.buildingSource().source).toBe('overture');
  });

  it('has no height that no building has either', async () => {
    const tiles = open(
      {
        free: {
          building: [look([box(1000, 1000, 60, 40)], 10_000_000, { render_min_height: 2000 })],
        },
      },
      gone,
    );
    const [one] = buildingsOf(await at(tiles));
    expect(one).toBeDefined();
    expect(one).not.toHaveProperty('heightM');
    expect(one).not.toHaveProperty('minHeightM');
  });

  it('is turned to when the archive does not answer', async () => {
    const tiles = open(
      free,
      (url) => (url.includes('overturemaps') ? new Promise<Response>(() => {}) : undefined),
      { answerMs: 20 },
    );
    expect((await at(tiles)).source).toBe('openfreemap');
    expect(tiles.buildingSource().why).toContain('no answer');
  });

  it('gives the woods of a tile, cut at its edges', async () => {
    const tiles = open(free, undefined, { woods: true });
    const [tile, east] = [await at(tiles), await at(tiles, 1)];
    const wood = (of: TileFeatures) =>
      of.features.filter((feature) => feature.kind === 'area' && feature.class === 'green');
    expect(wood(tile)).toMatchObject([{ sub: 'forest' }]);
    expect(unitsOf(wood(tile)[0] as ContextAreaFeature, tile)).toEqual([box(3000, 100, 1096, 300)]);
    expect(unitsOf(wood(east)[0] as ContextAreaFeature, east)).toEqual([box(4096, 100, 904, 300)]);
  });
});
