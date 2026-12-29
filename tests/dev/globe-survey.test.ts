// Prototype (not for main): the world survey's own arithmetic: strata, the draw, the estimate.
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain script, without types
import * as survey from '../../bench/globe-survey.mjs';

const { allocate, aloneOf, centreOf, continentOf, drawRanks, eachTile, estimate, fromUpwards } =
  survey;
const {
  inZoom,
  isFaulty,
  withPack,
  measuresOf,
  ofRelease,
  otherForm,
  readDirectory,
  resampled,
  seeded,
  stagesBySeconds,
} = survey;
const { strata, stratumOf, t95, tileAt, within, worldOf } = survey;
const nameOf = (roads: number, buildings: number): string =>
  strata[stratumOf(roads, buildings)].name;

describe('strata', () => {
  it('tell tiles without streets or buildings from the rest', () => {
    expect(nameOf(0, 0)).toBe('none');
    expect(nameOf(0, 5)).toBe('buildings only');
    expect(nameOf(1e6, 0)).toBe('roads only');
  });

  it('go by the bytes of the streets, each bound belonging to the stratum above it', () => {
    for (const [at, { name, from }] of strata.entries()) {
      if (from === undefined) continue;
      expect(nameOf(from, 1)).toBe(name);
      if (from > 1) expect(nameOf(from - 1, 1)).toBe(strata[at - 1].name);
    }
    expect(nameOf(1e9, 1)).toBe('very dense');
  });
});

describe('places', () => {
  it('find the tile of a place, and its middle', () => {
    expect(tileAt(7.8522, 47.9959)).toEqual({ z: 14, x: 8549, y: 5695 });
    const { lon, lat } = centreOf(14, 8549, 5695);
    expect(tileAt(lon, lat)).toEqual({ z: 14, x: 8549, y: 5695 });
  });

  it('lie on their continent', () => {
    const places: [string, number, number][] = [
      ['Africa', 31.24, 30.05],
      ['Africa', 3.4, 6.45],
      ['Africa', 47.5, -18.9],
      ['Africa', 45.34, 2.04],
      ['Africa', -5.27, 35.17],
      ['Antarctica', 166.67, -77.85],
      ['Asia', 39.2, 21.5],
      ['Asia', 29.4, 40.2],
      ['Asia', 106.8, -6.2],
      ['Asia', 121, 14.6],
      ['Asia', 139.7, 35.7],
      ['Asia', 158.65, 53.02],
      ['Europe', 28.95, 41.01],
      ['Europe', 25.13, 35.34],
      ['Europe', -5.6, 36.02],
      ['Europe', -21.9, 64.15],
      ['Europe', 49.1, 55.8],
      ['North America', -51.7, 64.18],
      ['North America', -79.5, 9],
      ['North America', -149.9, 61.2],
      ['Oceania', -157.86, 21.31],
      ['Oceania', 147.18, -9.44],
      ['Oceania', 115.86, -31.95],
      ['Oceania', 174.76, -36.85],
      ['South America', -74.07, 4.71],
      ['South America', -34.9, -8.05],
    ];
    for (const [name, lon, lat] of places)
      expect([lon, lat, continentOf(lon, lat)]).toEqual([lon, lat, name]);
  });

  it('are within rings by the even-odd rule', () => {
    const square = (from: number, to: number) =>
      [
        [from, from],
        [to, from],
        [to, to],
        [from, to],
      ].map(([x, y]) => ({ x, y }));
    expect(within([square(0, 10)], 5, 5)).toBe(true);
    expect(within([square(0, 10)], 15, 5)).toBe(false);
    expect(within([square(0, 10), square(3, 7)], 5, 5)).toBe(false);
  });
});

describe('the draw', () => {
  it('is the same for a seed, and takes one from each run', () => {
    const ranks: number[] = drawRanks(1000, 10, seeded(7));
    expect(drawRanks(1000, 10, seeded(7))).toEqual(ranks);
    expect(drawRanks(1000, 10, seeded(8))).not.toEqual(ranks);
    expect(ranks.map((rank) => Math.floor(rank / 100))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('takes every tile where there are no more than wanted', () => {
    expect(drawRanks(3, 10, seeded(1))).toEqual([0, 1, 2]);
  });

  it('gives every rank the same chance', () => {
    const random = seeded(3);
    const hits = new Array<number>(20).fill(0);
    for (let i = 0; i < 8000; i++) for (const rank of drawRanks(20, 4, random)) hits[rank]!++;
    for (const count of hits) expect(Math.abs(count - 1600)).toBeLessThan(160);
  });

  it('is shared by size and spread, with a least for each', () => {
    const groups = [
      { size: 1000, spread: 1 },
      { size: 1000, spread: 3 },
      { size: 10, spread: 1 },
    ];
    expect(allocate(100, groups, 5)).toEqual([24, 71, 5]);
    expect(
      allocate(
        100,
        [
          { size: 4, spread: 1 },
          { size: 1000, spread: 1 },
        ],
        5,
      ),
    ).toEqual([4, 96]);
  });
});

describe('the estimate', () => {
  it('weighs each stratum by its tiles', () => {
    const found = estimate([
      { size: 100, values: [1, 2, 3] },
      { size: 10, values: [50, 70] },
    ]);
    expect(found.total).toBeCloseTo(800);
    const variance = (100 ** 2 * 0.97 * 1) / 3 + (10 ** 2 * 0.8 * 200) / 2;
    expect(found.half).toBeCloseTo(t95(found.df) * Math.sqrt(variance));
  });

  it('has no error where all is known, by a full count or by the bytes', () => {
    expect(estimate([{ size: 3, values: [1, 2, 6] }])).toMatchObject({ total: 9, half: 0 });
    // 5 for each tile and 2 for each byte.
    const byBytes = estimate([
      { size: 100, sum: 1500, values: [25, 45, 65, 85, 105], known: [10, 20, 30, 40, 50] },
    ]);
    expect(byBytes.total).toBeCloseTo(100 * 5 + 1500 * 2);
    expect(byBytes.half).toBeCloseTo(0);
  });

  it('does not hide a stratum without a sample', () => {
    expect(estimate([{ size: 5, values: [] }]).half).toBe(Infinity);
    expect(estimate([{ size: 5, values: [3] }]).half).toBe(Infinity);
  });

  // Two strata with skewed values, which go with known bytes or do not, drawn again and again.
  const heldBy = (loose: number, byBytes: boolean) => {
    const make = seeded(11);
    const world = [2000, 300].map((size, s) =>
      Array.from({ length: size }, () => {
        const known = (1 + 9 * make() ** 3) * (s ? 20 : 1);
        return { known, value: 3 + known * (1 + loose * make() ** 2) };
      }),
    );
    const truth = world.flat().reduce((sum, item) => sum + item.value, 0);
    const random = seeded(12);
    const held = { plain: 0, widest: 0 };
    for (let turn = 0; turn < 300; turn++) {
      const groups = world.map((items) => {
        const drawn = drawRanks(items.length, 20, random).map((rank: number) => items[rank]!);
        return {
          size: items.length,
          values: drawn.map((item: { value: number }) => item.value),
          ...(byBytes && {
            sum: items.reduce((sum, item) => sum + item.known, 0),
            known: drawn.map((item: { known: number }) => item.known),
          }),
        };
      });
      const found = estimate(groups);
      const again = resampled(groups, seeded(turn), 200);
      if (found.low <= truth && truth <= found.high) held.plain++;
      const [low, high] = [Math.min(found.low, again.low), Math.max(found.high, again.high)];
      if (low <= truth && truth <= high) held.widest++;
    }
    return { plain: held.plain / 300, widest: held.widest / 300 };
  };

  // Skewed values cost a small sample some of its 95 %: what is reported is the wider of the two.
  it('holds the truth in nine of ten draws at least, by the tile and by the bytes', () => {
    for (const byBytes of [false, true]) {
      const { plain, widest } = heldBy(0.8, byBytes);
      expect(plain).toBeGreaterThan(0.87);
      expect(widest).toBeGreaterThan(0.9);
    }
  });

  it('is told apart from a skewed spread by drawing again from the sample', () => {
    const skewed = { size: 1000, values: [1, 1, 1, 1, 2, 2, 2, 3, 3, 40] };
    const { low, high } = resampled([skewed], seeded(1));
    expect(resampled([skewed], seeded(1))).toEqual({ low, high });
    const { total } = estimate([skewed]);
    expect(high - total).toBeGreaterThan(1.3 * (total - low));
  });

  it('knows the usual values of t', () => {
    expect(t95(4)).toBeCloseTo(2.776, 1);
    expect(t95(10)).toBeCloseTo(2.228, 2);
    expect(t95(Infinity)).toBeCloseTo(1.96, 2);
  });
});

describe('the archives', () => {
  it('give their directories as columns, with runs and shared places', () => {
    const varint = (value: number): number[] =>
      value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
    const columns = [
      [5, 1, 300], // ids 5, 6, 306
      [1, 200, 0], // the second covers 200 tiles, the third is a directory
      [40, 1000, 7],
      [1, 0, 1], // at 0, right after it, at 0 again
    ];
    const bytes = new Uint8Array([3, ...columns.flat().flatMap(varint)]);
    const { ids, runs, lengths, offsets } = readDirectory(bytes);
    expect([...ids]).toEqual([5, 6, 306]);
    expect([...runs]).toEqual([1, 200, 0]);
    expect([...lengths]).toEqual([40, 1000, 7]);
    expect([...offsets]).toEqual([0, 40, 0]);
    expect(() => readDirectory(bytes.subarray(0, 8))).toThrow(/too early/);
  });

  it('give the tiles of a run that lie in zoom 14, counted from its first', () => {
    // Zoom 13 has 4^13 tiles, and as many ids lie below zoom 14 as all zooms before it have tiles.
    const first = (4 ** 14 - 1) / 3;
    expect(inZoom(first, 1)).toEqual({ from: 0, tiles: 1 });
    expect(inZoom(first + 7, 3)).toEqual({ from: 7, tiles: 3 });
    // The last of zoom 13, alone and with the two after it, and a run that stays below.
    expect(inZoom(first - 1, 1).tiles).toBe(0);
    expect(inZoom(first - 1, 3)).toEqual({ from: 0, tiles: 2 });
    expect(inZoom(first - 9, 4).tiles).toBe(0);
    // The last of zoom 14, and zoom 15.
    expect(inZoom(first + 4 ** 14 - 2, 5)).toEqual({ from: 4 ** 14 - 2, tiles: 2 });
    expect(inZoom(first + 4 ** 14, 5).tiles).toBe(0);
  });

  it('are not mixed with those of another release', () => {
    const counts = { release: '2026-12-16.0', strata: [] };
    expect(ofRelease(counts, 'counts.json', '2026-12-16.0')).toBe(counts);
    expect(() => ofRelease(counts, 'counts.json', '2027-01-20.0')).toThrow(
      'counts.json is of release 2026-12-16.0, not 2027-01-20.0',
    );
    expect(() => ofRelease([], 'pace.json')).toThrow('pace.json is of release (none named)');
  });

  it('take the weights of another form only of the same release, and with both numbers', () => {
    const release = '2026-12-16.0';
    const own = (tile: object) => ({ release, tiles: { '14/1/1': tile } });
    const good = own({ bytes: 5, cpuSeconds: 0 });
    const read = (found: object) => otherForm(found, 'linked.json', release);
    expect(read(good)).toBe(good);
    expect(() => read({ ...good, release: undefined })).toThrow('(none named)');
    expect(() => read({ ...good, release: '2027-01-20.0' })).toThrow('of release 2027-01-20.0');
    expect(() => read(own({ bytes: 5 }))).toThrow('14/1/1 has no');
    // As it is measured, layer by layer: not the form that is read.
    expect(() => read(own({ linked: { bytes: { streets: 5 }, cpuMs: 7 } }))).toThrow('has no');
    expect(() => read({ release })).toThrow('names no tile');
  });

  it('are read side by side, each tile once', () => {
    const seen: number[][] = [];
    eachTile(
      { ids: [1, 4, 9], bytes: [10, 40, 90] },
      { ids: [4, 5], bytes: [7, 8] },
      (...tile: number[]) => seen.push(tile),
    );
    expect(seen).toEqual([
      [1, 10, 0],
      [4, 40, 7],
      [5, 0, 8],
      [9, 90, 0],
    ]);
  });
});

describe('a bake', () => {
  const layer = (packedBytes: number, triangles = 1) => ({ packedBytes, triangles, objects: 1 });
  const names = ['streets', 'ground', 'buildings', 'water', 'trees', 'bridges', 'rail'];
  const layers = Object.fromEntries(
    [...names, 'greenery', 'airport', 'decor'].map((name, i) => [name, layer(100 * (i + 1))]),
  );
  const stages = { 'core: import': 3000, 'streets: markings': 500, 'trees: placement': 250 };
  const ms = { fetch: 9000, decode: 10, assemble: 20, stages, pack: 100, whole: 13000 };
  const made = { layers, ok: true, errors: [] as string[], ms };
  const memory = { peakHeap: 5e8, peakLive: 1e8, peakRss: 1e9 };

  it('is measured without the waiting for facts, and with the bytes of a pack apart', () => {
    const found = measuresOf({ tile: '14/1/1', made, memory, cpuMs: 7000 });
    expect(found).toMatchObject({ seconds: 4, cpuSeconds: 7, faults: [] });
    // Streets, ground, bridges and rail; and the other six.
    expect(found.pack).toBe(100 + 200 + 600 + 700);
    expect(found.rest).toBe(300 + 400 + 500 + 800 + 900 + 1000);
    expect(found.groups).toMatchObject({ core: 3, streets: 0.5, trees: 0.25 });
    expect(found.stages).toMatchObject({ 'trees: placement': 0.25 });
  });

  it('tells what threw and what is missing, and gives no number for it', () => {
    const warned = { ...made, warnings: ['nowhere', 'nowhere'] };
    expect(measuresOf({ tile: '14/1/1', made: warned }).warnings).toEqual({ nowhere: 2 });
    expect(measuresOf({ tile: '14/1/1', error: 'boom' })).toEqual({ faults: ['threw: boom'] });
    const others = { ...layers };
    delete others.ground;
    const errors = ['ground: no triangles'];
    const found = measuresOf({ tile: '14/1/1', made: { ...made, layers: others, errors }, memory });
    expect(found.faults).toEqual(['ground: no triangles', 'no layer: ground']);
    expect(found.pack).toBeUndefined();
    expect(found.rest).toBe(3900);
  });

  it('is no faulty one without the car parks that the importer always leaves out', () => {
    const errors = ['import: car parks left out after bad ring'];
    const parked = { state: 'made', made: { ...made, errors, lasting: 1 } };
    const found = measuresOf(parked);
    // They are told all the same.
    expect(found.faults).toEqual(errors);
    expect(found.seconds).toBe(4);
    expect(isFaulty(found)).toBe(false);
    // What the survey finds itself counts, and so does what the baker calls incomplete.
    found.faults.push('streets: two bakes differ');
    expect(isFaulty(found)).toBe(true);
    expect(isFaulty(measuresOf({ ...parked, state: 'incomplete' }))).toBe(true);
    expect(isFaulty(measuresOf({ state: 'failed', error: 'boom' }))).toBe(true);
    expect(isFaulty(measuresOf({ state: 'made', made }))).toBe(false);
  });

  it('is no faulty one either where its pack was baked alone and lacks the same', () => {
    const errors = ['import: car parks left out after bad ring'];
    const of = (state: string) =>
      measuresOf({ state, made: { ...made, errors, lasting: 1 }, memory, cpuMs: 7000 });
    const tile = withPack(of('made'), of('made'));
    expect(isFaulty(tile)).toBe(false);
    expect(tile.faults).toEqual(errors);
    expect(tile).toMatchObject({ packAlone: { seconds: 4, cpuSeconds: 7 }, packMemory: memory });
    const other = withPack(of('made'), of('incomplete'));
    expect(isFaulty(other)).toBe(true);
    expect(other.faults).toEqual([...errors, `pack only: ${errors[0]}`]);
  });

  it('lacks only what it was asked for', () => {
    const pack = ['streets', 'ground', 'bridges', 'rail'];
    const own = Object.fromEntries(pack.map((name) => [name, layers[name]!]));
    const of = { made: { ...made, layers: own }, options: { layers: pack } };
    expect(measuresOf(of)).toMatchObject({ faults: [], pack: 1600, rest: undefined });
    const three = { ...own };
    delete three.rail;
    expect(measuresOf({ ...of, made: { ...made, layers: three } }).faults).toEqual([
      'no layer: rail',
    ]);
  });

  it('takes the times of a tile that was made alone, and else divides by what others cost', () => {
    const beside = {
      seconds: 10,
      cpuSeconds: 30,
      stages: { 'trees: placement': 6, 'core: import': 2 },
      groups: { trees: 6, core: 2 },
    };
    const times = { ...beside, seconds: 7, cpuSeconds: 20 };
    const factor = { clock: 2, cpu: 1.5 };
    expect(aloneOf(beside, { ...times, pack: 5 }, factor)).toEqual(times);
    expect(aloneOf(beside, undefined, factor)).toEqual({
      seconds: 5,
      cpuSeconds: 20,
      stages: { 'trees: placement': 3, 'core: import': 1 },
      groups: { trees: 3, core: 1 },
    });
    // One that threw alone has no times, and an unknown factor is not taken for 1.
    expect(aloneOf(beside, { faults: ['threw'] }, factor)).toMatchObject({ seconds: 5 });
    expect(aloneOf(beside, undefined, undefined)).toBeUndefined();
    expect(aloneOf({ faults: ['threw'] }, undefined, factor)).toBeUndefined();
  });

  it('has its stages put in order by their time alone, not by that beside others', () => {
    const item = (tile: string, seconds: number, stages: object) => ({
      tile,
      stratum: 'dense',
      measures: { seconds: 99, stages: { 'core: import': 98 }, alone: { seconds, stages } },
    });
    const rows = stagesBySeconds([
      item('14/1/1', 10, { 'trees: placement': 4, 'core: import': 1 }),
      { tile: '14/3/3', stratum: 'dense', measures: { faults: ['threw'] } },
      item('14/2/2', 8, { 'trees: placement': 6 }),
    ]) as { tile: string; stage: string; seconds: number; share: number }[];
    expect(rows.map(({ tile, stage, share }) => [tile, stage, share])).toEqual([
      ['14/2/2', 'trees: placement', 0.75],
      ['14/1/1', 'trees: placement', 0.4],
      ['14/1/1', 'core: import', 0.1],
    ]);
  });

  it('is shared between packs and the browser from a stratum upwards', () => {
    const rows = [
      { name: 'buildings only', roadBytes: 0 },
      { name: 'rural', roadBytes: 5 },
      { name: 'dense', roadBytes: 50 },
    ];
    const names = (list: { name: string }[]) => list.map((row) => row.name);
    const found = fromUpwards(rows) as { from: string; packed: never[]; left: never[] }[];
    expect(found.map(({ from, packed, left }) => [from, names(packed), names(left)])).toEqual([
      ['dense', ['dense'], ['rural']],
      ['rural', ['rural', 'dense'], []],
    ]);
  });

  it('never comes to less than nothing in the world', () => {
    const drawn = [0, 0, 0, 0, 1].map((slow) => ({ stratum: 'a', measures: { slow } }));
    const rows = [{ name: 'a', tiles: 1000, roadBytes: 0 }];
    const found = worldOf(rows, drawn, (m: { slow: number }) => m.slow);
    expect(found.total).toBeCloseTo(200);
    expect(found).toMatchObject({ low: 0, byTile: { low: 0 } });
  });

  it('is weighed up to the world, one stratum with a tile that failed', () => {
    const rows = [
      { name: 'a', tiles: 100, roadBytes: 0 },
      { name: 'b', tiles: 10, roadBytes: 0 },
    ];
    const drawn = [
      { stratum: 'a', roadBytes: 0, measures: { pack: 1 } },
      { stratum: 'a', roadBytes: 0, measures: { pack: 3 } },
      { stratum: 'a', roadBytes: 0, measures: {} },
      { stratum: 'b', roadBytes: 0, measures: { pack: 50 } },
      { stratum: 'b', roadBytes: 0, measures: { pack: 70 } },
    ];
    const pick = (measures: { pack?: number }) => measures.pack;
    expect(worldOf(rows, drawn, pick)).toMatchObject({ total: 800, used: 4, lacking: 1 });
    expect(worldOf(rows.slice(1), drawn, pick)).toMatchObject({ total: 600, used: 2, lacking: 0 });
  });
});
