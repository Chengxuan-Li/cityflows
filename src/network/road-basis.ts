import type { CNode, CompiledCity } from './types';
import { emptyWalkGraph } from './walk';

/**
 * TASK-523: what the road work is worked out from. A city that keeps every part of another but its
 * walk graph, its walk detail and its signals' walk phases (a moved walk detail: `keepRoads`)
 * shares a basis with it: a copy of the first without its walk graph, which work keyed by the
 * basis must not read. The routing graphs, parking egress and zone reach worked out from the
 * basis are kept across moves instead of worked out again per move (on the Lübeck region 0.9 GB
 * per move in the worker), and keeping the basis keeps no walk graph. A city no move has reached
 * is its own basis. A basis is made from a finished city, never one still compiling (a copy would
 * miss what is added later).
 */
const bases = new WeakMap<CompiledCity, CompiledCity>();
/** By basis, the latest city given it: what a read of the basis's walk graph gets in production. */
const latest = new WeakMap<CompiledCity, WeakRef<CompiledCity>>();
/** Test builds (and tests) throw on a read of a basis's walk graph; production logs it once. */
const strict = import.meta.env?.MODE === 'test';
let logged = false;

export function roadBasis(city: CompiledCity): CompiledCity {
  return bases.get(city) ?? city;
}

/** Gives a finished city its own basis, when it has none, and returns its basis (the engine's
 * loaded city: its road work keyed by the basis from the start, so a first move works none of it
 * out again). */
export function adoptRoadBasis(city: CompiledCity): CompiledCity {
  let basis = bases.get(city);
  if (!basis) {
    const roads: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(city)) if (key !== 'walk') roads[key] = value;
    const made = roads as unknown as CompiledCity;
    Object.defineProperty(made, 'walk', {
      get() {
        if (strict) throw new Error('Road work read the walk graph (roadBasis)');
        if (!logged) {
          logged = true;
          console.error("Road work read the walk graph (roadBasis); given the latest city's");
        }
        // Never the first city's: the basis keeps no walk graph.
        return latest.get(made)?.deref()?.walk ?? emptyWalkGraph();
      },
    });
    basis = made;
    bases.set(city, basis);
    bases.set(basis, basis);
    latest.set(basis, new WeakRef(city));
  }
  return basis;
}

/** Gives `next` the basis of `from` when it keeps `from`'s roads (`sameRoads`); whether it did. */
export function keepRoads(next: CompiledCity, from: CompiledCity): boolean {
  if (next === from) return true;
  const known = bases.get(next);
  if (known) return known === bases.get(from);
  if (!sameRoads(next, from)) return false;
  const basis = adoptRoadBasis(from);
  bases.set(next, basis);
  latest.set(basis, new WeakRef(next));
  return true;
}

/** Whether `next` keeps every part of `from` but its walk graph, its walk detail (one either way)
 * and its signals' walk phases: the same objects, by reference. */
export function sameRoads(next: CompiledCity, from: CompiledCity): boolean {
  const a = next as unknown as Record<string, unknown>,
    b = from as unknown as Record<string, unknown>;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!(key in b)) return false;
    if (key === 'walk' || key === 'nodes') continue;
    if (key === 'detail') {
      if (!a.detail !== !b.detail) return false;
      continue;
    }
    if (a[key] !== b[key]) return false;
  }
  if (next.nodes.length !== from.nodes.length) return false;
  return next.nodes.every((node, i) => sameNode(node, from.nodes[i]!));
}

function sameNode(a: CNode, b: CNode): boolean {
  if (a === b) return true;
  if (!sameExcept(a, b, 'signal') || !a.signal || !b.signal) return false;
  if (!sameExcept(a.signal, b.signal, 'phases')) return false;
  const p = a.signal.phases,
    q = b.signal.phases;
  return p.length === q.length && p.every((phase, i) => sameExcept(phase, q[i]!, 'walk'));
}

function sameExcept<T extends object>(a: T, b: T, except: keyof T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key === except || (key in b && a[key] === b[key]));
}
