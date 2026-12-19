import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { compile } from '../../src/network';
import { freeFlowLinkCosts } from '../../src/routing';
import { createGraphCache } from '../../src/routing/graph';
import { createLandmarks } from '../../src/routing/landmarks';

/** TASK-523: the landmarks' bound never exceeds the least cost to the target and falls by no
 * more than an edge's cost along any edge (consistent), with and without landmarks. */
test('landmark bounds are admissible and consistent on the grid', () => {
  const result = compile(grid5x5());
  if (!result.ok) throw new Error('compile');
  const { compiled } = result;
  const graph = createGraphCache()(compiled, 'car');
  const costs = freeFlowLinkCosts(compiled);
  const times = costs.roadTravelTimeS;
  const { edgeStart, edgeTo, edgePenalty } = graph;
  const count = compiled.roads.length;
  const least = 0.9;
  // The least cost from every road to `target`, each edge at its cheapest weight times `least`.
  const exact = (target: number) => {
    const cost = new Float64Array(count).fill(Infinity);
    cost[target] = 0;
    for (let changed = true; changed;) {
      changed = false;
      for (let r = 0; r < count; r++)
        for (let e = edgeStart[r]!; e < edgeStart[r + 1]!; e++) {
          const total = (times[edgeTo[e]!]! + edgePenalty[e]!) * least + cost[edgeTo[e]!]!;
          if (total < cost[r]!) [cost[r], changed] = [total, true];
        }
    }
    return cost;
  };
  for (const withLandmarks of [false, true]) {
    const bounds = createLandmarks();
    // The landmarks are worked out once the same costs have been asked for 16 times.
    if (withLandmarks) for (let i = 0; i < 16; i++) bounds(compiled, graph, costs, times, 0, least);
    let finite = 0;
    for (let target = 0; target < count; target++) {
      const estimate = bounds(compiled, graph, costs, times, target, least)!;
      expect(estimate).toBeDefined();
      const cost = exact(target);
      expect(estimate(target)).toBe(0);
      for (let r = 0; r < count; r++) {
        const h = estimate(r);
        if (cost[r] === Infinity) continue;
        expect(h).toBeLessThanOrEqual(cost[r]!);
        if (h > 0) finite++;
        for (let e = edgeStart[r]!; e < edgeStart[r + 1]!; e++) {
          const step = (times[edgeTo[e]!]! + edgePenalty[e]!) * least;
          expect(h).toBeLessThanOrEqual(step + estimate(edgeTo[e]!) + 1e-9);
        }
      }
    }
    expect(finite).toBeGreaterThan(count);
  }
});
