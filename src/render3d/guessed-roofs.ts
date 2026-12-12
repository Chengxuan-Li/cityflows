import { BufferGeometry, Float32BufferAttribute, Group, Mesh, type Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildingSeed } from '../render/lighting';
import type { City } from '../schema';
import { buildingPieces, buildRoof } from './roofs';
import { finish } from './steps';

// The model city's guessed roofs (docs/decisions/2026-12-09-model-city-style.md). Most small
// buildings in the map carry no roof shape, so they draw flat; in an old town that reads as a
// field of grey slabs where the eye expects tiled gables. Near the camera, the model city puts a
// gabled or hipped roof on a share of the small untagged buildings, on top of their flat roof,
// built by the app's own roof code. Display only: the city data is not touched.

type Features = NonNullable<City['context']>['features'];
type Area = Extract<Features[number], { kind: 'area' }>;

const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** Building kinds that keep a flat roof: big sheds, halls and civic buildings. */
const flatKinds = new Set([
  'roof',
  'garage',
  'garages',
  'shed',
  'industrial',
  'warehouse',
  'retail',
  'commercial',
  'office',
  'supermarket',
  'church',
  'cathedral',
  'chapel',
  'hospital',
  'school',
  'university',
  'college',
  'parking',
  'train_station',
  'transportation',
  'hangar',
  'stadium',
  'sports_hall',
  'public',
  'civic',
  'government',
  'hotel',
  'apartments',
]);

/** The roof a piece is given, or undefined to keep it flat: one outline, 30 to 450 m², at most
 * 20 m tall, no roof shape in the map, not a hall or civic building; 85% of those, by the
 * outline's own hash so the choice holds across rebuilds. */
export function guessRoof(piece: Area) {
  if (piece.roof?.shape || piece.rings.length !== 1 || flatKinds.has(piece.sub ?? '')) return;
  const ring = piece.rings[0]!;
  const heightM = piece.heightM ?? (piece.levels === undefined ? 10 : piece.levels * 3);
  if (heightM > 20 || heightM < 4) return;
  let area = 0,
    longest = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    area += a.x * b.y - b.x * a.y;
    longest = Math.max(longest, Math.hypot(b.x - a.x, b.y - a.y));
  }
  area = Math.abs(area) / 2;
  if (area < 30 || area > 450 || longest < 4) return;
  const seed = buildingSeed(ring);
  const pick = hash(seed * 0.013);
  if (pick > 0.85) return;
  // A 40° pitch over the short side, roughly: the depth is the area over the longest edge.
  const depth = Math.min(area / longest, longest);
  const roofM = Math.min(6, Math.max(2, depth * 0.42));
  return { shape: pick < 0.22 ? ('hipped' as const) : ('gabled' as const), roofM, heightM, seed };
}

function attributes(geometry: BufferGeometry, colour: [number, number, number], seed: number) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (g !== geometry) geometry.dispose();
  for (const name of Object.keys(g.attributes))
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const count = g.getAttribute('position').count;
  const colours = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colours.set(colour, i * 3);
  g.setAttribute('color', new Float32BufferAttribute(colours, 3));
  g.setAttribute('windowInfo', new Float32BufferAttribute(new Float32Array(count * 3), 3));
  g.setAttribute('windowSeed', new Float32BufferAttribute(new Float32Array(count).fill(seed), 1));
  g.setAttribute('facade', new Float32BufferAttribute(new Float32Array(count * 4), 4));
  g.clearGroups();
  return g;
}

/** Guessed roofs on the buildings within `radiusM` of `focus`, drawn with `material` (the
 * scene's building material, so every style's building code reaches them). `features` keeps
 * the buildings that got none, for the roof props. */
export function guessedRoofs(...args: Parameters<typeof guessedRoofsSteps>) {
  return finish(guessedRoofsSteps(...args));
}

/** `guessedRoofs` a building at a time (steps.ts). */
export function* guessedRoofsSteps(
  features: Features,
  groundAt: (x: number, z: number) => number,
  focus: { x: number; y: number },
  radiusM: number,
  material: Material,
) {
  const parts: BufferGeometry[] = [];
  const kept: Features = [];
  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building' || !feature.rings[0]) {
      kept.push(feature);
      continue;
    }
    const c = feature.rings[0][0]!;
    if (Math.hypot(c.x - focus.x, c.y - focus.y) > radiusM) {
      kept.push(feature);
      continue;
    }
    yield;
    let base = Infinity;
    for (const p of feature.rings[0]) base = Math.min(base, groundAt(p.x, p.y));
    if (!Number.isFinite(base)) base = 0;
    let guessed = false;
    for (const piece of buildingPieces(feature as Area)) {
      const guess = guessRoof(piece);
      if (!guess) continue;
      const roof = buildRoof({
        ...piece,
        heightM: guess.heightM + guess.roofM,
        roof: { ...piece.roof, shape: guess.shape, heightM: guess.roofM },
      });
      if (roof.shape === 'flat' || roof.fallbackReason) {
        roof.roof.dispose();
        roof.infill.dispose();
        continue;
      }
      guessed = true;
      parts.push(attributes(roof.roof.translate(0, base, 0), [0.6, 0.6, 0.6], guess.seed));
      parts.push(attributes(roof.infill.translate(0, base, 0), [0.7, 0.66, 0.62], guess.seed));
    }
    if (!guessed) kept.push(feature);
  }
  const group = new Group();
  group.name = 'guessed-roofs';
  let mesh: Mesh | undefined;
  if (parts.length) {
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (merged) {
      mesh = new Mesh(merged, material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return {
    group,
    /** The features without a guessed roof: the roof props go on these. */
    kept,
    count: parts.length / 2,
    dispose() {
      mesh?.geometry.dispose();
      group.removeFromParent();
    },
  };
}
