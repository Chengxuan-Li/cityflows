import { DataTexture, LinearFilter, RGBAFormat, UnsignedByteType } from 'three';
import type { LightPoint } from './lights';
import { finish, type Steps } from './steps';

// Where the city's artificial light is (docs/decisions/2026-12-09-model-city-style.md, Night): a
// grid over the city for the model city's night. The surfaces take a warm bounce from it, and the
// frame pass scatters it in the fog.
// - r: the street lamps' pools, each a soft disc of the pool's radius, 1 at a lamp's foot;
// - g: r averaged over about 50 m, the light a lit street throws into the air above it;
// - b: how built up the ground is (built-density.ts), averaged the same way: the lit windows'
//   share of the city's glow.

export interface LightGrid {
  texture: DataTexture;
  /** x and z of the grid's corner, and one over its width and depth, for the shaders. */
  rect: [number, number, number, number];
  /** The channels at a point, 0 to 1 (for tests and the sky's glow). */
  at(x: number, z: number): [number, number, number];
  dispose(): void;
}

/** The lamps' pools (`poolScale` times their radius) and the built-up share `built`, in cells of
 * `cellM`, at most 2048 a side. Undefined when there is neither. */
export function lightGrid(...args: Parameters<typeof lightGridSteps>): LightGrid | undefined {
  return finish(lightGridSteps(...args));
}

/** A place built round the camera's lamps beyond its focus (far-lights.ts): x, ground, z and
 * height each, pooled as the near ones are (street.ts `lampLights`), none inside `hole`, where
 * `lamps` are. */
export interface FarLamps {
  points: Float32Array;
  hole: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
}

/** `lightGrid` a piece at a time (steps.ts): on a large place its 2048 cells a side took 0.5 s,
 * made again for each focus's lamps (TASK-523). */
export function* lightGridSteps(
  lamps: readonly LightPoint[],
  built: ((x: number, z: number) => number) | undefined,
  builtRect: readonly [number, number, number, number] | undefined,
  poolScale = 1.3,
  cellM = 4,
  broadM = 50,
  far?: FarLamps,
): Steps<LightGrid | undefined> {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of lamps) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  for (let k = 0; far && k < far.points.length; k += 4) {
    minX = Math.min(minX, far.points[k]!);
    maxX = Math.max(maxX, far.points[k]!);
    minY = Math.min(minY, far.points[k + 2]!);
    maxY = Math.max(maxY, far.points[k + 2]!);
  }
  if (built && builtRect && builtRect[2] > 0) {
    minX = Math.min(minX, builtRect[0]);
    minY = Math.min(minY, builtRect[1]);
    maxX = Math.max(maxX, builtRect[0] + 1 / builtRect[2]);
    maxY = Math.max(maxY, builtRect[1] + 1 / builtRect[3]);
  }
  if (!Number.isFinite(minX)) return undefined;
  const pad = broadM * 2;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  const cell = Math.max(cellM, (maxX - minX) / 2048, (maxY - minY) / 2048);
  const w = Math.ceil((maxX - minX) / cell),
    h = Math.ceil((maxY - minY) / cell);
  const pools = new Float32Array(w * h);
  let done = 0;
  const pool = (x: number, y: number, radiusM: number) => {
    const r = radiusM * poolScale;
    const i0 = Math.max(0, Math.floor((x - r - minX) / cell)),
      i1 = Math.min(w - 1, Math.ceil((x + r - minX) / cell)),
      j0 = Math.max(0, Math.floor((y - r - minY) / cell)),
      j1 = Math.min(h - 1, Math.ceil((y + r - minY) / cell));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(minX + (i + 0.5) * cell - x, minY + (j + 0.5) * cell - y) / r;
        if (d < 1) pools[j * w + i] = pools[j * w + i]! + (1 - d) * (1 - d) * (1 + 2 * d);
      }
  };
  if (far) {
    const { points, hole } = far;
    for (let k = 0; k < points.length; k += 4) {
      if (k % 6144 === 0) yield;
      const x = points[k]!,
        y = points[k + 2]!;
      if (hole && x > hole.minX && x < hole.maxX && y > hole.minY && y < hole.maxY) continue;
      pool(x, y, Math.max(7, points[k + 3]! * 1.3));
    }
  }
  for (const p of lamps) {
    if (++done % 256 === 0) yield;
    pool(p.x, p.y, p.radiusM);
  }
  const glow = pools.slice(),
    town = new Float32Array(w * h);
  if (built)
    for (let j = 0; j < h; j++) {
      if (j % 32 === 31) yield;
      for (let i = 0; i < w; i++)
        town[j * w + i] = built(minX + (i + 0.5) * cell, minY + (j + 0.5) * cell);
    }
  // Two box blurs each way: close to a Gaussian over broadM.
  const r = Math.max(1, Math.round(broadM / cell / 2));
  const tmp = new Float32Array(w * h);
  function* blur(src: Float32Array, dst: Float32Array, horizontal: boolean) {
    const [n, m] = horizontal ? [w, h] : [h, w];
    for (let line = 0; line < m; line++) {
      if (line % 64 === 63) yield;
      let sum = 0;
      const at = (k: number) => (horizontal ? line * w + k : k * w + line);
      for (let k = -r; k <= r; k++) sum += k >= 0 && k < n ? src[at(k)]! : 0;
      for (let k = 0; k < n; k++) {
        dst[at(k)] = sum / (2 * r + 1);
        const out = k - r,
          inn = k + r + 1;
        if (out >= 0) sum -= src[at(out)]!;
        if (inn < n) sum += src[at(inn)]!;
      }
    }
  }
  for (const field of built ? [glow, town] : [glow])
    for (let pass = 0; pass < 2; pass++) {
      yield* blur(field, tmp, true);
      yield* blur(tmp, field, false);
    }
  // A street lit along its length averages about a twelfth of a pool's peak: that reads as 1.
  const bytes = new Uint8Array(w * h * 4);
  const byte = (v: number) => Math.round(Math.min(1, v) * 255);
  for (let k = 0; k < w * h; k++) {
    if (k % 65536 === 65535) yield;
    bytes[k * 4] = byte(pools[k]!);
    bytes[k * 4 + 1] = byte(glow[k]! * 12);
    bytes[k * 4 + 2] = byte(town[k]!);
    bytes[k * 4 + 3] = 255;
  }
  const texture = new DataTexture(bytes, w, h, RGBAFormat, UnsignedByteType);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return {
    texture,
    rect: [minX, minY, 1 / (w * cell), 1 / (h * cell)],
    at(x, z) {
      const i = Math.floor((x - minX) / cell),
        j = Math.floor((z - minY) / cell);
      if (i < 0 || j < 0 || i >= w || j >= h) return [0, 0, 0];
      const k = (j * w + i) * 4;
      return [bytes[k]! / 255, bytes[k + 1]! / 255, bytes[k + 2]! / 255];
    },
    dispose() {
      texture.dispose();
    },
  };
}
