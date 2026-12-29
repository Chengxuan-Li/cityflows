// Prototype (not for main): the files of a street pack with something in them changed, some hundred times by
// a seed: whoever reads one (dev/globe/pack-file.ts) gives something, or says that it is none, and soon.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createRandom } from '../../src/geo/random';
import { built, changed, changedSummary, west } from './globe-pack-fixture';
import { layerFile, readLayer, readSummaryFile, summaryFile } from '../../dev/globe/pack-file';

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
const inherited = () =>
  [Object, Array, Function].flatMap((one) =>
    [one, one.prototype as object].map((has) => Reflect.ownKeys(has).length),
  );

/** Reads files that `make` changes, and gives how many were read and what was wrong with the others. */
async function fuzz(
  times: number,
  make: (turn: number) => Promise<{ file: Uint8Array<ArrayBuffer>; what: string }>,
  read: (file: Uint8Array<ArrayBuffer>) => Promise<unknown>,
  own: string,
) {
  const before = inherited();
  const faults: string[] = [];
  let given = 0;
  for (let i = 0; i < times; i++) {
    const { file, what } = await make(i);
    const started = performance.now();
    try {
      await read(file);
      given++;
    } catch (error) {
      const said = (error as Error).message;
      if (!said.startsWith(own)) faults.push(`${what}: ${said}`);
    }
    const took = performance.now() - started;
    if (took > LIMIT_MS) faults.push(`${what}: ${took.toFixed(0)} ms`);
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
  const file = await summaryFile(made.summary);
  const make = (turn: number) => {
    let what = '';
    const bad = changedSummary(file, (header) => {
      what = spoil(header as Json, turn);
      return header;
    });
    return Promise.resolve({ file: bad, what });
  };
  await fuzz(700, make, readSummaryFile, 'not a summary of a near detail: ');
});

it('a summary with other numbers is read, or is none', async () => {
  const file = await summaryFile(made.summary);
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
  await fuzz(700, make, readSummaryFile, 'not a summary of a near detail: ');
});
