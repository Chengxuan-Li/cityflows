import { childSeed, featureSeed, sequence } from '../geo/seed';
import {
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
} from 'three';
import type { Season } from '../render/lighting';
import type { City } from '../schema';
import { leafy } from './crowns';
import { modelExtra } from '../render/land-cover';
import { shrubMeshes, shrubShape, type Shrub, type ShrubShape, type ShrubWeights } from './shrubs';

// The diorama style's scene extras (docs/decisions/2026-12-08-map-styles.md): what grows below
// the trees. Shrub clumps along the edges of parks and in loose groups inside them, and flower beds
// in a few colours, all seeded by position so they hold still across frames and rebuilds. The
// season changes them: no flowers in winter and browner shrubs, more blossom in spring.

type Features = NonNullable<City['context']>['features'];
interface P {
  x: number;
  y: number;
}

function inside(ring: readonly P[], p: P) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      hit = !hit;
  }
  return hit;
}

const SHRUB: Record<Season, number[]> = {
  summer: [0x3f5238, 0x4a5d3f, 0x56663f, 0x384a35],
  spring: [0x4f6a3d, 0x5b7344, 0x46613a],
  autumn: [0x4a5a3a, 0x6b5a34, 0x7a4a2e, 0x55603c],
  winter: [0x4b4d40, 0x5a564a, 0x3c4636],
};
// Along an edge: more hedges and mounds, turned along it, fewer upright bushes.
const EDGE: ShrubWeights = {
  mound: 0.3,
  cluster: 0.2,
  columnar: 0.05,
  spreading: 0.15,
  hedge: 0.3,
};
const FLOWERS: Record<Season, number[]> = {
  summer: [0xd99aab, 0xe9e2da, 0xb3392c, 0xe0b45a],
  spring: [0xe3a7bb, 0xf0e6e6, 0xd98aa3, 0xe9d27a],
  autumn: [0xb3392c, 0xd08a3a],
  winter: [],
};

export interface GreeneryOptions {
  /** Where a shrub or bed of radius `r` may stand: off roads, paths, buildings, water and track
   * beds (render/vegetation.ts's clearance). */
  clear?: (p: P, r: number) => boolean;
  /** A style's own shrub colour, and shape if it has one, by a uniform value. */
  shrub?: (u: number) => { colour: number; shape?: ShrubShape };
  /** Where a loose group of shrubs may gather (a noise map's thickets); more are tried. */
  hub?: (p: P) => boolean;
  /** Paints the shrubs as the model city's crowns (crowns.ts `leafy`). */
  leafy?: boolean;
}

/** Shrubs and flower beds in the green areas within `radiusM` of `focus`. */
export function greenery(...args: Parameters<typeof greeneryParts>) {
  const parts = greeneryParts(...args);
  for (;;) {
    const next = parts.next();
    if (next.done) return next.value;
  }
}

/** TASK-529: `greenery`, yielding before each green area it plants (`Scene3D.buildCity`). */
export function* greeneryParts(
  features: Features,
  groundAt: (x: number, z: number) => number,
  focus: P,
  radiusM: number,
  season: Season,
  options: GreeneryOptions = {},
) {
  const { clear = () => true, hub: gathers } = options;
  const shrubLook = (u: number) =>
    options.shrub?.(u) ?? { colour: SHRUB[season][Math.floor(u * SHRUB[season].length)]! };
  const shrubs: Shrub[] = [],
    flowers: { at: Vector3; r: number; colour: number; turn: number }[] = [];
  // TASK-593: each area's shrubs and beds from its own seed, whatever its place in the list.
  let rand = sequence(1);
  const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)]!;
  const bloom = season === 'spring' ? 1.6 : season === 'autumn' ? 0.4 : 1;

  for (const f of features) {
    // No shrubs or beds on a sports pitch.
    // Shrubs and beds in parks and gardens, beds only on an open lawn (land-cover.ts).
    if (f.kind !== 'area' || !modelExtra(f, 'beds') || !f.rings[0]) continue;
    const shrubbed = modelExtra(f, 'shrubs');
    const ring = f.rings[0];
    const holes = f.rings.slice(1);
    const c = ring[0]!;
    if (Math.hypot(c.x - focus.x, c.y - focus.y) > radiusM) continue;
    let area = 0,
      minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      area += a.x * b.y - b.x * a.y;
      minX = Math.min(minX, a.x);
      maxX = Math.max(maxX, a.x);
      minY = Math.min(minY, a.y);
      maxY = Math.max(maxY, a.y);
    }
    area = Math.abs(area) / 2;
    if (area < 60) continue;
    yield;
    rand = sequence(childSeed(featureSeed(f), 'greenery'));
    const ok = (p: P) => inside(ring, p) && !holes.some((h) => inside(h, p));
    const at = (p: P) => new Vector3(p.x, groundAt(p.x, p.y), p.y);
    const sign = Math.sign(
      ring.reduce((s, a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        return s + a.x * b.y - b.x * a.y;
      }, 0),
    );
    let budget = 400;

    // Clumps along the edge, a step in from it, with gaps.
    for (let i = 0; shrubbed && i < ring.length && budget > 0; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      const nx = (-(b.y - a.y) / (l || 1)) * sign,
        ny = ((b.x - a.x) / (l || 1)) * sign;
      for (let s = 2; s < l - 2 && budget > 0; s += 3.5 + rand() * 3) {
        if (rand() < 0.45) continue;
        const t = s / l;
        const p = { x: a.x + (b.x - a.x) * t + nx * 1.8, y: a.y + (b.y - a.y) * t + ny * 1.8 };
        const r = 0.9 + rand() * 0.9;
        if (!ok(p) || !clear(p, r * 0.8)) continue;
        const look = shrubLook(rand());
        const shape = look.shape ?? shrubShape(p.x, p.y, EDGE);
        shrubs.push({
          at: at(p),
          r,
          colour: look.colour,
          shape,
          yaw: shape === 'hedge' ? -Math.atan2(b.y - a.y, b.x - a.x) : undefined,
        });
        budget--;
      }
    }
    const spot = () => {
      for (let t = 0; t < 10; t++) {
        const p = { x: minX + rand() * (maxX - minX), y: minY + rand() * (maxY - minY) };
        if (ok(p)) return p;
      }
      return undefined;
    };
    // Loose groups inside.
    for (
      let g = 0;
      shrubbed && g < Math.min(30, area / 500) * (gathers ? 3 : 1) && budget > 0;
      g++
    ) {
      const hub = spot();
      if (!hub || (gathers && !gathers(hub))) continue;
      for (let j = 0, n = 3 + Math.floor(rand() * 5); j < n && budget > 0; j++) {
        const p = { x: hub.x + (rand() - 0.5) * 7, y: hub.y + (rand() - 0.5) * 7 };
        const r = 0.8 + rand() * 1.1;
        if (!ok(p) || !clear(p, r * 0.8)) continue;
        shrubs.push({ at: at(p), r, ...shrubLook(rand()) });
        budget--;
      }
    }
    // Flower beds: one colour each.
    const palette = FLOWERS[season];
    for (let g = 0; palette.length && g < Math.min(16, (area / 1100) * bloom) && budget > 0; g++) {
      const hub = spot();
      if (!hub) continue;
      const colour = pick(palette);
      for (let j = 0, n = 8 + Math.floor(rand() * 10); j < n && budget > 0; j++) {
        const p = { x: hub.x + (rand() - 0.5) * 6, y: hub.y + (rand() - 0.5) * 4 };
        if (!ok(p) || !clear(p, 0.5)) continue;
        flowers.push({ at: at(p), r: 0.5 + rand() * 0.5, colour, turn: rand() });
        budget--;
      }
    }
  }

  // The model city's flower beds are low leafy bushes in flower, as in a painted park: a green
  // mound each, with blossoms of the bed's colour dotted over its top.
  const blossoms: { at: Vector3; colour: number }[] = [];
  if (options.leafy) {
    let h = 0x51ed27;
    const u = () => (h = (Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 4294967296;
    for (const f of flowers.splice(0)) {
      const r = f.r * 0.85;
      shrubs.push({ at: f.at, r, colour: 0x6f9c48, shape: 'mound' });
      for (let k = 0, n = 6 + Math.floor(10 * r); k < n; k++) {
        const a = u() * Math.PI * 2,
          d = Math.sqrt(u()) * r * 0.85;
        // On the mound's dome: higher in the middle.
        const y = r * 0.62 * Math.sqrt(Math.max(0, 1 - (d / r) ** 2)) + 0.04;
        blossoms.push({
          at: new Vector3(f.at.x + Math.cos(a) * d, f.at.y + y, f.at.z + Math.sin(a) * d),
          colour: f.colour,
        });
      }
    }
  }
  const bed = new CylinderGeometry(1, 1, 0.35, 8).translate(0, 0.17, 0);
  const material = new MeshLambertMaterial({ color: 0xffffff });
  const group = new Group();
  group.name = 'diorama-greenery';
  const shrubMaterial = options.leafy
    ? leafy(new MeshLambertMaterial({ color: 0xffffff }), false, false)
    : material;
  const bushes = shrubMeshes(shrubs, shrubMaterial);
  if (bushes.meshes.length) group.add(...bushes.meshes);
  let beds: InstancedMesh | undefined;
  if (flowers.length) {
    beds = new InstancedMesh(bed, material, flowers.length);
    const matrix = new Matrix4(),
      turn = new Quaternion(),
      up = new Vector3(0, 1, 0);
    flowers.forEach((item, i) => {
      turn.setFromAxisAngle(up, item.turn * Math.PI);
      beds!.setMatrixAt(i, matrix.compose(item.at, turn, new Vector3(item.r, item.r, item.r)));
      beds!.setColorAt(i, new Color(item.colour));
    });
    beds.castShadow = beds.receiveShadow = true;
    beds.frustumCulled = false;
    group.add(beds);
  }
  let blooms: InstancedMesh | undefined;
  const blossom = new IcosahedronGeometry(1, 0);
  if (blossoms.length) {
    blooms = new InstancedMesh(blossom, material, blossoms.length);
    blooms.name = 'blossoms';
    const matrix = new Matrix4(),
      size = new Vector3(0.09, 0.07, 0.09),
      still = new Quaternion();
    blossoms.forEach((b, i) => {
      blooms!.setMatrixAt(i, matrix.compose(b.at, still, size));
      blooms!.setColorAt(i, new Color(b.colour));
    });
    blooms.receiveShadow = true;
    blooms.frustumCulled = false;
    group.add(blooms);
  }
  return {
    group,
    dispose() {
      group.removeFromParent();
      bushes.dispose();
      blooms?.dispose();
      blossom.dispose();
      beds?.dispose();
      bed.dispose();
      material.dispose();
      shrubMaterial.dispose();
    },
  };
}
