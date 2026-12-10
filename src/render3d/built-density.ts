import { DataTexture, LinearFilter, RedFormat, UnsignedByteType } from 'three';
import type { City } from '../schema';

// How built up the ground is (docs/decisions/2026-12-09-model-city-style.md): the share of each
// neighbourhood under a building, from the map's footprints, for the model city's ground. Open
// land between the buildings of a residential street reads as lawn and back gardens, as in the
// reference renders; a dense core stays paved.

type Features = NonNullable<City['context']>['features'];

export interface BuiltDensity {
  texture: DataTexture;
  /** x and z of the grid's corner, and one over its width and depth, for the shader. */
  rect: [number, number, number, number];
  /** The share built up at a point, 0 to 1 (for tests). */
  at(x: number, z: number): number;
  dispose(): void;
}

/** Footprints filled into a grid of `cellM` cells, then averaged over about `radiusM`. */
export function builtDensity(
  features: Features,
  cellM = 4,
  radiusM = 28,
): BuiltDensity | undefined {
  const rings = features.flatMap((f) =>
    f.kind === 'area' && f.class === 'building' && f.rings[0] ? [f.rings[0]] : [],
  );
  if (!rings.length) return undefined;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of rings)
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  const pad = radiusM * 2;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  // At most 2048 cells a side: coarser cells over a very large city.
  const cell = Math.max(cellM, (maxX - minX) / 2048, (maxY - minY) / 2048);
  const w = Math.ceil((maxX - minX) / cell),
    h = Math.ceil((maxY - minY) / cell);
  const cover = new Float32Array(w * h);
  // Scanline fill at each row's centre.
  const xs: number[] = [];
  for (const ring of rings) {
    let r0 = Infinity,
      r1 = -Infinity;
    for (const p of ring) {
      r0 = Math.min(r0, p.y);
      r1 = Math.max(r1, p.y);
    }
    const j0 = Math.max(0, Math.floor((r0 - minY) / cell)),
      j1 = Math.min(h - 1, Math.ceil((r1 - minY) / cell));
    for (let j = j0; j <= j1; j++) {
      const y = minY + (j + 0.5) * cell;
      xs.length = 0;
      for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
        const a = ring[i]!,
          b = ring[k]!;
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
      xs.sort((a, b) => a - b);
      for (let n = 0; n + 1 < xs.length; n += 2) {
        const i0 = Math.max(0, Math.round((xs[n]! - minX) / cell)),
          i1 = Math.min(w - 1, Math.round((xs[n + 1]! - minX) / cell) - 1);
        for (let i = i0; i <= i1; i++) cover[j * w + i] = 1;
      }
    }
  }
  // Two box blurs each way: close to a Gaussian over the radius.
  const r = Math.max(1, Math.round(radiusM / cell / 2));
  const tmp = new Float32Array(w * h);
  const blur = (src: Float32Array, dst: Float32Array, horizontal: boolean) => {
    const [n, m] = horizontal ? [w, h] : [h, w];
    for (let line = 0; line < m; line++) {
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
  };
  for (let pass = 0; pass < 2; pass++) {
    blur(cover, tmp, true);
    blur(tmp, cover, false);
  }
  const bytes = new Uint8Array(w * h);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(Math.min(1, cover[i]!) * 255);
  const texture = new DataTexture(bytes, w, h, RedFormat, UnsignedByteType);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return {
    texture,
    rect: [minX, minY, 1 / (w * cell), 1 / (h * cell)],
    at(x, z) {
      const i = Math.floor((x - minX) / cell),
        j = Math.floor((z - minY) / cell);
      return i < 0 || j < 0 || i >= w || j >= h ? 0 : cover[j * w + i]!;
    },
    dispose() {
      texture.dispose();
    },
  };
}
