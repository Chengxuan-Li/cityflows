import type { Random } from '../../geo/random';
import {
  add,
  boxOf,
  centroid,
  dist,
  inside,
  left,
  pointSegment,
  ringSegment,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { ROLES } from './network';
import type { Context, Green, GreeneryForm, Layout, StreetRole } from './types';

/**
 * TASK-556: greenery, one generator per form, simple in phase 1: park blocks, the yards perimeter
 * blocks leave inside (a garden, or a grass courtyard), trees along the streets in the sidewalk
 * zone, trees in back yards, trees on a square. Phase 2 deepens them (docs/tasks/TASK-556.md).
 */
export const GREENERY: Record<GreeneryForm, (ctx: Context, layout: Layout) => Green[]> = {
  park: parks,
  garden: (_ctx, layout) => yards(layout, [['leisure', 'garden']], 'garden'),
  courtyard: (_ctx, layout) => yards(layout, [['landuse', 'grass']], 'courtyard'),
  'street-trees': streetTrees,
  'yard-trees': yardTrees,
  square: squareTrees,
};

const TREE: [string, string][] = [['natural', 'tree']];
/** Streets whose sidewalks are lined with trees. */
const LINED: StreetRole[] = ['arterial', 'collector', 'local', 'cul-de-sac'];

function parks(_ctx: Context, layout: Layout): Green[] {
  return layout.blocks
    .filter((b) => b.use === 'park' && b.lot)
    .map((b) => ({ form: 'park', ring: b.lot!, block: b.id, tags: [['leisure', 'park']] }));
}

function yards(layout: Layout, tags: [string, string][], form: GreeneryForm): Green[] {
  const out: Green[] = [];
  for (const [i, yard] of layout.yards.entries())
    if (yard && signedArea(yard) >= 60) out.push({ form, ring: yard, block: i, tags });
  return out;
}

/** Trees `treeSpacing` apart in the sidewalk zone of every lined street, clear of junctions,
 * of every other street's carriageway and of the lots. */
function streetTrees(ctx: Context, layout: Layout): Green[] {
  const { points, streets } = layout.network;
  const spacing = ctx.params.treeSpacing ?? 12;
  const degree = new Map<number, number>();
  for (const s of streets)
    for (const [k, id] of s.nodes.entries()) {
      const ends = k === 0 || k === s.nodes.length - 1 ? 1 : 2;
      degree.set(id, (degree.get(id) ?? 0) + ends);
    }
  const junctions = [...degree].filter(([, d]) => d !== 2).map(([id]) => points[id]!);
  const segments = streets.flatMap((s) =>
    s.nodes.slice(1).map((id, k) => ({ a: points[s.nodes[k]!]!, b: points[id]!, role: s.role })),
  );
  const lots = layout.blocks.flatMap((b) => (b.lot ? [b.lot] : []));
  const half = ctx.sizeM / 2;
  const trees: Point[] = [];
  for (const s of streets) {
    if (!LINED.includes(s.role) || s.stub) continue;
    const offset = ROLES[s.role].clearance - 1.5;
    const line = s.nodes.map((id) => points[id]!);
    let carry = spacing / 2;
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1]!,
        b = line[k]!;
      const l = dist(a, b);
      const u = unit(sub(b, a)),
        n = left(u);
      for (let t = carry; t < l; t += spacing) {
        const p = add(a, u, t);
        for (const side of [1, -1]) {
          const q = add(p, n, side * offset);
          if (Math.abs(q.x) > half || Math.abs(q.y) > half) continue;
          if (junctions.some((j) => dist(j, q) < offset + 10)) continue;
          if (segments.some((g) => pointSegment(q, g.a, g.b) < ROLES[g.role].clearance - 2.5))
            continue;
          if (lots.some((lot) => inside(q, lot))) continue;
          trees.push(q);
        }
      }
      carry = spacing - ((l - carry) % spacing);
    }
  }
  return trees.length ? [{ form: 'street-trees', points: trees, block: -1, tags: TREE }] : [];
}

/** One to three trees in each detached house's yard, clear of its buildings and plot line. */
function yardTrees(ctx: Context, layout: Layout): Green[] {
  const random = ctx.random('yard-trees');
  const byPlot = new Map<number, Point[][]>();
  for (const b of layout.buildings)
    if (!b.attached || b.role === 'garage')
      byPlot.set(b.plot, [...(byPlot.get(b.plot) ?? []), b.ring]);
  const trees: Point[] = [];
  for (const plot of layout.plots) {
    const own = byPlot.get(plot.id);
    if (!own || !own.some((r) => r.length)) continue;
    const want = 1 + Math.floor(random.next() * 3);
    const placed: Point[] = [];
    const box = boxOf(plot.ring);
    for (let attempt = 0; attempt < 20 && placed.length < want; attempt++) {
      const p = {
        x: random.uniform(box.minX, box.maxX),
        y: random.uniform(box.minY, box.maxY),
      };
      if (!inside(p, plot.ring)) continue;
      if (ringSegmentPoint(plot.ring, p) < 2) continue;
      if (own.some((r) => inside(p, r) || ringSegmentPoint(r, p) < 3.5)) continue;
      if (placed.some((q) => dist(p, q) < 5)) continue;
      placed.push(p);
    }
    trees.push(...placed);
  }
  return trees.length ? [{ form: 'yard-trees', points: trees, block: -1, tags: TREE }] : [];
}

const ringSegmentPoint = (ring: Point[], p: Point) => ringSegment(ring, p, p);

/** A few trees round the middle of each square. */
function squareTrees(ctx: Context, layout: Layout): Green[] {
  const out: Green[] = [];
  for (const block of layout.blocks) {
    if (block.use !== 'square' || !block.lot) continue;
    const random: Random = ctx.random(`square:${block.id}`);
    const c = centroid(block.lot);
    const reach = Math.sqrt(signedArea(block.lot)) * 0.3;
    const trees: Point[] = [];
    for (let attempt = 0; attempt < 40 && trees.length < 5; attempt++) {
      const p = {
        x: c.x + random.uniform(-reach, reach),
        y: c.y + random.uniform(-reach, reach),
      };
      if (!inside(p, block.lot) || ringSegmentPoint(block.lot, p) < 4) continue;
      if (trees.some((q) => dist(p, q) < 8)) continue;
      trees.push(p);
    }
    if (trees.length) out.push({ form: 'square', points: trees, block: block.id, tags: TREE });
  }
  return out;
}
