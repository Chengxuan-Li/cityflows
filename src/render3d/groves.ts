import type { Vec2 } from '../geo/vec2';
import { modelGroveShare } from '../render/land-cover';
import { mix32 } from '../render/lighting';
import type { Tree } from '../render/vegetation';
import type { City } from '../schema';
import { groveDensity } from './ground-cover';
import { finish, type Steps } from './steps';

// The model city's groves (docs/decisions/2026-12-09-model-city-style.md): more trees on parks,
// meadows and open urban ground, in clumps and groves with clearings between them rather than an
// even scatter. Where they stand comes from a noise map over the world, so a rebuild keeps them.

type Features = NonNullable<City['context']>['features'];

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function inside(ring: readonly Vec2[], p: Vec2) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      hit = !hit;
  }
  return hit;
}

/** Trees for the groves within `radiusM` of `focus`, at most `budget`. `clear(p, r)` says where a
 * crown of radius r may stand (roads, paths, buildings, water, pitches, track beds); `built(x, y)`
 * the share built up around a point, which keeps groves out of dense residential land; `existing`
 * trees keep the new ones off their crowns. */
export function groveTrees(...args: Parameters<typeof groveTreesSteps>): Tree[] {
  return finish(groveTreesSteps(...args));
}

/** `groveTrees` a column of the grid or a tree at a time (steps.ts). */
export function* groveTreesSteps(
  features: Features,
  focus: Vec2,
  radiusM: number,
  clear: (p: Vec2, radius: number) => boolean,
  built: ((x: number, y: number) => number) | undefined,
  existing: readonly Tree[],
  budget = 3000,
): Steps<Tree[]> {
  const cell = 8;
  const taken = new Set<string>();
  for (const t of existing)
    if (Math.abs(t.pos.x - focus.x) < radiusM + 10 && Math.abs(t.pos.y - focus.y) < radiusM + 10)
      taken.add(`${Math.floor(t.pos.x / cell)},${Math.floor(t.pos.y / cell)}`);
  const areas = features
    .filter(
      (f): f is Extract<Features[number], { kind: 'area' }> =>
        f.kind === 'area' &&
        !!f.rings[0] &&
        (modelGroveShare(f) > 0 || (f.class === 'landuse' && f.sub === 'residential')),
    )
    .map((f) => {
      const ring = f.rings[0]!;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        area = 0;
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        area += p.x * q.y - q.x * p.y;
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      });
      const d = Math.hypot(
        Math.max(minX - focus.x, 0, focus.x - maxX),
        Math.max(minY - focus.y, 0, focus.y - maxY),
      );
      const share = f.class === 'green' ? modelGroveShare(f) : 1;
      return { f, ring, minX, minY, maxX, maxY, d, area: Math.abs(area) / 2, share };
    })
    // Medium and large open spaces; small lawns keep their mapped trees only.
    .filter((a) => a.d < radiusM && a.area > 600)
    .sort((a, b) => a.d - b.d);

  const trees: Tree[] = [];
  const step = 6;
  for (const { f, ring, minX, minY, maxX, maxY, share } of areas) {
    if (trees.length >= budget) break;
    const holes = f.rings.slice(1);
    const urban = f.class === 'landuse';
    for (let gx = Math.floor(minX / step) * step; gx < maxX && trees.length < budget; gx += step) {
      yield;
      for (
        let gy = Math.floor(minY / step) * step;
        gy < maxY && trees.length < budget;
        gy += step
      ) {
        let h = mix32((Math.imul(gx | 0, 0x9e3779b1) ^ Math.imul(gy | 0, 0x85ebca6b)) >>> 0);
        const u = () => (h = mix32(h + 0x6d2b79f5)) / 4294967296;
        const p = { x: gx + (0.15 + 0.7 * u()) * step, y: gy + (0.15 + 0.7 * u()) * step };
        if (Math.hypot(p.x - focus.x, p.y - focus.y) > radiusM) continue;
        // Groves where the noise is high, thinning at their edges, clearings where it is low;
        // fewer and only in the densest spots on open residential land.
        const g = groveDensity(p.x, p.y);
        // A park's full groves, a meadow's sparse clumps, a lawn's occasional tree (land-cover.ts).
        const chance = urban ? 0.5 * smooth(0.55, 0.72, g) : 0.95 * share * smooth(0.42, 0.62, g);
        if (u() >= chance) continue;
        if (!inside(ring, p) || holes.some((r) => inside(r, p))) continue;
        if (urban && (built?.(p.x, p.y) ?? 1) > 0.35) continue;
        const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
        if (taken.has(key)) continue;
        const crownM = 4 + 3 * u();
        const open = clear(p, crownM / 2);
        yield;
        if (!open) continue;
        taken.add(key);
        trees.push({
          pos: p,
          heightM: 7 + 7 * u() * (0.6 + 0.4 * g),
          crownM,
          leafType: u() < 0.15 ? 'needleleaved' : 'broadleaved',
          source: 'park',
        });
      }
    }
  }
  return trees;
}
