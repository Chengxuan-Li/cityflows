import {
  cumulativeLengths,
  distance,
  headingAtDistance,
  nearestOnPolyline,
  offsetPolyline,
  pointAtDistance,
  polylineLength,
  trimPolyline,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { WalkGraph } from './walk';
import type { City } from '../schema';

/** TASK-523: the key of a node-snapping bucket (20 cells a metre, by layer): a number for any
 * place within 100 km of the origin and an ordinary layer, else a string, as before. A number
 * key spares building a string for each of a lookup's nine cells. */
export function bucketKey(x: number, y: number, layer: number): number | string {
  return Math.abs(x) < 2 ** 21 &&
    Math.abs(y) < 2 ** 21 &&
    Number.isInteger(layer) &&
    Math.abs(layer) < 16
    ? ((x + 2 ** 21) * 2 ** 22 + (y + 2 ** 21)) * 32 + (layer + 16)
    : `${x}:${y}:${layer}`;
}

/** Cover a separate sidewalk only where a mapped parallel path actually exists. Four-metre
 * samples leave each generated run close enough for the ordinary endpoint join. */
export function uncoveredCurb(line: Vec2[], covered: (p: Vec2, heading: number) => boolean) {
  const lengths = cumulativeLengths(line),
    length = lengths.at(-1)!;
  const steps = Math.ceil(length / 4),
    runs: Vec2[][] = [];
  let start: number | undefined;
  for (let i = 0; i <= steps; i++) {
    const at = (i * length) / steps;
    const middle = ((i + 0.5) * length) / steps;
    const missing =
      i < steps &&
      ![at, middle, ((i + 1) * length) / steps].every((s) =>
        covered(pointAtDistance(line, lengths, s), headingAtDistance(line, lengths, s)),
      );
    if (missing && start === undefined) start = at;
    if (!missing && start !== undefined) {
      runs.push(trimPolyline(line, start, length - at));
      start = undefined;
    }
  }
  return runs;
}

/** TASK-523: by record, its values in id order, and how many it had (one added since sorts again). */
const sorted = new WeakMap<object, { count: number; values: unknown[] }>();
function byId<T extends { id: string }>(record: Record<string, T>, keep: (value: T) => boolean) {
  const count = Object.keys(record).length;
  let entry = sorted.get(record);
  if (entry?.count !== count) {
    const values = Object.values(record)
      .filter(keep)
      .sort((a, b) => a.id.localeCompare(b.id));
    sorted.set(record, (entry = { count, values }));
  }
  return entry.values as T[];
}

/** TASK-523: a city's mapped walk nodes in id order, sorted once a source (each move of the walk
 * detail allocates them in this order, twice for its roots and once for its graph). */
export function sourceWalkNodes(source: City) {
  return source.walk ? byId(source.walk.nodes, () => true) : [];
}

/** TASK-523: a city's mapped walk links of 1 cm or more in id order, sorted once a source. */
export function sourceWalkLinks(source: City) {
  return source.walk ? byId(source.walk.links, (l) => polylineLength(l.line) >= 0.01) : [];
}

/** `walkRootsSteps` at once. */
export function walkRoots(...args: Parameters<typeof walkRootsSteps>) {
  const steps = walkRootsSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Connectivity before access attachment, without allocating split link geometry. TASK-523: in
 * steps (`compileWalkSteps`), a few hundred links each. */
export function* walkRootsSteps(
  source: City,
  links: readonly {
    id: string;
    line: Vec2[];
    layer: number;
    cuts: number[];
    sourceEnds?: [string, string];
    endpointLayers?: [number, number];
  }[],
): Generator<
  'roots',
  { root: (id: string) => number; unite: (a: string, b: string) => void },
  void
> {
  const indices = new Map(links.map((l, i) => [l.id, i]));
  const parent = links.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  type Representative = { pos: Vec2; link?: number };
  const buckets = new Map<number | string, Representative[]>();
  const nodeAt = (pos: Vec2, layer: number): Representative => {
    const x = Math.floor(pos.x * 20),
      y = Math.floor(pos.y * 20);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const other of buckets.get(bucketKey(x + dx, y + dy, layer)) ?? [])
          if (distance(pos, other.pos) < 0.05) return other;
    const node = { pos },
      key = bucketKey(x, y, layer),
      list = buckets.get(key) ?? [];
    list.push(node);
    buckets.set(key, list);
    return node;
  };
  // Match materializeWalk: mapped nodes are allocated first, in source ID order.
  const sourceNodes = new Map<string, Representative>();
  for (const [i, n] of sourceWalkNodes(source).entries()) {
    if ((i & 4095) === 0) yield 'roots';
    sourceNodes.set(n.id, nodeAt(n.pos, n.layer));
  }
  for (const [i, l] of links.entries()) {
    if ((i & 255) === 0) yield 'roots';
    const lengths = cumulativeLengths(l.line),
      length = lengths.at(-1)!;
    const cuts = l.cuts
      .toSorted((a, b) => a - b)
      .filter((s, i, all) => i === 0 || s - all[i - 1]! > 0.05);
    for (const s of cuts) {
      const end = s < 0.05 ? 0 : length - s < 0.05 ? 1 : undefined;
      const node =
        end !== undefined && l.sourceEnds
          ? sourceNodes.get(l.sourceEnds[end]!)!
          : nodeAt(
              pointAtDistance(l.line, lengths, s),
              end === undefined ? l.layer : (l.endpointLayers?.[end] ?? l.layer),
            );
      if (node.link === undefined) node.link = i;
      else parent[find(i)] = find(node.link);
    }
  }
  const root = (id: string) => find(indices.get(id)!);
  return {
    root,
    unite: (a: string, b: string) => {
      parent[root(a)] = root(b);
    },
  };
}

export function walkComponents(
  graph: WalkGraph,
  include: (link: WalkGraph['links'][number]) => boolean = () => true,
) {
  const labels = new Int32Array(graph.nodes.length).fill(-1),
    sizes: number[] = [];
  for (const node of graph.nodes) {
    if (labels[node.idx] !== -1) continue;
    const component = sizes.length,
      queue = [node.idx];
    labels[node.idx] = component;
    for (const n of queue)
      for (const i of graph.nodes[n]!.links) {
        const l = graph.links[i]!,
          next = l.from === n ? l.to : l.from;
        if (!include(l)) continue;
        if (labels[next] !== -1) continue;
        labels[next] = component;
        queue.push(next);
      }
    sizes.push(queue.length);
  }
  return { labels, sizes, core: sizes.indexOf(sizes.reduce((a, b) => Math.max(a, b), 0)) };
}

/** Follow the outside of the existing junction curb, including driveway mouths and caps.
 * Reject the arc that crosses an ordinary street arm; that arm needs a real crossing. */
export function curbJoin(
  outline: Vec2[],
  from: Vec2,
  to: Vec2,
  clear: (a: Vec2, b: Vec2) => boolean,
): Vec2[] | undefined {
  if (distance(from, to) < 0.05) return;
  if (!outline.length) return clear(from, to) ? [from, to] : undefined;
  const ring = outline.slice(0, -1);
  const area = ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return sum + p.x * q.y - q.x * p.y;
  }, 0);
  const padded = [ring.at(-1)!, ...ring, ring[0]!, ring[1]!];
  const edge = offsetPolyline(padded, area > 0 ? -1 : 1).slice(1, -1);
  const lengths = cumulativeLengths(edge),
    length = lengths.at(-1)!;
  const a = nearestOnPolyline(edge, from),
    b = nearestOnPolyline(edge, to);
  const low = Math.min(a.along, b.along),
    high = Math.max(a.along, b.along);
  const direct = trimPolyline(edge, low, length - high);
  const around = [...trimPolyline(edge, high, 0), ...trimPolyline(edge, 0, length - low)];
  if (a.along > b.along) direct.reverse();
  else around.reverse();
  return [direct, around]
    .map((line) => [from, ...line, to])
    .filter(
      (line) => polylineLength(line) <= 40 && line.every((p, i) => !i || clear(line[i - 1]!, p)),
    )
    .sort((a, b) => polylineLength(a) - polylineLength(b))[0];
}
