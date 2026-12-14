import Flatbush from 'flatbush';
import type { CLane } from './types';

// Flatbush requires at least one item, even when an authored city has no roads.
class EmptyLaneSpatial extends Flatbush {
  constructor() {
    super(1);
    this.add(Infinity, Infinity, Infinity, Infinity);
    this.finish();
  }

  override search(): number[] {
    return [];
  }

  override collides(): boolean {
    return false;
  }

  override neighbors(): number[] {
    return [];
  }
}

export function buildLaneSpatial(lanes: CLane[]): Flatbush {
  const count = lanes.reduce((sum, lane) => sum + lane.polyline.length - 1, 0);
  if (count === 0) return new EmptyLaneSpatial();
  const index = new Flatbush(count);
  // Search results are segment ordinals in lane order, then polyline order.
  for (const { polyline } of lanes) {
    for (let i = 1; i < polyline.length; i++) {
      const a = polyline[i - 1]!;
      const b = polyline[i]!;
      index.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
    }
  }
  index.finish();
  return index;
}

// TASK-523: queries over a built Flatbush (4.7's packed arrays) that make no arrays per call. A
// walk-detail move of the full square asks some millions; `search` and `neighbors` each made their
// results (and `search` its queue), half a gigabyte a move. The trees here are the caller's own.

/** The end of the node starting at `node` (Flatbush's `upperBound`). */
function nodeEnd(tree: Flatbush, node: number): number {
  const bounds = tree._levelBounds;
  let i = 0,
    j = bounds.length - 1;
  while (i < j) {
    const m = (i + j) >> 1;
    if (bounds[m]! > node) j = m;
    else i = m + 1;
  }
  return Math.min(node + tree.nodeSize * 4, bounds[i]!);
}

const pending: number[] = [];

/** `tree.search(minX, minY, maxX, maxY)` into `out`, whose length becomes the count: the same
 * items (box edges count as meeting), in tree order, not `search`'s. */
export function searchInto(
  tree: Flatbush,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  out: number[],
): number {
  const boxes = tree._boxes,
    indices = tree._indices,
    items4 = tree.numItems * 4;
  let count = 0,
    top = 0;
  pending[top++] = boxes.length - 4;
  while (top > 0) {
    const node = pending[--top]!;
    const end = nodeEnd(tree, node),
      leaves = node < items4;
    for (let pos = node; pos < end; pos += 4) {
      if (maxX < boxes[pos]! || maxY < boxes[pos + 1]!) continue;
      if (minX > boxes[pos + 2]! || minY > boxes[pos + 3]!) continue;
      const child = indices[pos >> 2]! | 0;
      if (leaves) out[count++] = child;
      else pending[top++] = child;
    }
  }
  out.length = count;
  return count;
}

/** Best-first over `tree` from the point (`state[0]`, `state[1]`): `visit(i)` for each item
 * whose box lies within `state[2]` of it, read before each node (the caller's best distance, which
 * `visit` may lower). Every item that could match or beat the best is visited; which of them in
 * what order is the tree's, so a caller's best must not depend on the order (`prepareNearest`'s
 * ties go to the lowest index). */
export function nearestVisit(tree: Flatbush, state: Float64Array, visit: (i: number) => void) {
  const boxes = tree._boxes,
    indices = tree._indices,
    items4 = tree.numItems * 4,
    queue = tree._queue;
  const x = state[0]!,
    y = state[1]!;
  queue.clear();
  queue.push(boxes.length - 4, 0);
  while (queue.length > 0) {
    const away = state[2]!;
    if (queue.peekValue()! > away * away) break;
    const node = queue.pop()!;
    const end = nodeEnd(tree, node),
      leaves = node < items4;
    for (let pos = node; pos < end; pos += 4) {
      const dx = Math.max(boxes[pos]! - x, x - boxes[pos + 2]!, 0),
        dy = Math.max(boxes[pos + 1]! - y, y - boxes[pos + 3]!, 0);
      const gap = dx * dx + dy * dy,
        best = state[2]!;
      if (gap > best * best) continue;
      const child = indices[pos >> 2]! | 0;
      if (leaves) visit(child);
      else queue.push(child, gap);
    }
  }
  queue.clear();
}
