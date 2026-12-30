// Prototype (not for main): the files of a street pack with something in them changed, some hundred times by
// a seed: whoever reads one (dev/globe/pack-file.ts) gives something, or says that it is none, and soon.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRandom } from '../../src/geo/random';
import { built, changed, changedSummary, full, west, type Columns } from './globe-pack-fixture';
import { assembleBuildings } from '../../dev/globe/assemble';
import { localParts } from '../../dev/globe/near-local';
import type { Summary } from '../../dev/globe/near-summary';
import { layerFile, readLayer, readSummaryFile, summaryFile } from '../../dev/globe/pack-file';
import { worldSheet } from '../../dev/globe/sheets';

type Json = null | boolean | number | string | Json[] | { [name: string]: Json };
type Holder = Record<string, Json>;

const names = ['constructor', '__proto__', 'toString'];
const strange: Json[] = [
  ...[-1, 0, 0.5, 7, 2 ** 24, 3e8, 2 ** 31, 4e9, 1e15, 1e300, -4e9],
  // NaN and the infinite come through JSON as null, or by the mark that cache.ts has for them.
  ...[null, { $: 'number', text: 'NaN' }, { $: 'number', text: '-Infinity' }, { $: 'undefined' }],
  ...['x', '', ...names, true, [], {}, [[]]],
];

/** Every place in a value where something stands, those that differ only by a number in a list together. */
function placesIn(value: Json) {
  const places = new Map<string, [holder: Holder, name: string][]>();
  const visit = (holder: Json, path: string) => {
    if (!holder || typeof holder !== 'object') return;
    for (const name of Object.keys(holder)) {
      const kind = `${path}/${Array.isArray(holder) ? '*' : name}`;
      const known = places.get(kind) ?? [];
      places.set(kind, known);
      known.push([holder as Holder, name]);
      visit((holder as Holder)[name]!, kind);
    }
  };
  visit(value, '');
  return places;
}

const { next } = createRandom(20261229);
const one = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
/** Changes one to three things in a value, and says which. The first is of the kind whose turn it is, so that
 * each kind of place has as many. */
const spoil = (value: Json, turn: number) =>
  Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => {
    const kinds = [...placesIn(value)];
    return kinds.length
      ? change(...(i ? one(kinds) : kinds[turn % kinds.length]!))
      : 'nothing left';
  }).join(', ');
function change(kind: string, places: [holder: Holder, name: string][]): string {
  const [holder, name] = one(places);
  const own = (key: string, item: Json) =>
    Object.defineProperty(holder, key, {
      ...{ value: item, enumerable: true, configurable: true, writable: true },
    });
  const how = Math.floor(next() * 5);
  if (how === 0) {
    if (Array.isArray(holder)) holder.splice(Number(name), 1);
    else delete holder[name];
    return `${kind} removed`;
  }
  if (how === 1 && Array.isArray(holder)) {
    holder.splice(Number(name), 0, structuredClone(holder[Number(name)]!));
    return `${kind} doubled`;
  }
  if (how === 1) {
    const called = one(names);
    own(called, holder[name]!);
    delete holder[name];
    return `${kind} called ${called}`;
  }
  // A name that is looked up somewhere is more likely one that is found everywhere.
  const item =
    typeof holder[name] === 'string' && next() < 0.5 ? one(names) : structuredClone(one(strange));
  own(name, item);
  return `${kind} is ${JSON.stringify(item)}`;
}

/** A read takes some milliseconds; on a machine that is busy with other tests, now and then a second. */
const LIMIT_MS = 5000;
const uncaught: unknown[] = [];
const hear = (error: unknown) => void uncaught.push(error);
beforeAll(() => void process.on('unhandledRejection', hear));
afterAll(() => void process.off('unhandledRejection', hear));

const made = built(west);
const all = full(west);
const inherited = () =>
  [Object, Array, Function].flatMap((one) =>
    [one, one.prototype as object].map((has) => Reflect.ownKeys(has).length),
  );

const houses = assembleBuildings(all.frame, all.own, [], { world: worldSheet }).features;
/** Builds the page's half by a summary that was read: it ends with its parts, or says that it has none. */
function build(summary: Summary) {
  const steps = localParts(all.frame, summary, houses, [], { crowns: 'kit' });
  let step = steps.next(),
    parts = 0;
  for (; !step.done; step = steps.next()) parts += Number(!!step.value);
  const { ok, errors } = step.value;
  expect(ok ? parts : errors.length).toBeGreaterThan(0);
  return { ok, errors, parts };
}
const zigzag = (count: number, m: number) =>
  Array.from({ length: count }, (_, i): [number, number] => [i % 2 ? m : -m, i / 10]);
/** What a summary has as JSON in a column of its own. */
const jsonNames = ['airport', 'airside', 'plots[].layout'];
/** Changes the first value of such a column. */
function changeJson(columns: Columns, name: string, change: (value: Json) => void) {
  const [first] = columns[`${name}#`]!,
    text = columns[name]!;
  const value = JSON.parse(Buffer.from(text.slice(0, first) as Uint8Array).toString()) as Json;
  change(value);
  const now = Buffer.from(JSON.stringify(value));
  columns[name] = new Uint8Array(Buffer.concat([now, text.slice(first) as Uint8Array]));
  columns[`${name}#`]![0] = now.length;
}

/** Reads files that `make` changes, and gives how many were read and what was wrong with the others. Of those
 * that were read each `nth` is tried out. */
async function fuzz<T>(
  times: number,
  make: (turn: number) => Promise<{ file: Uint8Array<ArrayBuffer>; what: string }>,
  read: (file: Uint8Array<ArrayBuffer>) => Promise<T>,
  own: string,
  { tryOut = () => undefined, nth = 1 }: { tryOut?: (read: T) => void; nth?: number } = {},
) {
  const before = inherited();
  const faults: string[] = [];
  let given = 0;
  for (let i = 0; i < times; i++) {
    const { file, what } = await make(i);
    let started = performance.now(),
      value: T | undefined;
    const isLate = (doing: string) => {
      const took = performance.now() - started;
      if (took > LIMIT_MS) faults.push(`${what}: ${doing} ${took.toFixed(0)} ms`);
      started = performance.now();
    };
    try {
      value = await read(file);
      given++;
    } catch (error) {
      const said = (error as Error).message;
      if (!said.startsWith(own)) faults.push(`${what}: ${said}`);
    }
    isLate('read in');
    if (value !== undefined && given % nth === 0) {
      try {
        tryOut(value);
      } catch (error) {
        faults.push(`${what}, used: ${String((error as Error).stack).slice(0, 300)}`);
      }
      isLate('used in');
    }
    if (String(inherited()) !== String(before)) {
      faults.push(`${what}: it changed what every object has`);
      break;
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(faults).toEqual([]);
  expect(uncaught).toEqual([]);
  // Neither all nor none: else it is not this that is tested.
  expect(given).toBeGreaterThan(times / 50);
  expect(given).toBeLessThan((times * 49) / 50);
}

it('a layer is read, or is none', async () => {
  const file = await layerFile(west, made.layers.rail);
  const make = async (turn: number) => {
    let what = '';
    const inList = next() < 0.4;
    const bad = await changed(file, {
      rest: (value) => void (inList || (what = `rest ${spoil(value as unknown as Json, turn)}`)),
      list: (list) => {
        if (inList) what = `list ${spoil(list as unknown as Json, turn)}`;
        return list;
      },
    });
    return { file: bad, what };
  };
  await fuzz(700, make, readLayer, 'not a layer of a street pack: ');
});

it('a summary is read, or is none', async () => {
  const file = await summaryFile(all.summary);
  const make = (turn: number) => {
    let what = '';
    const bad = changedSummary(file, (header) => {
      what = spoil(header as Json, turn);
      return header;
    });
    return Promise.resolve({ file: bad, what });
  };
  await fuzz(700, make, readSummaryFile, 'not a summary of a near detail: ', {
    tryOut: build,
    nth: 10,
  });
});

it('a summary with other things in its JSON is read, or is none', async () => {
  const file = await summaryFile(all.summary);
  const make = (turn: number) => {
    let what = '';
    const bad = changedSummary(
      file,
      (header) => header,
      (columns, header) => {
        const texts = header.texts as string[];
        const told = [...texts.keys()].filter((i) => texts[i]!.startsWith('{'));
        const kind = turn % (jsonNames.length + 1),
          name = jsonNames[kind];
        if (name)
          return changeJson(columns, name, (value) => {
            what = `${name}: ${spoil(value, Math.floor(turn / (jsonNames.length + 1)))}`;
          });
        const at = one(told),
          value = JSON.parse(texts[at]!) as Json;
        what = `${texts[at]!.slice(0, 80)}: ${spoil(value, turn)}`;
        texts[at] = JSON.stringify(value);
      },
    );
    return Promise.resolve({ file: bad, what });
  };
  await fuzz(700, make, readSummaryFile, 'not a summary of a near detail: ', {
    tryOut: build,
    nth: 10,
  });
});

it('a summary with other numbers is read, or is none', async () => {
  const file = await summaryFile(all.summary);
  const numbers = [
    -1,
    0,
    0.5,
    1,
    7,
    255,
    2 ** 24,
    2 ** 31,
    2 ** 32 - 1,
    // About as far, and as high, as a place may lie.
    9e4,
    -9e4,
    1e15,
    1e300,
    NaN,
    Infinity,
  ];
  const make = (turn: number) => {
    let what = '';
    const bad = changedSummary(
      file,
      (header) => header,
      (columns) => {
        const names = Object.keys(columns).filter((name) => columns[name]!.length);
        what = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => {
          const name = i ? one(names) : names[turn % names.length]!;
          const at = Math.floor(next() * columns[name]!.length);
          columns[name]![at] = one(numbers);
          return `${name} ${at} is ${columns[name]![at]}`;
        }).join(', ');
      },
    );
    return Promise.resolve({ file: bad, what });
  };
  await fuzz(700, make, readSummaryFile, 'not a summary of a near detail: ', {
    tryOut: build,
    nth: 10,
  });
});

/** By another summary of the town. */
const buildBy = async (change: Parameters<typeof changedSummary>[2]) =>
  build(
    await readSummaryFile(changedSummary(await summaryFile(all.summary), (own) => own, change)),
  );

/** Gives a feature of the land, of one line or ring and called so by its kind, another one. */
function redrawn(columns: Columns, texts: string[], kind: RegExp, points: [number, number][]) {
  const about = columns['land[].about']!,
    rings = columns['land[].rings#']!,
    counts = columns['land[].rings[]#']!;
  const at = about.findIndex((text) => kind.test(texts[text]!));
  expect(at).toBeGreaterThan(-1);
  const sum = (some: typeof rings) => [...some].reduce((all, n) => all + n, 0);
  const ring = sum(rings.slice(0, at)),
    places = columns['land[].rings[][]']!;
  const from = 2 * sum(counts.slice(0, ring));
  columns['land[].rings[][]'] = Float64Array.of(
    ...places.subarray(0, from),
    ...new Float64Array(2 * points.length),
    ...places.subarray(from + 2 * counts[ring]!),
  );
  points.forEach((point, i) => columns['land[].rings[][]']!.set(point, from + 2 * i));
  counts[ring] = points.length;
}

describe('what no maker would come to the end of', () => {
  const row = /"class":"tree_row"/,
    wood = /"kind":"area".*"sub":"wood"/;
  it.each<[string, RegExp, [number, number][], string]>([
    ['a row of trees to and fro', row, zigzag(20_000, 9e4), 'its land'],
    [
      'a wood without end',
      wood,
      [
        [0, 0],
        [9e4, 0],
        [9e4, 9e4],
        [0, 0],
      ],
      'its land',
    ],
  ])('is no summary: %s', async (_, kind, points, what) => {
    const made = buildBy((columns, { texts }) => redrawn(columns, texts as string[], kind, points));
    await expect(made).rejects.toThrow(`not a summary of a near detail: ${what}`);
  });

  it('nor is one with a path that is longer than its line', async () => {
    const made = buildBy((columns) => (columns['walkLinks[].lengthM']![0]! += 9000));
    await expect(made).rejects.toThrow('not a summary of a near detail: its paths');
  });

  it('nor many lines, each no longer than one may be', async () => {
    const count = 200;
    const made = buildBy((columns) => {
      columns['paths#']![0] = count;
      columns['paths[].line#'] = new Uint32Array(count).fill(2);
      columns['paths[].line[]'] = Float64Array.from({ length: 4 * count }, (_, i) =>
        i % 4 === 2 ? 9e4 : 0,
      );
      columns['paths[].kind'] = new Uint32Array(count).fill(columns['paths[].kind']![0]!);
    });
    await expect(made).rejects.toThrow('not a summary of a near detail: its paths[].line');
  });

  it('but a row of some kilometres is one, and grows', async () => {
    const { ok, errors } = await buildBy((columns, { texts }) =>
      redrawn(columns, texts as string[], row, zigzag(20, 900)),
    );
    expect({ ok, errors }).toEqual({ ok: true, errors: [] });
  });
});

describe('what is no more than well written', () => {
  it.each(names)('roads may be called %s', async (name) => {
    const { ok, errors, parts } = await buildBy((columns, { texts }) => {
      // As it is mapped and in the network: the text is there once.
      (texts as string[])[columns['roads[].id']![0]!] = name;
    });
    expect({ ok, errors, parts }).toEqual({ ok: true, errors: [], parts: 8 });
    const other = buildBy((columns, { texts }) => {
      columns['roads[].id']![0] = (texts as string[]).push(name) - 1;
    });
    await expect(other).rejects.toThrow('not a summary of a near detail: its roads');
  });

  it.each<[string, (airside: Holder) => void]>([
    ['nothing in it', (airside) => Object.keys(airside).forEach((name) => delete airside[name])],
    ['a runway without a line', ({ runways }) => delete (runways as Holder[])[0]!.line],
    ['a runway that goes nowhere', ({ runways }) => ((runways as Holder[])[0]!.line = [{}, {}])],
    ['a stand that is none', ({ stands }) => ((stands as Json[])[0] = null)],
  ])('an airport is none with %s', async (_, change) => {
    const made = buildBy((columns) =>
      changeJson(columns, 'airside', (one) => change(one as Holder)),
    );
    await expect(made).rejects.toThrow('not a summary of a near detail: its airside');
  });

  it('what costs a layer costs no other', async () => {
    const { ok, errors, parts } = await buildBy((columns) =>
      changeJson(columns, 'airport', (one) => {
        for (const runway of Object.values((one as Holder).runways as Holder))
          (runway as Holder).edges = names;
      }),
    );
    expect({ ok, parts }).toEqual({ ok: true, parts: 8 });
    expect(errors.every((error) => error.startsWith('airport: '))).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('and what costs them all is told, not thrown', async () => {
    const { ok, errors } = await buildBy((columns) => {
      // A cutting of no corner.
      const [corners] = columns['cuttings[]#']!;
      columns['cuttings[]#']![0] = 0;
      columns['cuttings[][]'] = columns['cuttings[][]']!.slice(2 * corners!);
    });
    expect(ok).toBe(false);
    expect(errors).toEqual([expect.stringMatching(/^core: what is made of the summary: /)]);
  });
});
