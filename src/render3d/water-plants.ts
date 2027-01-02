import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshDepthMaterial,
  MeshLambertMaterial,
  Quaternion,
  RGBADepthPacking,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Vec2 } from '../geo/vec2';
import { preparePolygon } from '../geo/polyline';
import { mix32, type Season } from '../render/lighting';
import { style } from '../render/style';
import { leafy } from './crowns';
import { modelShrub, valueNoise } from './ground-cover';
import { shrubMeshes } from './shrubs';
import type { WaterLevel } from './water';
import { finish } from './steps';

// The model city's water plants (docs/decisions/2026-12-09-model-city-style.md), as a painted
// park's pond has them: lily pads in drifts on still water a few metres out from the bank, with a
// flower here and there; reeds in clumps along the water's edge; round-crowned trees over the
// bank. Where they grow comes from noise over the world, so a rebuild keeps them.

/** Still water takes lily pads: a pond or a lake, not a river (a long, narrow body). */
function ringStats(ring: readonly Vec2[]) {
  let area = 0,
    perimeter = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    area += p.x * q.y - q.x * p.y;
    perimeter += Math.hypot(q.x - p.x, q.y - p.y);
  });
  return { area: Math.abs(area) / 2, perimeter };
}

export function stillWater(ring: readonly Vec2[]) {
  const { area, perimeter } = ringStats(ring);
  // The perimeter squared over 4π times the area: 1 for a disc, about 3 for a pond with bays, tens
  // for a river.
  return area > 40 && area < 400_000 && (perimeter * perimeter) / (4 * Math.PI * area) < 9;
}

/** Water the map tags as built (a fountain, a pool, a harbour) takes no plants; flowing water no lilies. */
const formal = new Set([
  'fountain',
  'reflecting_pool',
  'swimming_pool',
  'basin',
  'wastewater',
  'harbour',
  'dock',
  'marina',
  'lock',
]);
const flowing = new Set(['river', 'canal', 'stream', 'ditch', 'drain', 'rapids']);

/** A mapped area: the water's kinds, and the piers that reeds and pads keep out from under. */
export interface MappedArea {
  class: string;
  sub?: string;
  rings: Vec2[][];
}

/** What grows on `level`, by the mapped water inside it (its largest) and else its shape: 'still'
 * (lilies, reeds, willows), 'flowing' (reeds and willows) or 'none'. */
export function waterKind(level: WaterLevel, mapped: readonly MappedArea[]) {
  let sub: string | undefined,
    best = 0;
  for (const water of mapped) {
    if (water.class !== 'water') continue;
    const ring = water.rings[0];
    if (!ring?.length) continue;
    let x = 0,
      y = 0,
      area = 0;
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      x += p.x;
      y += p.y;
      area += p.x * q.y - q.x * p.y;
    });
    const centre = { x: x / ring.length, y: y / ring.length };
    if (Math.abs(area) > best && inWater(level, centre)) {
      best = Math.abs(area);
      sub = water.sub;
    }
  }
  if (sub && formal.has(sub)) return 'none';
  if (sub && flowing.has(sub)) return 'flowing';
  return stillWater(level.ring) ? 'still' : 'flowing';
}

const inWater = (level: WaterLevel, p: Vec2) =>
  inside(level.ring)(p) && !(level.holes ?? []).some((hole) => inside(hole)(p));
/** Whether a point is in a ring, prepared for the many a bank asks about. */
const prepared = new WeakMap<readonly Vec2[], (p: Vec2) => boolean>();
const inside = (ring: readonly Vec2[]) =>
  prepared.get(ring) ?? prepared.set(ring, preparePolygon([...ring, ring[0]!])).get(ring)!;

export interface WaterPlantSpots {
  pads: { pos: Vec2; y: number; r: number; turn: number; flower: boolean }[];
  reeds: { pos: Vec2; y: number; size: number; turn: number }[];
  willows: { pos: Vec2; y: number; heightM: number; crownM: number }[];
  /** Bank shrubs: a thicket between the reeds and the willows. */
  shrubs: { pos: Vec2; y: number; r: number }[];
}

/** Where the water plants stand within `radiusM` of `focus`: a walk along every bank, a step a
 * metre and a bit. `clear(p, r)` says where a willow's trunk may stand on land; `groundAt(x, y)` the
 * ground's height; `mapped` the map's water areas, which say what kind of water each body is
 * (`waterKind`), its piers, and the beaches where nothing grows (src/earth); `built(x, y)` the share
 * built up round a point (no reeds or willows on a city quay). Reeds grow only off a soft bank, where
 * the ground inland is open. */
export const waterPlantSpots = (...args: Parameters<typeof waterPlantParts>) =>
  finish(waterPlantParts(...args));

/** `waterPlantSpots`, a little at a time (steps.ts). */
export function* waterPlantParts(
  levels: readonly WaterLevel[],
  focus: Vec2,
  radiusM: number,
  clear: (p: Vec2, radius: number) => boolean,
  groundAt: (x: number, y: number) => number,
  mapped: readonly MappedArea[] = [],
  built?: (x: number, y: number) => number,
): Generator<undefined, WaterPlantSpots> {
  const spots: WaterPlantSpots = { pads: [], reeds: [], willows: [], shrubs: [] };
  const willowCells = new Set<string>();
  const decks = mapped.filter((f) => f.sub === 'pier' && f.rings[0]?.length);
  const onDeck = (p: Vec2) => decks.some((f) => inside(f.rings[0]!)(p));
  const beaches = mapped.filter(
    (f) => f.class === 'landuse' && f.sub !== 'pier' && f.rings[0]?.length,
  );
  const onBeach = (p: Vec2) => beaches.some((f) => inside(f.rings[0]!)(p));
  const step = 1.3;
  for (const level of levels) {
    if (
      level.maxX < focus.x - radiusM ||
      level.minX > focus.x + radiusM ||
      level.maxY < focus.y - radiusM ||
      level.minY > focus.y + radiusM
    )
      continue;
    const kind = waterKind(level, mapped);
    if (kind === 'none') continue;
    const still = kind === 'still';
    // A willow wants a pond or a stream bank, not a garden pool; reeds a little water at least.
    const { area } = ringStats(level.ring);
    const willowWater = area > 400,
      reedWater = area > 120;
    const surface = (p: Vec2) => level.levelAt?.(p.x, p.y) ?? level.y;
    for (const ring of [level.ring, ...(level.holes ?? [])])
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!,
          b = ring[(i + 1) % ring.length]!;
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < 0.5) continue;
        const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
        // The normal into the water: the side whose point half a metre off the edge is wet.
        let inward = { x: -along.y, y: along.x };
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (Math.hypot(mid.x - focus.x, mid.y - focus.y) > radiusM + length) continue;
        yield;
        if (!inWater(level, { x: mid.x + inward.x * 0.5, y: mid.y + inward.y * 0.5 }))
          inward = { x: -inward.x, y: -inward.y };
        for (let t = 0, n = 1; t < length; t += step, n++) {
          // A long edge of a large water takes long: each look at the ring is as long as the ring.
          if (n % 8 === 0) yield;
          const x0 = a.x + along.x * t,
            y0 = a.y + along.y * t;
          if (Math.hypot(x0 - focus.x, y0 - focus.y) > radiusM) continue;
          let h = mix32((Math.imul(Math.round(x0 * 4), 0x9e3779b1) ^ Math.round(y0 * 4)) >>> 0);
          const u = () => (h = mix32(h + 0x6d2b79f5)) / 4294967296;
          const at = (out: number, side: number) => ({
            x: x0 + inward.x * out + along.x * side,
            y: y0 + inward.y * out + along.y * side,
          });
          // Reeds: clumps on the water's edge, in stands along the bank.
          const reedy = valueNoise(x0 / 18 + 3.1, y0 / 18 - 7.3);
          // Only off a soft bank: open ground a metre and a half inland, not a quay's walk or a
          // street, and not in town; and not under a pier.
          const soft =
            clear(at(-1.5, 0), 0.4) &&
            (built?.(x0, y0) ?? 0) < 0.3 &&
            !onDeck(at(0.5, 0)) &&
            !onBeach(at(-1.5, 0));
          if (reedWater && soft && reedy > 0.36) {
            // A stand: one to three clumps a step, more where the noise is high, in a band from
            // half a metre inland to a metre and a half out.
            const clumps = 1 + Math.floor(u() * (1 + 2.5 * (reedy - 0.36)));
            for (let k = 0; k < clumps; k++) {
              const p = at(-0.5 + 2 * u(), (u() - 0.5) * step);
              const wet = inWater(level, p);
              spots.reeds.push({
                pos: p,
                y: wet ? surface(p) - 0.15 : groundAt(p.x, p.y),
                size: 1.1 + 0.8 * u() * (0.5 + reedy),
                turn: u() * Math.PI * 2,
              });
            }
          }
          // Lily pads: drifts on still water from a metre or so out, wider where the noise is high.
          const lily = valueNoise(x0 / 16 - 11.7, y0 / 16 + 4.9);
          if (still && lily > 0.34) {
            const drift = (lily - 0.34) / 0.66;
            const count = 2 + Math.floor(u() * (3 + 10 * drift));
            for (let k = 0; k < count; k++) {
              const out = 1.2 + u() * (3 + 14 * drift);
              const p = at(out, (u() - 0.5) * step);
              // Clear of every bank by a metre, corners and narrows too.
              if (
                ![
                  [0, 0],
                  [1, 0],
                  [-1, 0],
                  [0, 1],
                  [0, -1],
                ].every(([dx, dy]) => inWater(level, { x: p.x + dx!, y: p.y + dy! })) ||
                onDeck(p)
              )
                continue;
              spots.pads.push({
                pos: p,
                y: surface(p) + 0.03,
                r: 0.45 + 0.55 * u(),
                turn: u() * Math.PI * 2,
                flower: u() < 0.1,
              });
            }
          }
          // Bank shrubs: a thicket a metre or four inland along a soft bank, by their own noise.
          const thicket = valueNoise(x0 / 22 - 5.7, y0 / 22 + 13.1);
          if (soft && reedWater && thicket > 0.45 && u() < 0.7) {
            const p = at(-(1.2 + 3 * u()), (u() - 0.5) * step);
            const r = 0.6 + 0.9 * u() * (0.5 + thicket);
            if (!levels.some((l) => inWater(l, p)) && clear(p, r * 0.6))
              spots.shrubs.push({ pos: p, y: groundAt(p.x, p.y), r });
          }
          // Bank trees (willows by name): on the bank, a few metres from the water, apart.
          const willowy = valueNoise(x0 / 45 + 9.3, y0 / 45 + 2.1);
          if (willowWater && willowy > 0.42 && u() < 0.16) {
            const p = at(-(2.5 + 2.5 * u()), 0);
            const cell = `${Math.floor(p.x / 8)},${Math.floor(p.y / 8)}`;
            if (willowCells.has(cell)) continue;
            if ((built?.(p.x, p.y) ?? 0) > 0.3) continue;
            if (levels.some((l) => inWater(l, p)) || !clear(p, 1.2) || onBeach(p)) continue;
            for (let dx = -1; dx <= 1; dx++)
              for (let dy = -1; dy <= 1; dy++)
                willowCells.add(`${Math.floor(p.x / 8) + dx},${Math.floor(p.y / 8) + dy}`);
            spots.willows.push({
              pos: p,
              y: groundAt(p.x, p.y),
              heightM: 8 + 5 * u(),
              crownM: 8 + 4 * u(),
            });
          }
        }
      }
  }
  return spots;
}

/** A lily pad: a disc of unit radius with its notch, flat, lighter at the rim. */
function padGeometry() {
  const n = 14,
    notch = 0.42;
  const positions = [0, 0, 0],
    colours = [0.82, 0.82, 0.82];
  for (let i = 0; i <= n; i++) {
    const a = notch / 2 + (i / n) * (Math.PI * 2 - notch);
    positions.push(Math.cos(a), 0, Math.sin(a));
    colours.push(1, 1, 1);
  }
  const index: number[] = [];
  for (let i = 1; i <= n; i++) index.push(0, i + 1, i);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new Float32BufferAttribute(colours, 3));
  g.setAttribute(
    'normal',
    new Float32BufferAttribute(
      positions.map((_, i) => (i % 3 === 1 ? 1 : 0)),
      3,
    ),
  );
  g.setIndex(index);
  return g;
}

/** A clump of reeds a metre and a half tall: thin blades leaning out, darker at the foot, and a
 * few brown seed heads. */
function reedGeometry() {
  const parts: BufferGeometry[] = [];
  let h = 0x2545f491;
  const u = () => (h = mix32(h + 0x6d2b79f5)) / 4294967296;
  const positions: number[] = [],
    colours: number[] = [];
  for (let i = 0; i < 24; i++) {
    const a = u() * Math.PI * 2,
      lean = 0.1 + 0.25 * u(),
      tall = 0.9 + 0.6 * u(),
      w = 0.04 + 0.035 * u();
    const bx = Math.cos(a) * 0.3 * u(),
      bz = Math.sin(a) * 0.3 * u();
    const side = { x: -Math.sin(a) * w, z: Math.cos(a) * w };
    const tip = { x: bx + Math.cos(a) * lean, y: tall, z: bz + Math.sin(a) * lean };
    positions.push(bx - side.x, 0, bz - side.z, bx + side.x, 0, bz + side.z, tip.x, tip.y, tip.z);
    colours.push(0.55, 0.6, 0.5, 0.55, 0.6, 0.5, 1, 1, 0.92);
  }
  const blades = new BufferGeometry();
  blades.setAttribute('position', new Float32BufferAttribute(positions, 3));
  blades.setAttribute('color', new Float32BufferAttribute(colours, 3));
  blades.computeVertexNormals();
  parts.push(blades);
  for (let i = 0; i < 3; i++) {
    const a = u() * Math.PI * 2;
    const head = new CylinderGeometry(0.03, 0.03, 0.18, 5).translate(
      Math.cos(a) * 0.12,
      1.05 + 0.3 * u(),
      Math.sin(a) * 0.12,
    );
    head.deleteAttribute('uv');
    const n = head.getAttribute('position').count;
    head.setAttribute(
      'color',
      new Float32BufferAttribute(
        Array.from({ length: n * 3 }, (_, k) => [0.62, 0.42, 0.26][k % 3]!),
        3,
      ),
    );
    parts.push(head.toNonIndexed());
    head.dispose();
  }
  const geometry = mergeGeometries(parts, false)!;
  for (const g of parts) g.dispose();
  return geometry;
}

/** A bank tree in its unit (one tree height tall, one crown radius wide): a short trunk under a
 * rounded crown of a few overlapping blobs, lighter toward the top. */
export function willowGeometry() {
  const trunk = new CylinderGeometry(0.035, 0.065, 0.6, 6).translate(0, 0.3, 0);
  trunk.deleteAttribute('uv');
  const bark = new Color(style.vegetation.trunk);
  trunk.setAttribute(
    'color',
    new Float32BufferAttribute(
      Array.from(
        { length: trunk.getAttribute('position').count * 3 },
        (_, k) => [bark.r, bark.g, bark.b][k % 3]!,
      ),
      3,
    ),
  );
  // The crown: a few overlapping blobs, as the other trees' puffy crowns are, a big one in the
  // middle, five round it and one on top. The unit is twice as tall as it is wide in a tree, so a
  // blob's height is about half its width here to look round.
  const blobs: [number, number, number, number][] = [
    [0, 0.66, 0, 0.55],
    [0.1, 0.8, -0.06, 0.4],
  ];
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.4 * Math.sin(k * 2.3);
    const d = 0.42 + 0.06 * Math.sin(k * 1.7);
    blobs.push([
      Math.cos(a) * d,
      0.6 + 0.08 * Math.sin(k * 3.1),
      Math.sin(a) * d,
      0.38 + 0.06 * Math.cos(k * 2.9),
    ]);
  }
  const lobes = blobs.map(([x, y, z, r]) => {
    const g = new SphereGeometry(r, 14, 9);
    g.deleteAttribute('uv');
    g.scale(1, 0.52, 1).translate(x, y, z);
    const pos = g.getAttribute('position');
    const colours: number[] = [];
    // Lighter toward the crown's top, darker underneath.
    for (let i = 0; i < pos.count; i++)
      colours.push(
        ...Array(3).fill(0.78 + 0.32 * Math.min(1, Math.max(0, (pos.getY(i) - 0.42) / 0.56))),
      );
    g.setAttribute('color', new Float32BufferAttribute(colours, 3));
    return g;
  });
  const crown = mergeGeometries(
    lobes.map((g) => g.toNonIndexed()),
    false,
  )!;
  for (const g of lobes) g.dispose();
  const parts = [trunk.toNonIndexed(), crown];
  for (const g of parts) g.deleteAttribute('normal');
  const geometry = mergeGeometries(parts, false)!;
  geometry.computeVertexNormals();
  for (const g of [trunk, crown, ...parts]) g.dispose();
  return geometry;
}

const tones = {
  pad: { summer: [0x5f8f3c, 0x6e9c45, 0x4f7f37, 0x7aa24c], autumn: [0x8c8a3c, 0x9a7c3a, 0x7a843a] },
  reed: {
    summer: [0x6f9446, 0x7f9c4e, 0x5f843f],
    autumn: [0x9c9452, 0xa58e4c, 0x8a8c4a],
    winter: [0xb49e6e, 0xa48e62, 0xbca978],
  },
  willow: { summer: [0x9cbb58, 0x8fb04e, 0xa8c264], winter: [0xc2a65a, 0xb49a52] },
  flower: [0xe995b8, 0xf2e9e0, 0xeaa2c4],
};

/** The water plants as instanced meshes under one group, drawn as the model city's trees.
 * Lily pads and flowers die back in winter; reeds turn straw; willows keep their golden twigs. */
export function buildWaterPlants(spots: WaterPlantSpots, season: Season) {
  const group = new Group();
  group.name = 'water plants';
  const winter = season === 'winter',
    autumn = season === 'autumn';
  const m = new Matrix4(),
    q = new Quaternion(),
    up = new Vector3(0, 1, 0),
    s = new Vector3(),
    p = new Vector3(),
    colour = new Color();
  const pick = (list: readonly number[], x: number, y: number) =>
    list[
      mix32((Math.imul(Math.round(x * 7), 0x9e3779b1) ^ Math.round(y * 7)) >>> 0) % list.length
    ]!;
  const meshes: InstancedMesh[] = [];
  const instanced = (
    geometry: BufferGeometry,
    material: MeshLambertMaterial,
    count: number,
    name: string,
  ) => {
    const mesh = new InstancedMesh(geometry, material, count);
    mesh.name = name;
    mesh.receiveShadow = true;
    group.add(mesh);
    meshes.push(mesh);
    return mesh;
  };

  const pads = winter ? [] : spots.pads;
  if (pads.length) {
    const mesh = instanced(
      padGeometry(),
      new MeshLambertMaterial({ vertexColors: true }),
      pads.length,
      'lily pads',
    );
    pads.forEach((pad, i) => {
      m.compose(
        p.set(pad.pos.x, pad.y, pad.pos.y),
        q.setFromAxisAngle(up, pad.turn),
        s.set(pad.r, 1, pad.r),
      );
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(
        i,
        colour.setHex(pick(autumn ? tones.pad.autumn : tones.pad.summer, pad.pos.x, pad.pos.y)),
      );
    });
    const flowers = season === 'summer' ? pads.filter((pad) => pad.flower) : [];
    if (flowers.length) {
      const bloom = new IcosahedronGeometry(1, 0);
      bloom.deleteAttribute('uv');
      const blooms = instanced(bloom, new MeshLambertMaterial(), flowers.length, 'lily flowers');
      flowers.forEach((pad, i) => {
        m.compose(
          p.set(
            pad.pos.x + Math.cos(pad.turn) * pad.r * 0.3,
            pad.y + 0.05,
            pad.pos.y + Math.sin(pad.turn) * pad.r * 0.3,
          ),
          q.identity(),
          s.set(0.13, 0.08, 0.13),
        );
        blooms.setMatrixAt(i, m);
        blooms.setColorAt(i, colour.setHex(pick(tones.flower, pad.pos.x, pad.pos.y)));
      });
    }
  }

  if (spots.reeds.length) {
    const mesh = instanced(
      reedGeometry(),
      new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
      spots.reeds.length,
      'reeds',
    );
    mesh.castShadow = true;
    const list = winter ? tones.reed.winter : autumn ? tones.reed.autumn : tones.reed.summer;
    spots.reeds.forEach((reed, i) => {
      m.compose(
        p.set(reed.pos.x, reed.y, reed.pos.y),
        q.setFromAxisAngle(up, reed.turn),
        s.setScalar(reed.size),
      );
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, colour.setHex(pick(list, reed.pos.x, reed.pos.y)));
    });
  }

  if (spots.willows.length) {
    const material = leafy(new MeshLambertMaterial({ vertexColors: true }), false, true);
    const mesh = instanced(willowGeometry(), material, spots.willows.length, 'willows');
    mesh.castShadow = true;
    mesh.customDepthMaterial = leafy(
      new MeshDepthMaterial({ depthPacking: RGBADepthPacking }),
      false,
      true,
      true,
    );
    const list = winter ? tones.willow.winter : tones.willow.summer;
    spots.willows.forEach((willow, i) => {
      m.compose(
        p.set(willow.pos.x, willow.y, willow.pos.y),
        q.setFromAxisAngle(up, willow.heightM),
        s.set(willow.crownM / 2, willow.heightM, willow.crownM / 2),
      );
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, colour.setHex(pick(list, willow.pos.x, willow.pos.y)));
    });
  }
  // Bank shrubs, in the seasons' shrub colours, painted as the crowns are.
  const bank = shrubMeshes(
    spots.shrubs.map((b) => ({
      at: new Vector3(b.pos.x, b.y, b.pos.y),
      r: b.r,
      ...modelShrub(season, valueNoise(b.pos.x * 0.37 + 1.7, b.pos.y * 0.41 - 3.3)),
    })),
    leafy(new MeshLambertMaterial(), false, false),
  );
  for (const mesh of bank.meshes) group.add(mesh);
  for (const mesh of meshes) mesh.computeBoundingSphere();
  return {
    group,
    counts: {
      pads: pads.length,
      reeds: spots.reeds.length,
      willows: spots.willows.length,
      shrubs: spots.shrubs.length,
    },
    dispose() {
      const shrubMaterial = bank.meshes[0]?.material as MeshLambertMaterial | undefined;
      bank.dispose();
      shrubMaterial?.dispose();
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        (mesh.material as MeshLambertMaterial).dispose();
        mesh.customDepthMaterial?.dispose();
        mesh.dispose();
      }
    },
  };
}
