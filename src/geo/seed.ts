// TASK-593: seeds and hashes for what the renderers generate. An object's seed comes from the map
// object it was made from (its `ref`), so it does not depend on the project's origin, on where the
// import boundary cuts, or on the object's place in a list. Integer arithmetic only: the same on
// every engine, and `cfMix32` (render/lighting.ts) runs it on the GPU.

interface P {
  x: number;
  y: number;
}

/** 32-bit integer mix (lowbias32). `windowLitGlsl` runs the same arithmetic on the GPU. */
export function mix32(x: number): number {
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/** A 32-bit hash of a text: FNV-1a over its UTF-16 code units, finished with `mix32`. */
export function hashText(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return mix32(hash >>> 0);
}

const bits = new DataView(new ArrayBuffer(8));
/** A 32-bit hash of any number, from the bits of its float64 (little-endian words); -0 as 0. */
export function hashNumber(n: number): number {
  bits.setFloat64(0, n + 0, true);
  return mix32((bits.getUint32(0, true) ^ mix32(bits.getUint32(4, true))) >>> 0);
}

/** A number as a 32-bit word: itself when it is one (a seed, a small salt), else its hash. */
const word = (n: number) => (Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : hashNumber(n));

/** The seed of the map object `ref` names (`osm:way/288924186`). */
export function seedOfRef(ref: string): number {
  return hashText(ref);
}

/** The seed of an object made from several map objects; their order does not matter. */
export function seedOfRefs(refs: readonly string[]): number {
  return hashText([...refs].sort().join('|'));
}

/** The seed of something generated inside the object with `seed`, named by `key` (a part's name,
 * a counter of its own, an id). */
export function childSeed(seed: number, key: string | number): number {
  const k = typeof key === 'string' ? hashText(key) : word(key);
  return mix32(((word(seed) ^ Math.imul(k, 0x9e3779b1)) + 0x6d2b79f5) >>> 0);
}

/** A number in [0, 1) for `seed` and `salt`. For a 32-bit seed and a whole salt this is
 * `cfMix32(seed ^ cfMix32(salt * 0x9e3779b1u + 0x6d2b79f5u))` over 2^32, as the GPU can compute it. */
export function unit(seed: number, salt = 0): number {
  const cell = mix32((Math.imul(word(salt), 0x9e3779b1) + 0x6d2b79f5) >>> 0);
  return mix32((word(seed) ^ cell) >>> 0) / 4294967296;
}

/** A stream of `unit` of its own: two streams give unrelated numbers for one seed and salt (a
 * building's walls and its roof). */
export function stream(name: string): (seed: number, salt?: number) => number {
  const k = hashText(name);
  return (seed, salt = 0) => unit((word(seed) ^ k) >>> 0, salt);
}

/** A number in [0, 1) for the cell (`ix`, `iy`) of a grid, for patterns drawn over the ground. */
export function latticeUnit(ix: number, iy: number, salt = 0): number {
  return unit(mix32((Math.imul(word(ix), 0x9e3779b1) + word(iy)) >>> 0), salt);
}

/** FNV-1a over a ring at 10 cm: the seed of an outline that carries no `ref` (a file from before
 * the field, a hand-made feature). It changes with the project's origin and with each vertex. */
export function ringHash(ring: readonly P[]): number {
  let hash = 2166136261;
  for (const p of ring)
    for (const n of [p.x, p.y]) hash = Math.imul(hash ^ Math.round(n * 10), 16777619);
  return hash >>> 0;
}

/** A context feature's seed: from its `ref`; without one, from its outline, line or position. */
export function featureSeed(feature: {
  ref?: string;
  rings?: readonly (readonly P[])[];
  line?: readonly P[];
  pos?: P;
}): number {
  if (feature.ref) return seedOfRef(feature.ref);
  return ringHash(feature.rings?.[0] ?? feature.line ?? (feature.pos ? [feature.pos] : []));
}

/** A sequence of numbers in [0, 1) of its own for `seed`. */
export function sequence(seed: number): () => number {
  const s = word(seed);
  let k = 0;
  return () => unit(s, ++k);
}
