// The clouds' weather field (clouds.ts): where each layer's clouds stand, and how tall the low
// layer's grow, as procedural noise over the plane and time. A tiled texture repeats: seen from
// above or along a layer the same clouds came back every tile. Gradient noise hashed from its
// lattice (pcg3d, Jarzynski and Olano 2020) does not repeat. The same field is written twice: in
// GLSL for the weather map the march reads, and here for the thresholds that give a layer its
// oktas and for the tests; the two agree to float precision.

/** pcg3d over three unsigned 32-bit lanes. */
function pcg3d(x: number, y: number, z: number): [number, number, number] {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  y = (Math.imul(y, 1664525) + 1013904223) >>> 0;
  z = (Math.imul(z, 1664525) + 1013904223) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0;
  y = (y + Math.imul(z, x)) >>> 0;
  z = (z + Math.imul(x, y)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  y = (y ^ (y >>> 16)) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0;
  y = (y + Math.imul(z, x)) >>> 0;
  z = (z + Math.imul(x, y)) >>> 0;
  return [x, y, z];
}

/** The lattice point's gradient, each component -1 to 1 from the hash's top ten bits. */
function gradient(i: number, j: number, k: number, seed: number) {
  const [x, y, z] = pcg3d(
    ((i | 0) + Math.imul(seed, 0x9e3779b9)) >>> 0,
    ((j | 0) + Math.imul(seed, 0x85ebca6b)) >>> 0,
    ((k | 0) + Math.imul(seed, 0xc2b2ae35)) >>> 0,
  );
  return [(x >>> 22) / 511.5 - 1, (y >>> 22) / 511.5 - 1, (z >>> 22) / 511.5 - 1] as const;
}

const quintic = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Gradient noise at (x, y, z), about -0.7 to 0.7. */
export function gradientNoise(x: number, y: number, z: number, seed: number) {
  const i = Math.floor(x),
    j = Math.floor(y),
    k = Math.floor(z);
  const fx = x - i,
    fy = y - j,
    fz = z - k;
  const corner = (a: number, b: number, c: number) => {
    const g = gradient(i + a, j + b, k + c, seed);
    return g[0] * (fx - a) + g[1] * (fy - b) + g[2] * (fz - c);
  };
  const u = quintic(fx),
    v = quintic(fy),
    w = quintic(fz);
  const plane = (c: number) =>
    lerp(lerp(corner(0, 0, c), corner(1, 0, c), u), lerp(corner(0, 1, c), corner(1, 1, c), u), v);
  return lerp(plane(0), plane(1), w);
}

/** The field at (x, z), in cells, and the time t, in lifetimes: octaves of gradient noise, each
 * half as strong, 2.03 times finer and changing 2.03 times faster than the last (small features
 * come and go faster), over a plane warped by a broader noise, so the cells take irregular,
 * merging forms rather than the lattice's. About -0.6 to 0.6. */
export function cloudField(x: number, z: number, t: number, seed: number, octaves: number) {
  const wx = gradientNoise(x * 0.4, z * 0.4, t * 0.4, seed + 101),
    wz = gradientNoise(x * 0.4 + 5.2, z * 0.4, t * 0.4, seed + 202);
  let px = x + 1.2 * wx,
    pz = z + 1.2 * wz,
    pt = t;
  let sum = 0,
    amp = 1,
    norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * gradientNoise(px, pz, pt, seed + o);
    norm += amp;
    amp *= 0.5;
    px *= 2.03;
    pz *= 2.03;
    pt *= 2.03;
  }
  return sum / norm;
}

/** `cloudField` in GLSL (ES 3.00: unsigned integers). */
export const cloudFieldGlsl = `
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 fieldGradient(ivec3 c, uint seed) {
  uvec3 h = pcg3d(uvec3(c) + seed * uvec3(0x9e3779b9u, 0x85ebca6bu, 0xc2b2ae35u));
  return vec3(h >> 22u) / 511.5 - 1.0;
}
float gradientNoise(vec3 p, uint seed) {
  vec3 i = floor(p), f = p - i;
  ivec3 c = ivec3(i);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(fieldGradient(c, seed), f);
  float n100 = dot(fieldGradient(c + ivec3(1, 0, 0), seed), f - vec3(1.0, 0.0, 0.0));
  float n010 = dot(fieldGradient(c + ivec3(0, 1, 0), seed), f - vec3(0.0, 1.0, 0.0));
  float n110 = dot(fieldGradient(c + ivec3(1, 1, 0), seed), f - vec3(1.0, 1.0, 0.0));
  float n001 = dot(fieldGradient(c + ivec3(0, 0, 1), seed), f - vec3(0.0, 0.0, 1.0));
  float n101 = dot(fieldGradient(c + ivec3(1, 0, 1), seed), f - vec3(1.0, 0.0, 1.0));
  float n011 = dot(fieldGradient(c + ivec3(0, 1, 1), seed), f - vec3(0.0, 1.0, 1.0));
  float n111 = dot(fieldGradient(c + ivec3(1, 1, 1), seed), f - vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
float cloudField(vec2 p, float t, uint seed, int octaves) {
  vec3 q = vec3(p, t);
  vec2 w = vec2(gradientNoise(vec3(p * 0.4, t * 0.4), seed + 101u),
    gradientNoise(vec3(p.x * 0.4 + 5.2, p.y * 0.4, t * 0.4), seed + 202u));
  q.xy += 1.2 * w;
  float sum = 0.0, amp = 1.0, norm = 0.0;
  for (int o = 0; o < 6; o++) {
    if (o >= octaves) break;
    sum += amp * gradientNoise(q, seed + uint(o));
    norm += amp; amp *= 0.5; q *= 2.03;
  }
  return sum / norm;
}`;

const sorted = new Map<string, Float64Array>();
/** The field's values over a wide stretch of the plane and of time, sorted: its quantiles. */
export function fieldLevels(seed: number, octaves: number) {
  const key = `${seed}/${octaves}`;
  let levels = sorted.get(key);
  if (!levels) {
    // 64 x 64 points 0.73 cells apart (not a lattice divisor), at 4 times a lifetime apart.
    const values: number[] = [];
    for (let s = 0; s < 4; s++)
      for (let i = 0; i < 64; i++)
        for (let j = 0; j < 64; j++)
          values.push(cloudField(i * 0.73 + 0.31, j * 0.73 + 0.17, s * 3.7, seed, octaves));
    levels = Float64Array.from(values).sort();
    sorted.set(key, levels);
  }
  return levels;
}

/** The field's `p` quantile. */
export function fieldQuantile(levels: Float64Array, p: number) {
  return levels[Math.min(levels.length - 1, Math.max(0, Math.floor(p * levels.length)))]!;
}
