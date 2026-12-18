import {
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { style } from '../render/style';
import type { TreeKit } from '../render/lighting';

// The model city's trees up close (docs/decisions/2026-12-09-model-city-style.md): a trunk that
// forks into limbs and branches, with leaf clusters at the branch tips so the wood shows between
// them, or bare twigs in winter; conifers as tiers of whorls round a visible stem. In the kit's
// unit: one tree height tall from the ground and one crown radius wide, as the instances scale it.

type Params = {
  /** Where the limbs leave the trunk, in tree heights. */
  fork: number;
  /** Limbs, their elevation (radians above level) and reach (crown radii). */
  limbs: number;
  rise: [number, number];
  reach: number;
  /** A leaf cluster's radius and its height over its width (the instance stretches y). */
  cluster: number;
  flat: number;
  /** The crown's top, in tree heights. */
  top: number;
};

const broadleaves: Partial<Record<TreeKit, Params>> = {
  // The instance stretches y by the tree's height and x by its crown radius, so limbs read far
  // steeper than these angles; they are set low.
  round: {
    fork: 0.32,
    limbs: 5,
    rise: [0.3, 0.62],
    reach: 0.78,
    cluster: 0.5,
    flat: 0.4,
    top: 0.94,
  },
  spreading: {
    fork: 0.36,
    limbs: 6,
    rise: [0.18, 0.45],
    reach: 1.0,
    cluster: 0.52,
    flat: 0.3,
    top: 0.92,
  },
  columnar: {
    fork: 0.22,
    limbs: 5,
    rise: [0.85, 1.15],
    reach: 0.46,
    cluster: 0.36,
    flat: 0.5,
    top: 0.96,
  },
  umbrella: {
    fork: 0.6,
    limbs: 5,
    rise: [0.12, 0.32],
    reach: 1.0,
    cluster: 0.46,
    flat: 0.22,
    top: 0.94,
  },
};

/** The kits drawn with branches up close: the broadleaves and the two conifers. */
export const branchedKits = new Set<TreeKit>([
  ...(Object.keys(broadleaves) as TreeKit[]),
  'cone',
  'cypress',
]);

const up = new Vector3(0, 1, 0);
/** A tapered, open-ended limb from `a` to `b`, radii `ra` at a and `rb` at b. */
function limb(a: Vector3, b: Vector3, ra: number, rb: number, sides = 5) {
  const d = new Vector3().subVectors(b, a);
  const g = new CylinderGeometry(rb, ra, d.length(), sides, 1, true);
  g.deleteAttribute('uv');
  g.translate(0, d.length() / 2, 0);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(up, d.normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}

/** A deterministic sequence in [0, 1). */
function sequence(seed: number) {
  let k = seed;
  return () => {
    const x = Math.sin(++k * 127.1 + seed * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
}

function cluster(c: Vector3, r: number, flat: number, seed: number) {
  let g: BufferGeometry = new IcosahedronGeometry(1, 1);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const pos = g.getAttribute('position'),
    p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const bump = 0.85 + 0.3 * (Math.sin(p.x * 5.1 + seed) * Math.sin(p.y * 4.3 - seed) * 0.5 + 0.5);
    p.multiplyScalar(bump);
    pos.setXYZ(i, c.x + p.x * r, c.y + p.y * r * flat, c.z + p.z * r);
  }
  g.computeVertexNormals();
  return g;
}

/** Paints a part one colour, or shades it from underneath to the top when `leaf`. */
function paint(g: BufferGeometry, colour: Color, leaf = false) {
  const pos = g.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    if (leaf) {
      const top = Math.min(1, Math.max(0, (pos.getY(i) - 0.4) / 0.55));
      c.setScalar(0.5 + 0.6 * top);
    } else c.copy(colour);
    c.toArray(colors, i * 3);
  }
  g.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return g;
}

function broadleaf(kit: TreeKit, p: Params, bare: boolean) {
  const rand = sequence(kit.length * 7.3 + (bare ? 1 : 0));
  const wood: BufferGeometry[] = [],
    leaves: BufferGeometry[] = [];
  const base = new Vector3(0, 0, 0),
    fork = new Vector3(0, p.fork, 0);
  wood.push(limb(base, fork, 0.075, 0.055, 6));
  // A leader on up through the crown.
  const crown = new Vector3(0, p.top - 0.12, 0);
  wood.push(limb(fork, crown, 0.05, 0.018));
  const tips: Vector3[] = [crown];
  for (let i = 0; i < p.limbs; i++) {
    const azimuth = ((i + rand() * 0.6) / p.limbs) * Math.PI * 2;
    const rise = p.rise[0] + (p.rise[1] - p.rise[0]) * rand();
    const out = new Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    const start = fork.clone().addScaledVector(up, rand() * 0.08);
    const length = p.reach * (0.75 + 0.3 * rand());
    const dir = out.clone().multiplyScalar(Math.cos(rise)).addScaledVector(up, Math.sin(rise));
    const end = start.clone().addScaledVector(dir, length);
    end.y = Math.min(end.y, p.top - 0.08);
    wood.push(limb(start, end, 0.045, 0.016));
    // Two branches from two thirds along, turned either way.
    const mid = start.clone().lerp(end, 0.62);
    for (const turn of [-0.55, 0.55]) {
      const a = azimuth + turn + (rand() - 0.5) * 0.3;
      const bdir = new Vector3(Math.cos(a), 0, Math.sin(a))
        .multiplyScalar(Math.cos(rise * 0.8))
        .addScaledVector(up, Math.sin(rise * 0.8) + 0.25);
      const tip = mid.clone().addScaledVector(bdir.normalize(), length * 0.45);
      tip.y = Math.min(tip.y, p.top - 0.06);
      wood.push(limb(mid, tip, 0.02, 0.008, 4));
      tips.push(tip);
      if (bare)
        // Twigs: three short ones from each branch tip, fanning out and up.
        for (let t = 0; t < 3; t++) {
          const ta = a + (t - 1) * 0.7;
          const tdir = new Vector3(Math.cos(ta), 0.9 + rand() * 0.6, Math.sin(ta)).normalize();
          wood.push(
            limb(tip, tip.clone().addScaledVector(tdir, 0.16 + rand() * 0.08), 0.008, 0.003, 3),
          );
        }
    }
    tips.push(end);
    // A cluster partway out too, so the crown is full from the fork up, with gaps.
    if (!bare) tips.push(start.clone().lerp(end, 0.45).addScaledVector(up, 0.04));
  }
  const trunk = new Color(style.vegetation.trunk);
  const parts = wood.map((g) => paint(g, trunk));
  if (!bare)
    tips.forEach((tip, i) => {
      const r = p.cluster * (0.8 + 0.35 * rand()) * (i === 0 ? 1.15 : 1);
      leaves.push(paint(cluster(tip, r, p.flat, i * 1.9 + kit.length), trunk, true));
    });
  return [...parts, ...leaves];
}

function conifer(kit: 'cone' | 'cypress') {
  // A spruce's boughs from near the ground; a cypress a narrow column of them.
  const tiers = kit === 'cone' ? 7 : 8;
  const [bottom, radius, taper] = kit === 'cone' ? [0.1, 0.95, 0.86] : [0.08, 0.38, 0.6];
  const trunk = new Color(style.vegetation.trunk);
  const parts = [paint(limb(new Vector3(), new Vector3(0, 0.98, 0), 0.06, 0.02, 5), trunk)];
  const span = 1 - bottom;
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    // Each whorl a short, wide cone, narrower toward the top, overlapping the next.
    const r = radius * (1 - t * taper);
    const h = (span / tiers) * 1.8;
    const y = bottom + t * span + h / 2;
    const g = new ConeGeometry(r, h, 10, 1, true);
    g.deleteAttribute('uv');
    g.rotateY(i * 1.3);
    g.translate(0, y, 0);
    const pos = g.getAttribute('position');
    // The lower rim ragged, boughs out and in, each drooping at its tip.
    for (let v = 0; v < pos.count; v++)
      if (pos.getY(v) < y - h / 4) {
        const a = Math.atan2(pos.getZ(v), pos.getX(v));
        const bough = Math.sin(a * 5 + i * 1.7) * 0.5 + 0.5;
        const k = 0.88 + 0.26 * bough;
        pos.setX(v, pos.getX(v) * k);
        pos.setZ(v, pos.getZ(v) * k);
        pos.setY(v, pos.getY(v) - (0.015 + 0.035 * bough) * (1 - t));
      }
    g.computeVertexNormals();
    parts.push(paint(g, trunk, true));
  }
  return parts;
}

const cache = new Map<string, BufferGeometry>();

/** A kit's branched tree in its unit, with vertex colour: the wood its own, the leaves shaded
 * from underneath to the top (the instance colour tints both, as it does the kit). */
export function branchedGeometry(kit: TreeKit, bare: boolean) {
  const key = `${kit}/${bare}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const params = broadleaves[kit];
  const parts =
    kit === 'cone' || kit === 'cypress'
      ? conifer(kit)
      : params
        ? broadleaf(kit, params, bare)
        : undefined;
  if (!parts) throw new Error(`no branched tree for ${kit}`);
  for (const g of parts)
    for (const name of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'color'].includes(name)) g.deleteAttribute(name);
    }
  const indexed = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const geometry = mergeGeometries(indexed, false)!;
  for (const g of new Set([...parts, ...indexed])) g.dispose();
  geometry.computeBoundingSphere();
  cache.set(key, geometry);
  return geometry;
}
