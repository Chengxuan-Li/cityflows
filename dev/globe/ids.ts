// Prototype (not for main): which object each stretch of a merged mesh was made from. The
// generators say it as ranges (`SourceRange`, src/render3d/context.ts); here they are a table that
// travels with the mesh and is looked up both ways. No DOM, no three.js.
import type { SourceRange } from '../../src/render3d/context';

export interface IdTable {
  /** What the ranges count: a mesh's vertices, or an instanced mesh's instances. */
  unit: 'vertex' | 'instance';
  /** Source refs (`refOf`, overture.ts), each once; the meshes of one tile may share the list. */
  refs: readonly string[];
  /** Three numbers a range, in order of `start`: the place of its ref in `refs` (`NO_REF` where no
   * one object made it), `start` and `count`. */
  ranges: Uint32Array;
}

/** In place of a ref's number: made from no object that has a ref. */
export const NO_REF = 0xffffffff;

/** Refs numbered as they come. */
export class RefList {
  readonly list: string[] = [];
  private readonly places = new Map<string, number>();
  place(ref: string) {
    let place = this.places.get(ref);
    if (place === undefined) {
      place = this.list.push(ref) - 1;
      this.places.set(ref, place);
    }
    return place;
  }
}

/** A generator's ranges as a table; its refs join `refs`. */
export function tableOf(
  sources: readonly SourceRange[],
  unit: IdTable['unit'],
  refs: RefList,
): IdTable {
  const ranges = new Uint32Array(sources.length * 3);
  sources.forEach(({ ref, start, count }, i) =>
    ranges.set([ref === undefined ? NO_REF : refs.place(ref), start, count], i * 3),
  );
  return { unit, refs: refs.list, ranges };
}

const rangeAt = ({ refs, ranges }: IdTable, i: number): SourceRange => {
  const ref = refs[ranges[i * 3]!];
  return {
    ...(ref !== undefined && { ref }),
    start: ranges[i * 3 + 1]!,
    count: ranges[i * 3 + 2]!,
  };
};

/** Every range, in order. */
export const rangesOf = (table: IdTable): SourceRange[] =>
  Array.from({ length: table.ranges.length / 3 }, (_, i) => rangeAt(table, i));

/** The ranges of one object, in order: often several (a building's walls and its plinth lie apart),
 * none where the mesh holds nothing of it. */
export function rangeOf(table: IdTable, ref: string): SourceRange[] {
  const place = table.refs.indexOf(ref);
  const found: SourceRange[] = [];
  if (place >= 0)
    for (let i = 0; i * 3 < table.ranges.length; i++)
      if (table.ranges[i * 3] === place) found.push(rangeAt(table, i));
  return found;
}

/** The ref of the object that made a vertex (or an instance). Of the page only `refOfHit` asks it. */
export function refAt(table: IdTable, index: number): string | undefined {
  const { ranges } = table;
  // The last range that starts at or before `index`.
  let low = 0,
    high = ranges.length / 3;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[middle * 3 + 1]! <= index) low = middle + 1;
    else high = middle;
  }
  const at = (low - 1) * 3;
  if (at < 0 || index >= ranges[at + 1]! + ranges[at + 2]!) return undefined;
  return table.refs[ranges[at]!];
}

/** What is wrong with a table over `total` vertices (or instances), or undefined: its ranges must
 * be in order, apart, and leave nothing out. Only tests call it. */
export function tableProblem(table: IdTable, total: number): string | undefined {
  let end = 0;
  for (const [i, { start, count }] of rangesOf(table).entries()) {
    if (!count) return `range ${i} is empty`;
    if (start > end) return `a gap before range ${i}: ${end} to ${start}`;
    if (start < end) return `range ${i} overlaps the one before it: ${start}, before ${end}`;
    end = start + count;
  }
  return end === total ? undefined : `the ranges end at ${end} of ${total}`;
}

/** What this file reads of a three.js object. */
interface Drawn {
  userData: Record<string, unknown>;
  geometry?: { index: { getX(i: number): number } | null };
}

export const setIds = (object: Drawn, table: IdTable) => {
  object.userData.ids = table;
};

/** The table of a mesh, if it has one. */
export const idsOf = (object: Drawn) => object.userData.ids as IdTable | undefined;

/** The ref of the object a mesh was hit on: a three.js `Intersection`, or a face, a vertex or an
 * instance found some other way. Only tests call it: the page picks by its own boxes. */
export function refOfHit(
  object: Drawn,
  hit: { faceIndex?: number | null; vertex?: number; instanceId?: number },
): string | undefined {
  const table = idsOf(object);
  if (!table) return undefined;
  let at = hit.instanceId;
  if (table.unit === 'vertex') {
    at = hit.vertex;
    if (at === undefined && typeof hit.faceIndex === 'number') {
      const index = object.geometry?.index;
      // An index that is let go of once the GPU has it tells nothing.
      at = index ? index.getX(hit.faceIndex * 3) : hit.faceIndex * 3;
    }
  }
  return at === undefined ? undefined : refAt(table, at);
}
