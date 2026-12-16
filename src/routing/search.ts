import { MinHeap } from './heap';

type Relax = (to: number, cost: number, via?: number) => void;

export function createPathSearch() {
  let costs = new Float64Array(0);
  let previous = new Int32Array(0);
  let edges = new Int32Array(0);
  // TASK-523 (sim speed): each node's bound is computed once a search (the guided search asks
  // it at each relax and each pop; a landmark bound reads 16 tables). A stamp marks this
  // search's entries, so nothing is cleared between searches.
  let bounds = new Float64Array(0);
  let boundStamps = new Uint32Array(0);
  let stamp = 0;
  // TASK-523 (sim speed): whether the last search left out an entry keyed at or above its limit.
  let pruned = false;
  const queue = new MinHeap();
  /** The A* form: entries are keyed by cost plus `estimate`; an entry whose key is no longer
   * its node's cost plus estimate is stale. A node may be expanded again if a cheaper cost
   * reaches it later (rounding), so the cost found is the least one.
   *
   * It returns the very path the plain search does, ties included. With positive edge costs the
   * plain search settles nodes in order of (cost, index), and a node keeps the first way in
   * that reaches its least cost; so among equal ways in, this one keeps the way from the node
   * with the lower (cost, index). Every such node lies on a least-cost path to the destination,
   * so its key is at most the destination's cost: the search goes on through the entries with
   * keys up to that cost before it reads the path back. */
  function guided(
    origin: number,
    destination: number,
    originCost: number,
    expand: (node: number, relax: Relax) => void,
    bound: (node: number) => number,
    limit: number,
  ) {
    if (stamp === 0xffffffff) {
      boundStamps.fill(0);
      stamp = 0;
    }
    const searchStamp = ++stamp;
    const estimate = (node: number) => {
      if (boundStamps[node] === searchStamp) return bounds[node]!;
      const value = bound(node);
      bounds[node] = value;
      boundStamps[node] = searchStamp;
      return value;
    };
    queue.push(origin, originCost + estimate(origin));
    let current = origin;
    let currentCost = originCost;
    const relax: Relax = (node, cost, via = -1) => {
      const total = currentCost + cost;
      const known = costs[node]!;
      if (total > known) return;
      if (total === known) {
        const before = previous[node]!;
        if (
          node !== origin &&
          (currentCost < costs[before]! || (currentCost === costs[before] && current < before))
        ) {
          previous[node] = current;
          edges[node] = via;
        }
        return;
      }
      costs[node] = total;
      previous[node] = current;
      edges[node] = via;
      // A road that cannot reach the destination (an endless bound) is never taken further, nor
      // one whose every way on costs at least the limit.
      const key = total + estimate(node);
      if (key === Infinity) return;
      if (key >= limit) pruned = true;
      else queue.push(node, key);
    };
    let found = false;
    for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
      if (found && queue.cost > costs[destination]!) break;
      const cost = costs[node]!;
      if (queue.cost !== cost + estimate(node)) continue;
      if (node === destination) {
        found = true;
        continue;
      }
      current = node;
      currentCost = cost;
      expand(node, relax);
    }
    if (!found) return null;
    const nodes = [destination];
    const via: number[] = [];
    for (let step = destination; step !== origin; step = previous[step]!) {
      via.push(edges[step]!);
      nodes.push(previous[step]!);
    }
    return { nodes: nodes.reverse(), via: via.reverse(), costS: costs[destination]! };
  }
  function shortestPath(
    nodeCount: number,
    origin: number,
    destination: number,
    originCost: number,
    expand: (node: number, relax: Relax) => void,
    /** TASK-523: a consistent lower bound on the cost from a node to `destination` (0 there):
     * the search pops by cost plus bound (A*) and finds a path of the same, least cost. */
    estimate?: (node: number) => number,
    /** Only a path costing less is wanted: entries keyed at or above it are left out, and a
     * search that finds none then says so (`pruned`). A path below it is the same as without. */
    limit = Infinity,
  ) {
    pruned = false;
    if (costs.length < nodeCount) {
      costs = new Float64Array(nodeCount);
      previous = new Int32Array(nodeCount);
      edges = new Int32Array(nodeCount);
      bounds = new Float64Array(nodeCount);
      boundStamps = new Uint32Array(nodeCount);
      stamp = 0;
    }
    costs.fill(Infinity, 0, nodeCount);
    queue.clear();
    costs[origin] = originCost;
    if (estimate) return guided(origin, destination, originCost, expand, estimate, limit);
    queue.push(origin, originCost);

    let current = origin;
    let currentCost = originCost;
    const relax: Relax = (node, cost, via = -1) => {
      const total = currentCost + cost;
      if (total >= costs[node]!) return;
      costs[node] = total;
      previous[node] = current;
      edges[node] = via;
      if (total >= limit) pruned = true;
      else queue.push(node, total);
    };

    for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
      const cost = queue.cost;
      if (cost !== costs[node]) continue;
      if (node === destination) {
        const nodes = [node];
        const via: number[] = [];
        for (let step = node; step !== origin; step = previous[step]!) {
          via.push(edges[step]!);
          nodes.push(previous[step]!);
        }
        return { nodes: nodes.reverse(), via: via.reverse(), costS: cost };
      }
      current = node;
      currentCost = cost;
      expand(node, relax);
    }
    return null;
  }
  /** Whether the last search left out entries at or above its limit. */
  shortestPath.pruned = () => pruned;
  return shortestPath;
}
