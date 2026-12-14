import type { CompiledCity } from '../network';
import type { SignalStates } from './types';

type Walk = CompiledCity['walk'];

/** TASK-523: signal states whose walk lights are by `from`'s links, by `to`'s links instead (the
 * same link by id; dark where `from` has no such link). The 2D map draws a moved walk detail a
 * few frames after the session takes it: until then its lights stand on the walk it drew. */
export function walkStatesOn(from: Walk, to: Walk, states: SignalStates): SignalStates {
  if (from === to) return states;
  let index = indices.get(to)?.get(from);
  if (!index) {
    const byId = new Map(from.links.map((link) => [link.id, link.idx]));
    index = Int32Array.from(to.links, (link) => byId.get(link.id) ?? -1);
    const forTo = indices.get(to) ?? new WeakMap<Walk, Int32Array>();
    forTo.set(from, index);
    indices.set(to, forTo);
  }
  // Every walk light asks with the same states each update: remapped once for all of them.
  if (last?.states === states && last.index === index) return last.out;
  const walk = new Uint8Array(index.length);
  for (let i = 0; i < index.length; i++) walk[i] = index[i]! < 0 ? 0 : states.walk[index[i]!]!;
  const out = { ...states, walk };
  last = { states, index, out };
  return out;
}
const indices = new WeakMap<Walk, WeakMap<Walk, Int32Array>>();
/** The last remap, for the next light with the same states. */
let last: { states: SignalStates; index: Int32Array; out: SignalStates } | undefined;
