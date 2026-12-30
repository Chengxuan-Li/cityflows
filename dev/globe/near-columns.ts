// Prototype (not for main): records as columns of numbers and back, for the bytes of a summary
// (near-summary.ts). What a record has is said once, as a `Field`, which writes and reads it: all values of
// one name lie in one column. A list has a column of its lengths beside those of its entries.
//
// The reader takes the columns for a stranger's. Before a field makes anything it holds the number of
// values it is to give against the length of its column, and those are held against the bytes there are: so
// no more is made than was sent, but for what an object costs. That is up to a hundred times its bytes (an
// empty list has none but its length), so the objects are counted, and are no more than `MOST_THINGS`. Texts
// are looked up by their number.
import type { Vec2 } from '../../src/geo/vec2';
import {
  ANY_OTHER,
  MOST_LINES_M,
  MOST_SIZE,
  MOST_THINGS,
  MOST_WIDTH_M,
  type Most,
  type Within,
} from './near-limits';
import type { InJson, Is } from './near-shapes';

export function must(holds: boolean, what: string): asserts holds {
  if (!holds) throw new Error(`not a summary of a near detail: ${what}`);
}
const pastLimit = (what: string, n: number, most: number, unit: string) =>
  `${what} ${Math.ceil(n)}${unit}, of ${most}${unit} at most`;
/** For the bytes of a host: what is past a limit is no summary. */
export const refused: Within = (what, n, most, unit = '') => {
  must(n <= most, n > most ? pastLimit(what, n, most, unit) : what);
};
/** For those that this very job made: `past` says what is past which limit, each once, by the most of it. */
export function noted() {
  const found = new Map<string, { n: number; say: (n: number) => string }>();
  const within: Within = (what, n, most, unit = '') => {
    if (n <= most) return;
    // What is no number is a fault of the form, whoever made it.
    must(n > most, what);
    const key = `${what} ${most}${unit}`;
    const before = found.get(key)?.n ?? 0;
    if (n > before) found.set(key, { n, say: (n) => pastLimit(what, n, most, unit) });
  };
  return { within, past: () => [...found.values()].map(({ n, say }) => say(n)) };
}

const kinds = {
  ...{ f64: Float64Array, i32: Int32Array, u32: Uint32Array },
  ...{ i16: Int16Array, u8: Uint8Array },
};
type Kind = keyof typeof kinds;
type Numbers<K extends Kind = Kind> = InstanceType<(typeof kinds)[K]>;
/** A column as the header names it. */
export type Column = [name: string, kind: Kind, length: number];

const padded = (n: number) => Math.ceil(n / 8) * 8;
/** The furthest that a place may lie from the middle of its block, metres: a tile reads some 3,500 (units.ts
 * `MOST_M`). The generators go along lines step by step. */
export const MOST_PLACE = 1e5;
/** The most that a number may be: the ids of OpenStreetMap have some 1e10. */
const MOST = 2 ** 53;

export class ColumnWriter {
  private readonly columns = new Map<string, Numbers>();
  private readonly known = new Map<string, number>();
  get texts() {
    return [...this.known.keys()];
  }
  get told(): Column[] {
    return [...this.columns].map(([name, column]) => {
      const kind = (Object.keys(kinds) as Kind[]).find((kind) => column instanceof kinds[kind])!;
      return [name, kind, column.length];
    });
  }
  add(name: string, column: Float64Array | Int32Array | Uint32Array | Int16Array | Uint8Array) {
    if (this.columns.has(name)) throw new Error(`two columns are called ${name}`);
    this.columns.set(name, column as Numbers);
  }
  /** The number of a text. */
  text(text: string) {
    if (!this.known.has(text)) this.known.set(text, this.known.size);
    return this.known.get(text)!;
  }
  /** All columns, each from a multiple of eight bytes on. */
  bytes(): Uint8Array<ArrayBuffer> {
    const all = [...this.columns.values()];
    const bytes = new Uint8Array(all.reduce((sum, { byteLength }) => sum + padded(byteLength), 0));
    let at = 0;
    for (const { buffer, byteOffset, byteLength } of all) {
      bytes.set(new Uint8Array(buffer, byteOffset, byteLength), at);
      at += padded(byteLength);
    }
    return bytes;
  }
}

export class ColumnReader {
  private readonly columns = new Map<string, Numbers>();
  private things = 0;
  private metres = 0;
  /** What was read of each name so far. */
  private readonly had = new Map<string, { entries: number; metres: number }>();
  constructor(
    bytes: Uint8Array,
    told: readonly Column[],
    private readonly texts: readonly string[],
    private readonly limits: Record<string, Most>,
    /** What is done with what is past them. */
    readonly within: Within,
  ) {
    let at = 0;
    for (const [name, kind, length] of told) {
      must(Object.hasOwn(kinds, kind) && !this.columns.has(name), 'its columns');
      must(Number.isInteger(length) && length >= 0 && length <= bytes.length, 'its columns');
      const Kind = kinds[kind];
      const end = at + length * Kind.BYTES_PER_ELEMENT;
      must(end <= bytes.length, 'cut off');
      // A copy, which starts where such numbers may.
      this.columns.set(name, new Kind(bytes.slice(at, end).buffer));
      at += padded(end - at);
    }
    must(at === bytes.length, 'too long');
  }
  /** A column that is there, and has as many numbers as are asked for. Each is read once. */
  take<K extends Kind>(name: string, kind: K, length?: number): Numbers<K> {
    const column = this.columns.get(name);
    must(column instanceof kinds[kind], `without its ${name}`);
    must(length === undefined || column.length === length, `its ${name}`);
    this.columns.delete(name);
    return column as Numbers<K>;
  }
  /** To be asked before so many things more are made. */
  make(count: number) {
    this.things += count;
    this.within('its things:', this.things, MOST_THINGS);
  }
  private hadOf(name: string) {
    const had = this.had.get(name) ?? { entries: 0, metres: 0 };
    this.had.set(name, had);
    return had;
  }
  /** Whether what is in JSON under this name has names of its own. */
  isNamed(name: string) {
    return Object.hasOwn(this.limits, `${name}{}`);
  }
  private mostOf(name: string, other?: Most) {
    const most = Object.hasOwn(this.limits, name) ? this.limits[name] : other;
    // That is not the fault of the bytes.
    if (!most) throw new Error(`no limit for ${name}`);
    return most;
  }
  /** Holds lists of a name against how many entries they may have: to be asked before they are made. */
  entries(name: string, lengths: Iterable<number>, other?: Most) {
    const { all, one } = this.mostOf(name, other);
    const had = this.hadOf(name);
    for (const length of lengths) {
      this.within(`its ${name} of`, length, one);
      had.entries += length;
    }
    this.within(`its ${name}:`, had.entries, all);
  }
  /** Holds a line against how long it may be, and with all others of its name: a maker that goes along it
   * step by step is to come to its end, and to have room for what it sets there. */
  along(points: readonly Vec2[], name: string, other?: Most) {
    const { longM, allM } = this.mostOf(name, other);
    let m = 0;
    for (let i = 1; i < points.length; i++)
      m += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
    this.within(`its ${name} of`, m, longM, ' m');
    const had = this.hadOf(name);
    had.metres += m;
    this.within(`its ${name}:`, had.metres, allM, ' m');
    this.metres += m;
    this.within('its lines:', this.metres, MOST_LINES_M, ' m');
  }
  text(n: number) {
    must(n < this.texts.length, 'a text it does not have');
    return this.texts[n]!;
  }
  end() {
    must(!this.columns.size, 'more than it says');
  }
}

/** How some values of a kind are written, and as many read, under a name. */
export interface Field<T> {
  write(values: readonly T[], to: ColumnWriter, name: string): void;
  read(count: number, from: ColumnReader, name: string): T[];
}
export type ValueOf<F> = F extends Field<infer T> ? T : never;

const sumOf = (counts: Uint32Array) => counts.reduce((sum, count) => sum + count, 0);

const number = (most: number): Field<number> => ({
  write: (values, to, name) => to.add(name, Float64Array.from(values)),
  read(count, from, name) {
    const column = from.take(name, 'f64', count);
    must(
      column.every((n) => Math.abs(n) <= most),
      `its ${name}`,
    );
    return [...column];
  },
});
/** Metres, a level, or an angle. */
export const num = number(MOST_PLACE);
/** Metres across something. */
export const wide: Field<number> = {
  write: num.write,
  read(count, from, name) {
    const all = num.read(count, from, name);
    for (const n of all) from.within(`its ${name} of`, Math.abs(n), MOST_WIDTH_M, ' m');
    return all;
  },
};
/** How many levels something is over the ground, or under it. */
export const level: Field<number> = {
  write: num.write,
  read(count, from, name) {
    const all = num.read(count, from, name);
    for (const n of all) from.within(`its ${name} of`, Math.abs(n), MOST_SIZE.layer!);
    return all;
  },
};
/** An id of OpenStreetMap. */
export const mapId = number(MOST);
/** A whole number from nothing on. */
export const whole: Field<number> = {
  write: (values, to, name) => to.add(name, Uint32Array.from(values)),
  read: (count, from, name) => [...from.take(name, 'u32', count)],
};
export const flag: Field<boolean> = {
  write: (values, to, name) => to.add(name, Uint8Array.from(values, Number)),
  read: (count, from, name) => Array.from(from.take(name, 'u8', count), (n) => n === 1),
};
export const text: Field<string> = {
  write: (values, to, name) =>
    to.add(
      name,
      Uint32Array.from(values, (value) => to.text(value)),
    ),
  read: (count, from, name) =>
    Array.from(from.take(name, 'u32', count), (n: number) => from.text(n)),
};
export const place: Field<Vec2> = {
  write(values, to, name) {
    const points = new Float64Array(2 * values.length);
    values.forEach(({ x, y }, i) => points.set([x, y], 2 * i));
    to.add(name, points);
  },
  read(count, from, name) {
    const points = from.take(name, 'f64', 2 * count);
    from.make(count);
    must(
      points.every((n) => Math.abs(n) <= MOST_PLACE),
      `its ${name}`,
    );
    return Array.from({ length: count }, (_, i) => ({ x: points[2 * i]!, y: points[2 * i + 1]! }));
  },
};

export const list = <T>(of: Field<T>): Field<T[]> => ({
  write(values, to, name) {
    to.add(
      `${name}#`,
      Uint32Array.from(values, ({ length }) => length),
    );
    of.write(values.flat(), to, `${name}[]`);
  },
  read(count, from, name) {
    const lengths = from.take(`${name}#`, 'u32', count);
    from.entries(name, lengths);
    from.make(count);
    const all = of.read(sumOf(lengths), from, `${name}[]`);
    let at = 0;
    return Array.from(lengths, (length: number) => all.slice(at, (at += length)));
  },
});
const places = list(place);
export const line: Field<Vec2[]> = {
  write: (values, to, name) => places.write(values, to, name),
  read(count, from, name) {
    const lines = places.read(count, from, name);
    for (const points of lines) from.along(points, name);
    return lines;
  },
};

/** So many whole steps are a metre where a place needs no more. */
const STEPS = 100;
export const toStep = (m: number) => Math.round(m * STEPS) / STEPS + 0;
/** A line, which is short if all its places are whole centimetres: each as its steps from the one before it,
 * the first from the middle of the block. Any other is written as it is. */
export const outline: Field<Vec2[]> = {
  write(values, to, name) {
    const isShort = values.map((points) =>
      points.every(({ x, y }) => x === toStep(x) && y === toStep(y)),
    );
    to.add(`${name}~`, Uint8Array.from(isShort, Number));
    const some = values.filter((_, i) => isShort[i]);
    line.write(
      values.filter((_, i) => !isShort[i]),
      to,
      name,
    );
    to.add(
      `${name}~#`,
      Uint32Array.from(some, ({ length }) => length),
    );
    for (const axis of ['x', 'y'] as const) {
      const steps = some.flatMap((points) =>
        points.map((p, i) => {
          const before = i ? points[i - 1]![axis] : 0;
          return Math.round(p[axis] * STEPS) - Math.round(before * STEPS);
        }),
      );
      to.add(`${name}~${axis}`, Int32Array.from(steps));
    }
  },
  read(count, from, name) {
    const isShort = from.take(`${name}~`, 'u8', count);
    const short = isShort.filter((n) => n === 1).length;
    const others = line.read(count - short, from, name);
    const lengths = from.take(`${name}~#`, 'u32', short);
    from.entries(name, lengths);
    const all = sumOf(lengths);
    const xs = from.take(`${name}~x`, 'i32', all),
      ys = from.take(`${name}~y`, 'i32', all);
    from.make(short + all);
    const most = MOST_PLACE * STEPS;
    let [at, some, other] = [0, 0, 0];
    return Array.from(isShort, (n: number) => {
      if (n !== 1) return others[other++]!;
      let [x, y] = [0, 0];
      const points = Array.from({ length: lengths[some++]! }, () => {
        x += xs[at]!;
        y += ys[at++]!;
        must(Math.abs(x) <= most && Math.abs(y) <= most, `its ${name}`);
        return { x: x / STEPS, y: y / STEPS };
      });
      from.along(points, name);
      return points;
    });
  },
};

/** Metres that stay in a column of their own. */
export const numbers: Field<Float64Array> = {
  write(values, to, name) {
    to.add(
      `${name}#`,
      Uint32Array.from(values, ({ length }) => length),
    );
    const all = new Float64Array(values.reduce((sum, { length }) => sum + length, 0));
    let at = 0;
    for (const some of values) {
      all.set(some, at);
      at += some.length;
    }
    to.add(name, all);
  },
  read(count, from, name) {
    const lengths = from.take(`${name}#`, 'u32', count);
    from.entries(name, lengths);
    const all = from.take(name, 'f64', sumOf(lengths));
    // A column of its own is as much as some lists.
    from.make(4 * count);
    must(
      all.every((n) => Math.abs(n) <= MOST_PLACE),
      `its ${name}`,
    );
    let at = 0;
    return Array.from(lengths, (length: number) => all.slice(at, (at += length)));
  },
};

/** One that may be missing. */
export const maybe = <T>(of: Field<T>): Field<T | undefined> => ({
  write(values, to, name) {
    to.add(
      `${name}?`,
      Uint8Array.from(values, (value) => Number(value !== undefined)),
    );
    of.write(
      values.filter((value) => value !== undefined),
      to,
      name,
    );
  },
  read(count, from, name) {
    const there = from.take(`${name}?`, 'u8', count);
    const some = of.read(there.filter((n) => n === 1).length, from, name);
    let at = 0;
    return Array.from(there, (n: number) => (n === 1 ? some[at++] : undefined));
  },
});

type Optional<T> = { [K in keyof T as undefined extends T[K] ? K : never]?: T[K] };
type Needed<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] };
type RecordOf<S> = Needed<{ [K in keyof S]: ValueOf<S[K]> }> &
  Optional<{ [K in keyof S]: ValueOf<S[K]> }>;

/** What is said by names. One that is missing is not in the record. */
export function record<S extends Record<string, Field<unknown>>>(shape: S): Field<RecordOf<S>> {
  const fields = Object.entries(shape);
  return {
    write(values, to, name) {
      for (const [key, field] of fields)
        field.write(
          values.map((value) => (value as Record<string, unknown>)[key]),
          to,
          name ? `${name}.${key}` : key,
        );
    },
    read(count, from, name) {
      const columns = fields.map(
        ([key, field]) => [key, field.read(count, from, name ? `${name}.${key}` : key)] as const,
      );
      from.make(count);
      return Array.from({ length: count }, (_, i) => {
        const made: Record<string, unknown> = {};
        for (const [key, column] of columns) if (column[i] !== undefined) made[key] = column[i];
        return made as RecordOf<S>;
      });
    },
  };
}

/** So many things within one another has no value that is sent. */
const DEEPEST = 16;
/** How many values what was JSON has in it. Without end if one is a number that a generator would never
 * come to the end of. What each is to be at all is held by its name (near-shapes.ts). */
export function valuesIn(value: unknown, name = '', depth = 0): number {
  if (typeof value === 'number')
    return Math.abs(value) <= (/^[xy]$/.test(name) ? MOST_PLACE : MOST) ? 1 : Infinity;
  if (typeof value !== 'object' || value === null) return 1;
  if (depth >= DEEPEST) return Infinity;
  let count = 1;
  if (Array.isArray(value)) for (const item of value) count += valuesIn(item, name, depth + 1);
  else for (const [key, item] of Object.entries(value)) count += valuesIn(item, key, depth + 1);
  return count;
}
const isPlace = (value: unknown): value is Vec2 => {
  const { x, y } = (value ?? {}) as Partial<Vec2>;
  return typeof x === 'number' && typeof y === 'number';
};
/** Holds the numbers, lists and lines of what was JSON, as those of the columns are: a number by the last
 * name that it is under, and so are those of a list. A piece of a line is one from a place to a place. */
export function hold(value: unknown, name: string, from: ColumnReader, last = '') {
  if (typeof value === 'number') {
    const unit = last.endsWith('M') ? ' m' : '';
    const most = Object.hasOwn(MOST_SIZE, last) ? MOST_SIZE[last] : unit && MOST_PLACE;
    if (most) from.within(`its ${name} of`, Math.abs(value), most, unit);
  }
  if (typeof value !== 'object' || value === null) return;
  if (Array.isArray(value)) {
    from.entries(name, [value.length], ANY_OTHER);
    from.along(value.filter(isPlace), name, ANY_OTHER);
    for (const item of value as unknown[]) {
      const { from: start, to: end } = (item ?? {}) as { from?: unknown; to?: unknown };
      if (isPlace(start) && isPlace(end)) from.along([start, end], name, ANY_OTHER);
      hold(item, `${name}[]`, from, last);
    }
    return;
  }
  const isNamed = from.isNamed(name);
  if (isNamed) from.entries(`${name}{}`, [Object.keys(value).length]);
  for (const [key, item] of Object.entries(value))
    if (isNamed) hold(item, `${name}{}`, from);
    else hold(item, `${name}.${key}`, from, key);
}
/** A value as JSON, which gives back the same numbers, and is what `is` says. All of a name have `most` bytes
 * together. */
export const json = <T extends object>(most: number, is: Is<InJson<T>>): Field<T> => ({
  write(values, to, name) {
    const texts = values.map((value) => new TextEncoder().encode(JSON.stringify(value)));
    to.add(
      `${name}#`,
      Uint32Array.from(texts, ({ length }) => length),
    );
    const all = new Uint8Array(texts.reduce((sum, { length }) => sum + length, 0));
    let at = 0;
    for (const text of texts) {
      all.set(text, at);
      at += text.length;
    }
    to.add(name, all);
  },
  read(count, from, name) {
    const lengths = from.take(`${name}#`, 'u32', count);
    const all = from.take(name, 'u8', sumOf(lengths));
    from.within(`its ${name} of`, all.length, most, ' bytes');
    let at = 0;
    return Array.from(lengths, (length: number) => {
      const value = parsed(all.subarray(at, (at += length)));
      const count = valuesIn(value);
      must(count < Infinity, `its ${name}`);
      const wrong = is(value);
      must(wrong === undefined, `its ${name}${wrong}`);
      from.make(count);
      hold(value, name, from);
      return value as T;
    });
  },
});
/** What JSON says; nothing if it is none. */
export function parsed(text: Uint8Array | string): unknown {
  try {
    return JSON.parse(typeof text === 'string' ? text : new TextDecoder().decode(text));
  } catch {
    return undefined;
  }
}
