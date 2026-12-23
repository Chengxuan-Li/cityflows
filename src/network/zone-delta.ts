import type { CompiledCity } from './types';

/**
 * TASK-523: the circulation core of `circulationCore` for an access zone, found from the core
 * without the zone's roads instead of afresh. A zone adds a few restricted lanes (X) to the lanes
 * every car may use (the base); Lübeck's region has thousands of zones (driveways, private
 * estates), and a fresh strongly-connected-components pass over its whole network per zone cost
 * most of the import's parking work. Only components on a cycle through X change: every vertex on
 * such a cycle is in X, in the base's largest component (K0), or reached from X (forward or
 * backward) without passing K0. Those are found by a search that stops at K0, and their
 * components by Tarjan's algorithm on that small graph with K0 drawn as one vertex. Whether a
 * component reaches a map exit and is fed by a map entry grows the same way, from X outward.
 *
 * `delta` returns the zone's allowed lanes and the lanes its core adds to the base's; when the
 * zone's core would lose a base core lane (a new largest component elsewhere), `shrunk` is set and
 * the caller computes that zone from scratch. Its `allowed` and `core` are arrays of every lane,
 * kept from call to call and put back to the base's at the next (a zone touches few lanes, and a
 * fresh array of every lane per zone made the A2 region's thousands of zones quadratic): read them
 * before calling `delta` again.
 */
export function zoneCoreDelta(
  city: CompiledCity,
  outgoing: number[][],
  incoming: number[][],
  baseAllowed: Uint8Array,
) {
  const n = city.lanes.length;
  const sideOf: number[][] = city.lanes.map(() => []);
  for (const lane of city.lanes) {
    if (lane.left !== -1) sideOf[lane.left]!.push(lane.idx);
    if (lane.right !== -1) sideOf[lane.right]!.push(lane.idx);
  }

  // Base components (iterative Kosaraju, as `circulationCore`).
  const comp = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  {
    const seen = new Uint8Array(n),
      order: number[] = [];
    for (let start = 0; start < n; start++) {
      if (!baseAllowed[start] || seen[start]) continue;
      const stack = [start];
      while (stack.length) {
        const at = stack.pop()!;
        if (at < 0) {
          order.push(~at);
          continue;
        }
        if (seen[at]) continue;
        seen[at] = 1;
        stack.push(~at);
        for (const to of outgoing[at]!) if (baseAllowed[to] && !seen[to]) stack.push(to);
      }
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const at = order[i]!;
      if (comp[at] !== -1) continue;
      const id = sizes.length;
      let size = 0;
      const stack = [at];
      comp[at] = id;
      while (stack.length) {
        const to = stack.pop()!;
        size++;
        for (const from of incoming[to]!)
          if (baseAllowed[from] && comp[from] === -1) {
            comp[from] = id;
            stack.push(from);
          }
      }
      sizes.push(size);
    }
  }
  const memberStart = new Int32Array(sizes.length + 1);
  for (let i = 0; i < n; i++) if (comp[i]! >= 0) memberStart[comp[i]! + 1]!++;
  for (let c = 0; c < sizes.length; c++) memberStart[c + 1]! += memberStart[c]!;
  const members = new Int32Array(memberStart[sizes.length]!);
  {
    const fill = memberStart.slice(0, sizes.length);
    for (let i = 0; i < n; i++) if (comp[i]! >= 0) members[fill[comp[i]!]!++] = i;
  }
  const membersOf = (c: number) => members.subarray(memberStart[c]!, memberStart[c + 1]!);
  const largestBase = sizes.reduce((a, b) => Math.max(a, b), 0);
  const k0 = sizes.indexOf(largestBase);
  const largestComps = sizes.flatMap((s, c) => (s === largestBase ? [c] : []));

  const exits: number[] = [],
    entries: number[] = [];
  for (const place of city.places)
    if (place.kind === 'gateway') {
      for (const c of place.connectorsIn) exits.push(city.connectors[c]!.lane);
      for (const c of place.connectorsOut) entries.push(city.connectors[c]!.lane);
    }
  const exitSeed = new Uint8Array(n),
    entrySeed = new Uint8Array(n);
  for (const lane of exits) if (lane !== -1) exitSeed[lane] = 1;
  for (const lane of entries) if (lane !== -1) entrySeed[lane] = 1;
  const reach = (seeds: number[], edges: number[][]) => {
    const reached = new Uint8Array(n),
      queue: number[] = [];
    const visit = (lane: number) => {
      if (lane === -1 || !baseAllowed[lane] || reached[lane]) return;
      reached[lane] = 1;
      queue.push(lane);
    };
    seeds.forEach(visit);
    for (let head = 0; head < queue.length; head++) {
      const at = queue[head]!;
      edges[at]!.forEach(visit);
      visit(city.lanes[at]!.left);
      visit(city.lanes[at]!.right);
    }
    return reached;
  };
  const drainedBase = reach(exits, incoming),
    fedBase = reach(entries, outgoing);
  const coreBase = new Uint8Array(n);
  const baseQualifies = sizes.map((size, c) => {
    const first = membersOf(c)[0]!;
    return size === largestBase || (size > 1 && !!drainedBase[first] && !!fedBase[first]);
  });
  for (let c = 0; c < sizes.length; c++)
    if (baseQualifies[c]) for (const lane of membersOf(c)) coreBase[lane] = 1;

  // Each call's arrays of every lane, put back to the base's (none, for `added`) at the next.
  const allowed = baseAllowed.slice(),
    core = coreBase.slice();
  let lastX: readonly number[] = [],
    lastCore: number[] = [];
  const addedTo = { exit: new Uint8Array(n), entry: new Uint8Array(n) };
  const lastAdded: { exit: number[]; entry: number[] } = { exit: [], entry: [] };

  /** Lanes newly reached from X: `forward` grows "reaches an exit" (backward over movements),
   * else "fed by an entry". */
  const grow = (X: readonly number[], allowed: Uint8Array, base: Uint8Array, toExit: boolean) => {
    const which = toExit ? 'exit' : 'entry';
    const added = addedTo[which];
    for (const lane of lastAdded[which]) added[lane] = 0;
    const queue: number[] = [];
    lastAdded[which] = queue;
    const back = toExit ? outgoing : incoming,
      on = toExit ? incoming : outgoing,
      seed = toExit ? exitSeed : entrySeed;
    for (const x of X)
      if (
        seed[x] ||
        back[x]!.some((at) => base[at]) ||
        sideOf[x]!.some((at) => base[at] && baseAllowed[at])
      ) {
        added[x] = 1;
        queue.push(x);
      }
    const visit = (lane: number) => {
      if (lane === -1 || !allowed[lane] || base[lane] || added[lane]) return;
      added[lane] = 1;
      queue.push(lane);
    };
    for (let head = 0; head < queue.length; head++) {
      const at = queue[head]!;
      on[at]!.forEach(visit);
      visit(city.lanes[at]!.left);
      visit(city.lanes[at]!.right);
    }
    return { added, lanes: queue };
  };

  function delta(X: readonly number[]) {
    for (const x of lastX) allowed[x] = baseAllowed[x]!;
    for (const lane of lastCore) core[lane] = coreBase[lane]!;
    lastX = [...X];
    for (const x of X) allowed[x] = 1;
    // The vertices that can share a cycle with X: reached from it either way without entering K0.
    const local: number[] = [];
    const localId = new Map<number, number>();
    const add = (lane: number) => {
      if (localId.has(lane)) return false;
      localId.set(lane, local.length);
      local.push(lane);
      return true;
    };
    for (const x of X) add(x);
    for (const edges of [outgoing, incoming]) {
      const seen = new Set<number>(X);
      const queue = [...X];
      for (let head = 0; head < queue.length; head++)
        for (const next of edges[queue[head]!]!)
          if (allowed[next] && (k0 < 0 || comp[next] !== k0) && !seen.has(next)) {
            seen.add(next);
            queue.push(next);
            add(next);
          }
    }
    // Tarjan on the local graph, K0 as vertex `m`.
    const m = local.length;
    const kappa = k0 >= 0 ? m : -1;
    const adjacency: number[][] = local.map((v) => {
      const outs: number[] = [];
      let toK0 = false;
      for (const u of outgoing[v]!) {
        if (!allowed[u]) continue;
        if (k0 >= 0 && comp[u] === k0) toK0 = true;
        else {
          const id = localId.get(u);
          if (id !== undefined) outs.push(id);
        }
      }
      if (toK0) outs.push(kappa);
      return outs;
    });
    if (kappa >= 0)
      adjacency.push(
        local.flatMap((v, id) => (incoming[v]!.some((u) => comp[u] === k0) ? [id] : [])),
      );
    const count = adjacency.length;
    const index = new Int32Array(count).fill(-1),
      low = new Int32Array(count),
      onStack = new Uint8Array(count),
      sccOf = new Int32Array(count).fill(-1);
    const stack: number[] = [];
    const sccs: number[][] = [];
    let counter = 0;
    for (let root = 0; root < count; root++) {
      if (index[root] !== -1) continue;
      const work: [number, number][] = [[root, 0]];
      index[root] = low[root] = counter++;
      stack.push(root);
      onStack[root] = 1;
      while (work.length) {
        const frame = work[work.length - 1]!;
        const [v, i] = frame;
        const outs = adjacency[v]!;
        if (i < outs.length) {
          frame[1] = i + 1;
          const w = outs[i]!;
          if (index[w] === -1) {
            index[w] = low[w] = counter++;
            stack.push(w);
            onStack[w] = 1;
            work.push([w, 0]);
          } else if (onStack[w]) low[v] = Math.min(low[v]!, index[w]!);
          continue;
        }
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1]![0];
          low[parent] = Math.min(low[parent]!, low[v]!);
        }
        if (low[v] === index[v]) {
          const scc: number[] = [];
          let w: number;
          do {
            w = stack.pop()!;
            onStack[w] = 0;
            sccOf[w] = sccs.length;
            scc.push(w);
          } while (w !== v);
          sccs.push(scc);
        }
      }
    }
    const kappaAlone = kappa < 0 || sccs[sccOf[kappa]!]!.length === 1;
    const sccSize = (scc: number[]) =>
      scc.reduce((sum, id) => sum + (id === kappa ? sizes[k0]! : 1), 0);
    const largest = sccs.reduce((a, scc) => Math.max(a, sccSize(scc)), largestBase);

    const drained = grow(X, allowed, drainedBase, true),
      fed = grow(X, allowed, fedBase, false);
    const isDrained = (lane: number) => !!drainedBase[lane] || !!drained.added[lane];
    const isFed = (lane: number) => !!fedBase[lane] || !!fed.added[lane];

    const newCore: number[] = [];
    const changed: number[] = (lastCore = []);
    let shrunk = false;
    const setLane = (lane: number, on: boolean) => {
      if (on && !core[lane]) {
        core[lane] = 1;
        changed.push(lane);
        if (!coreBase[lane]) newCore.push(lane);
      } else if (!on && core[lane]) {
        core[lane] = 0;
        changed.push(lane);
        if (coreBase[lane]) shrunk = true;
      }
    };
    // Local components, K0 with them when it joins one.
    const touched = new Set<number>();
    for (const lane of local) if (comp[lane]! >= 0) touched.add(comp[lane]!);
    if (!kappaAlone) touched.add(k0);
    for (const scc of sccs) {
      if (scc.length === 1 && scc[0] === kappa) continue;
      const size = sccSize(scc);
      const first = local[scc.find((id) => id !== kappa)!]!;
      const on = size === largest || (size > 1 && isDrained(first) && isFed(first));
      for (const id of scc)
        if (id === kappa) {
          if (on !== !!baseQualifies[k0]) for (const lane of membersOf(k0)) setLane(lane, on);
        } else setLane(local[id]!, on);
    }
    // Untouched base components whose size or reach changed.
    const recheck = new Set<number>();
    if (largest > largestBase) for (const c of largestComps) recheck.add(c);
    for (const lane of [...drained.lanes, ...fed.lanes])
      if (comp[lane]! >= 0) recheck.add(comp[lane]!);
    for (const c of recheck) {
      if (touched.has(c)) continue;
      const size = sizes[c]!,
        first = membersOf(c)[0]!;
      const on = size === largest || (size > 1 && isDrained(first) && isFed(first));
      if (on !== !!baseQualifies[c]) for (const lane of membersOf(c)) setLane(lane, on);
    }
    return { allowed, core, newCore, shrunk };
  }

  return { coreBase, sideOf, delta };
}
