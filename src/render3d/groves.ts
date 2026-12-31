import Flatbush from 'flatbush';
import type { Vec2 } from '../geo/vec2';
import { modelGroveShare } from '../render/land-cover';
import { mix32 } from '../render/lighting';
import type { Tree } from '../render/vegetation';
import type { City } from '../schema';
import { groveDensity } from './ground-cover';
import { finish } from './steps';

// The model city's groves (docs/decisions/2026-12-09-model-city-style.md): more trees on parks,
// meadows and open urban ground, in clumps and groves with clearings between them rather than an
// even scatter. Where they stand comes from a noise map over the world, so a rebuild keeps them.
// A grove is a canopy, as a painted park's is: big crowns close enough to touch, and shrubs round
// their feet and along the grove's edge.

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

/** The chance of a yard tree on a spot of residential land `built` up (0 to 1) around it: lone
 * trees in the front and back gardens of houses, about one in 250 square metres where a street of
 * houses leaves the ground open, none in a dense block or far out on open land (the groves'). */
export const yardChance = (built: number) =>
  0.14 * smooth(0.02, 0.08, built) * (1 - smooth(0.4, 0.55, built));

/** Trees for the groves within `radiusM` of `focus`, at most `budget`. `clear(p, r)` says where a
 * crown of radius r may stand (roads, paths, buildings, water, pitches, track beds); `built(x, y)`
 * the share built up around a point, which keeps groves out of dense residential land and puts
 * yard trees round its houses (`yardChance`); `existing` trees keep the new ones off their crowns. */
export const groveTrees = (...args: Parameters<typeof groveParts>) => finish(groveParts(...args));

/** `groveTrees`, a little at a time (steps.ts). */
export function* groveParts(
  features: Features,
  focus: Vec2,
  radiusM: number,
  clear: (p: Vec2, radius: number) => boolean,
  built: ((x: number, y: number) => number) | undefined,
  existing: readonly Tree[],
  budget = 6000,
): Generator<undefined, Tree[]> {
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

  // Every candidate within the radius, then the `budget` nearest the focus.
  const found: { tree: Tree; d: number }[] = [];
  /** Shrubs at a park tree's feet: one to three just outside its crown, more at a grove's thin
   * edge (where the noise falls) than deep inside it, where the shade is. */
  const understory = (tree: Tree, g: number, u: () => number, d: number) => {
    const count = Math.floor(u() * (1.5 + 2.5 * (1 - smooth(0.5, 0.75, g))));
    for (let i = 0; i < count; i++) {
      const a = u() * Math.PI * 2,
        r = tree.crownM * 0.4 + 0.5 + 2 * u();
      const crownM = 1.4 + 1.8 * u();
      const pos = { x: tree.pos.x + Math.cos(a) * r, y: tree.pos.y + Math.sin(a) * r };
      if (!clear(pos, crownM / 2)) continue;
      found.push({
        tree: {
          pos,
          heightM: 0.9 + 1.4 * u(),
          crownM,
          leafType: u() < 0.12 ? 'needleleaved' : 'broadleaved',
          source: 'park',
        },
        d: d + 0.01,
      });
    }
  };
  const step = 6;
  for (const { f, ring, minX, minY, maxX, maxY, share } of areas) {
    const holes = f.rings.slice(1);
    const urban = f.class === 'landuse';
    for (let gx = Math.floor(minX / step) * step; gx < maxX; gx += step) {
      yield;
      for (let gy = Math.floor(minY / step) * step; gy < maxY; gy += step) {
        let h = mix32((Math.imul(gx | 0, 0x9e3779b1) ^ Math.imul(gy | 0, 0x85ebca6b)) >>> 0);
        const u = () => (h = mix32(h + 0x6d2b79f5)) / 4294967296;
        const p = { x: gx + (0.15 + 0.7 * u()) * step, y: gy + (0.15 + 0.7 * u()) * step };
        const d = Math.hypot(p.x - focus.x, p.y - focus.y);
        if (d > radiusM) continue;
        // Groves where the noise is high, thinning at their edges, clearings where it is low;
        // fewer and only in the densest spots on open residential land, with yard trees. A park's
        // full groves, a meadow's sparse clumps, a lawn's occasional tree (land-cover.ts).
        const g = groveDensity(p.x, p.y);
        const b = urban ? (built?.(p.x, p.y) ?? 1) : 0;
        const chance = urban
          ? Math.max(b > 0.35 ? 0 : 0.5 * smooth(0.55, 0.72, g), yardChance(b))
          : 0.95 * share * smooth(0.34, 0.54, g);
        if (u() >= chance) continue;
        if (!inside(ring, p) || holes.some((r) => inside(r, p))) continue;
        const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
        if (taken.has(key)) continue;
        // Parks' trees grow big, deeper in the grove the bigger; urban ones stay garden-sized.
        const crownM = urban ? 4 + 3 * u() : 5 + 4 * u() * (0.6 + 0.4 * g);
        if (!clear(p, crownM / 2)) continue;
        taken.add(key);
        const tree: Tree = {
          pos: p,
          heightM: urban ? 7 + 7 * u() * (0.6 + 0.4 * g) : 8 + 9 * u() * (0.6 + 0.4 * g),
          crownM,
          leafType: u() < 0.15 ? 'needleleaved' : 'broadleaved',
          source: 'park',
        };
        found.push({ tree, d });
        if (!urban) understory(tree, g, u, d);
      }
    }
  }
  if (built) {
    // Yard trees on land the map leaves untagged round houses (about half of Ithaca's houses
    // stand outside a residential area): the same spots and chances as on residential land.
    const tagged = features.filter(
      (f): f is Extract<Features[number], { kind: 'area' }> =>
        f.kind === 'area' && f.class !== 'building' && !!f.rings[0],
    );
    const index = new Flatbush(Math.max(1, tagged.length));
    for (const f of tagged) {
      const xs = f.rings[0]!.map((p) => p.x),
        ys = f.rings[0]!.map((p) => p.y);
      index.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    }
    if (!tagged.length) index.add(0, 0, 0, 0);
    index.finish();
    for (
      let gx = Math.floor((focus.x - radiusM) / step) * step;
      gx < focus.x + radiusM;
      gx += step
    ) {
      yield;
      for (
        let gy = Math.floor((focus.y - radiusM) / step) * step;
        gy < focus.y + radiusM;
        gy += step
      ) {
        let h = mix32((Math.imul(gx | 0, 0x9e3779b1) ^ Math.imul(gy | 0, 0x85ebca6b)) >>> 0);
        const u = () => (h = mix32(h + 0x6d2b79f5)) / 4294967296;
        const p = { x: gx + (0.15 + 0.7 * u()) * step, y: gy + (0.15 + 0.7 * u()) * step };
        const d = Math.hypot(p.x - focus.x, p.y - focus.y);
        if (d > radiusM || u() >= yardChance(built(p.x, p.y))) continue;
        if (index.search(p.x, p.y, p.x, p.y).some((i) => inside(tagged[i]!.rings[0]!, p))) continue;
        const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
        if (taken.has(key)) continue;
        const crownM = 4 + 3 * u();
        if (!clear(p, crownM / 2)) continue;
        taken.add(key);
        const tree: Tree = {
          pos: p,
          heightM: 7 + 5 * u(),
          crownM,
          leafType: u() < 0.15 ? 'needleleaved' : 'broadleaved',
          source: 'park',
        };
        found.push({ tree, d });
      }
    }
  }
  found.sort((a, b) => a.d - b.d);
  return found.slice(0, budget).map((f) => f.tree);
}

/** A frame that plants are picked by in place of their city's: metres too, but the same for every city, so
 * that two builds round different places have the same trees (src/earth/). */
export interface PlantFrame {
  to(p: Vec2): Vec2;
  from(p: Vec2): Vec2;
}

/** `groveParts`, its grid and its noise laid in the frame; what goes in and comes out is the city's. */
export function* grovesIn(
  { to, from }: PlantFrame,
  ...[features, focus, radiusM, clear, built, existing, budget]: Parameters<typeof groveParts>
): Generator<undefined, Tree[]> {
  const moved = features.flatMap((f) =>
    f.kind === 'area' && f.class !== 'building'
      ? [{ ...f, rings: f.rings.map((ring) => ring.map(to)) }]
      : [],
  );
  const trees = yield* groveParts(
    moved,
    to(focus),
    radiusM,
    (p, radius) => clear(from(p), radius),
    built &&
      ((x, y) => {
        const p = from({ x, y });
        return built(p.x, p.y);
      }),
    existing.map((tree) => ({ ...tree, pos: to(tree.pos) })),
    budget,
  );
  return trees.map((tree) => ({ ...tree, pos: from(tree.pos) }));
}
