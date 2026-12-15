import { BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, type Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildingSeed } from '../render/lighting';
import type { City, RoofShape } from '../schema';
import type { RoofSource } from './context';
import { ageOfStyle, boxCorners, industrialKinds, penthouseOf, styleBits } from './facade-style';
import { Parts, roofAccessories } from './roof-accessories';
import { finishFacade, greenRoofOf, roofFinish, type RoofRegion } from './roof-finish';
import { roofPlanKey, type ModelRoofInfo } from './rooftops';
import { buildRoof } from './roofs';

// The model city's guessed roofs (docs/decisions/2026-12-09-model-city-style.md). Most small
// buildings in the map carry no roof shape, so they draw flat; in an old town that reads as a
// field of grey slabs where the eye expects tiled gables. Near the camera, the model city puts a
// pitched roof on a share of the small untagged buildings, on top of their flat roof, built by the
// app's own roof code, in the finish roof-finish.ts picks (TASK-541). Display only: the city data
// is not touched.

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

type Shape = 'gabled' | 'hipped' | 'half-hipped' | 'gambrel' | 'pyramidal' | 'mansard' | 'skillion';

/** TASK-541: the houses' roof shapes by region (central Europe's half-hipped gables, Britain's
 * hips, North America's gambrels), and the share of the tall, deep ones that take a mansard. */
const regionShapes: Record<RoofRegion, Partial<Record<Shape, number>>> = {
  tile: { gabled: 0.62, hipped: 0.16, 'half-hipped': 0.18, gambrel: 0.04 },
  slate: { gabled: 0.55, hipped: 0.38, 'half-hipped': 0.04, gambrel: 0.03 },
  shingle: { gabled: 0.5, hipped: 0.32, gambrel: 0.14, 'half-hipped': 0.04 },
  neutral: { gabled: 0.6, hipped: 0.27, 'half-hipped': 0.09, gambrel: 0.04 },
};
const mansardShare: Record<RoofRegion, number> = {
  tile: 0.2,
  slate: 0.16,
  shingle: 0.06,
  neutral: 0.15,
};
/** The rise over the depth of a pitched roof: steep tiles, lower shingles. */
const regionPitch: Record<RoofRegion, number> = {
  tile: 0.46,
  slate: 0.4,
  shingle: 0.3,
  neutral: 0.42,
};

/** The roof a piece is given, or undefined to keep it flat: one outline, 30 to 450 m�, at most
 * 20 m tall, no roof shape in the map, not a hall or civic building; 85% of those, by the
 * outline's own hash so the choice holds across rebuilds.
 *
 * TASK-541: the shape follows the footprint, the height and the region: a lean-to on a narrow low
 * annex, a pyramid on a small square-ish one, a mansard on some of the tall deep ones, and the
 * region's mix of gabled, hipped, half-hipped and gambrel roofs on the rest. The pitch follows the
 * depth, as before, at the region's slope. */
export function guessRoof(piece: Area, region: RoofRegion = 'neutral') {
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
  // The depth is the area over the longest edge, roughly; the aspect, the longest edge over it.
  const depth = Math.min(area / longest, longest);
  const aspect = longest / depth;
  const u = hash(seed * 0.029 + 0.5);
  const shape: Shape =
    area < 90 && heightM <= 7 && aspect >= 1.6 && u < 0.55
      ? 'skillion'
      : aspect < 1.3 && area < 160 && u < 0.45
        ? 'pyramidal'
        : heightM >= 12 && area >= 150 && u < mansardShare[region]
          ? 'mansard'
          : weighted(regionShapes[region], hash(seed * 0.041 + 0.3));
  const slope = regionPitch[region] * (0.9 + 0.2 * hash(seed * 0.057 + 0.7));
  // A lean-to at some 15 degrees over the whole depth; a mansard about a storey and a half; a
  // gambrel's steep lower slopes a little taller than a gable over the same depth.
  const roofM =
    shape === 'skillion'
      ? Math.min(2.5, Math.max(0.6, depth * 0.27))
      : shape === 'mansard'
        ? Math.min(4.5, Math.max(2.8, depth * 0.33))
        : Math.min(
            shape === 'gambrel' ? 6.5 : 6,
            Math.max(2, depth * slope * (shape === 'gambrel' ? 1.1 : 1)),
          );
  return { shape, roofM, heightM, seed };
}

function weighted<T extends string>(weights: Partial<Record<T, number>>, u: number): T {
  const entries = Object.entries(weights) as [T, number][];
  let at = u * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [name, w] of entries) if ((at -= w) < 0) return name;
  return entries[entries.length - 1]![0];
}

/** The guessed roof over `source`'s piece, as the model city draws it (and lays snow on it), on
 * the piece's base: its roof and gable walls, or undefined where the piece keeps its flat roof. */
export function guessedRoof(source: RoofSource, region: RoofRegion) {
  const guess = guessRoof(source.piece, region);
  if (!guess) return undefined;
  const built = buildRoof({
    ...source.piece,
    heightM: guess.heightM + guess.roofM,
    roof: { ...source.piece.roof, shape: guess.shape, heightM: guess.roofM },
  });
  if (built.shape === 'flat' || built.fallbackReason) {
    built.roof.dispose();
    built.infill.dispose();
    return undefined;
  }
  built.roof.translate(0, source.base, 0);
  built.infill.translate(0, source.base, 0);
  return { built, guess };
}

/** The finish of the roof over `source` in the model city: by its outline's seed, so a building's
 * parts share one. */
export const finishOf = (source: RoofSource, shape: RoofShape, region: RoofRegion) =>
  roofFinish(
    source.piece,
    shape,
    region,
    buildingSeed(source.outline.rings[0]!),
    source.style ? ageOfStyle(source.style[1]) : undefined,
  );

const pitchedShapes = new Set<RoofShape>([
  'gabled',
  'hipped',
  'half-hipped',
  'pyramidal',
  'skillion',
  'mansard',
  'gambrel',
]);
const worship = new Set([
  'church',
  'cathedral',
  'chapel',
  'basilica',
  'mosque',
  'temple',
  'synagogue',
]);

/** How far from the centre of the model city's extras its roofs carry accessories: a chimney
 * is under a pixel beyond. */
export const accessoryRadiusM = 800;

/** The model city's roof over `source` (TASK-541): its guessed roof where it gets one, returned;
 * and, within `accessoryRadiusM` of `centre`, the accessories on that or on its mapped pitched
 * roof, into `parts` (TASK-543: and their footprints, one list per roof, into `footprints`). */
export function modelRoof(
  source: RoofSource,
  region: RoofRegion,
  sun: 1 | -1,
  parts: Parts,
  centre: { x: number; y: number },
  footprints?: { x: number; z: number }[][][],
) {
  const guessed = guessedRoof(source, region);
  const { piece, outline } = source;
  const sub = piece.sub ?? outline.sub;
  const corner = outline.rings[0]![0]!;
  if (
    worship.has(sub ?? '') ||
    Math.hypot(corner.x - centre.x, corner.y - centre.y) > accessoryRadiusM
  )
    return guessed;
  let triangles: ArrayLike<number> | undefined, shape: RoofShape | undefined;
  if (guessed) {
    triangles = guessed.built.roof.getAttribute('position').array;
    shape = guessed.built.shape;
  } else if (piece.roof && pitchedShapes.has(piece.roof.shape) && piece.sub !== 'roof') {
    const built = buildRoof(source.roof);
    built.infill.dispose();
    if (built.shape !== 'flat' && !built.fallbackReason) {
      triangles = built.roof.translate(0, source.base, 0).getAttribute('position').array;
      shape = built.shape;
    }
    built.roof.dispose();
  }
  if (triangles && shape) {
    parts.seed = buildingSeed(piece.rings[0]!);
    const placed = roofAccessories(
      {
        triangles,
        shape,
        sub,
        seed: parts.seed,
        finish: finishFacade(0, finishOf(source, shape, region)),
        sun,
        density: 1,
      },
      region,
      parts,
    );
    footprints?.push(placed);
  }
  return guessed;
}

/** TASK-543: a sawtooth roof over a works or shed (facade-style.ts industrialKinds) whose map
 * gives no roof shape: a near-rectangular single outline (filling 97 % of its bounding rectangle),
 * at least 1,200 m² and 20 m each way, 5 to 20 m tall; one in three such. Its teeth repeat along
 * the rectangle's side nearer north-south, every 7 to 9 m, the glazing facing away from the sun.
 * Undefined for any other piece. */
export function sawtoothOf(piece: Area, sun: 1 | -1 = 1) {
  if (piece.roof?.shape && piece.roof.shape !== 'flat') return;
  if (piece.rings.length !== 1 || !industrialKinds.has(piece.sub ?? '')) return;
  const heightM = piece.heightM ?? (piece.levels === undefined ? 10 : piece.levels * 3);
  if (heightM < 5 || heightM > 20) return;
  const ring = piece.rings[0]!;
  let area = 0,
    longest = 0,
    angle = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    area += a.x * b.y - b.x * a.y;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l > longest) [longest, angle] = [l, Math.atan2(b.y - a.y, b.x - a.x)];
  }
  area = Math.abs(area) / 2;
  if (area < 1200) return;
  const seed = buildingSeed(ring);
  if (hash(seed * 0.071 + 0.2) > 0.34) return;
  const u = { x: Math.cos(angle), y: Math.sin(angle) },
    v = { x: -u.y, y: u.x };
  let u0 = Infinity,
    u1 = -Infinity,
    v0 = Infinity,
    v1 = -Infinity;
  for (const p of ring) {
    const pu = p.x * u.x + p.y * u.y,
      pv = p.x * v.x + p.y * v.y;
    [u0, u1, v0, v1] = [Math.min(u0, pu), Math.max(u1, pu), Math.min(v0, pv), Math.max(v1, pv)];
  }
  if (area / ((u1 - u0) * (v1 - v0)) < 0.97 || u1 - u0 < 20 || v1 - v0 < 20) return;
  // Poleward: the scene's -z where the sun stands to the south (roof-accessories.ts).
  const pole = { x: 0, y: -sun };
  const alongU = Math.abs(u.y * pole.y) >= Math.abs(v.y * pole.y);
  let s = alongU ? u : v;
  const t = alongU ? v : u;
  let [s0, s1] = alongU ? [u0, u1] : [v0, v1];
  const [t0, t1] = alongU ? [v0, v1] : [u0, u1];
  if (s.x * pole.x + s.y * pole.y < 0) {
    s = { x: -s.x, y: -s.y };
    [s0, s1] = [-s1, -s0];
  }
  const inset = 0.6;
  const length = s1 - s0 - 2 * inset;
  const teeth = Math.max(2, Math.round(length / 8));
  // Across: so that (across, along the teeth, up) winds the faces outward.
  const keep = t.y * s.x - t.x * s.y > 0;
  return {
    seed,
    heightM,
    s,
    t: keep ? t : { x: -t.x, y: -t.y },
    s0: s0 + inset,
    pitch: length / teeth,
    teeth,
    t0: (keep ? t0 : -t1) + inset,
    t1: (keep ? t1 : -t0) - inset,
    riseM: Math.min(2.6, (length / teeth) * 0.33),
  };
}

/** The sawtooth's surfaces on the roof at `y`: the sloping metal (rising toward the pole), the
 * upright glazing at each tooth's top edge, and the triangular ends. */
function sawtoothGeometry(saw: NonNullable<ReturnType<typeof sawtoothOf>>, y: number) {
  const { s, t, s0, pitch, teeth, t0, t1, riseM } = saw;
  const at = (ss: number, tt: number, h: number) => [
    s.x * ss + t.x * tt,
    y + h,
    s.y * ss + t.y * tt,
  ];
  const metal: number[] = [],
    glass: number[] = [],
    panes: number[] = [];
  const quad = (out: number[], a: number[], b: number[], c: number[], d: number[]) =>
    out.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let i = 0; i < teeth; i++) {
    const a = s0 + i * pitch,
      b = a + pitch;
    // Wound so that their faces look up and poleward, and out at the ends.
    quad(metal, at(a, t0, 0), at(a, t1, 0), at(b, t1, riseM), at(b, t0, riseM));
    quad(glass, at(b, t0, riseM), at(b, t1, riseM), at(b, t1, 0), at(b, t0, 0));
    for (const [tt, h] of [
      [t0, riseM],
      [t1, riseM],
      [t1, 0],
      [t0, riseM],
      [t1, 0],
      [t0, 0],
    ] as const)
      panes.push((tt - t0) / 1.6, h / riseM, -1);
    metal.push(...at(a, t0, 0), ...at(b, t0, riseM), ...at(b, t0, 0));
    metal.push(...at(a, t1, 0), ...at(b, t1, 0), ...at(b, t1, riseM));
  }
  const geometry = (positions: number[]) =>
    new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3));
  return { metal: geometry(metal), glass: geometry(glass), panes };
}

function attributes(
  geometry: BufferGeometry,
  seed: number,
  facade: number[],
  style?: readonly [number, number],
) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (g !== geometry) geometry.dispose();
  for (const name of Object.keys(g.attributes))
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const count = g.getAttribute('position').count;
  const facades = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) facades.set(facade, i * 4);
  g.setAttribute('windowInfo', new Float32BufferAttribute(new Float32Array(count * 3), 3));
  g.setAttribute('windowSeed', new Float32BufferAttribute(new Float32Array(count).fill(seed), 1));
  g.setAttribute('facade', new Float32BufferAttribute(facades, 4));
  // TASK-543: the gables take their walls' style (facade-style.ts); the roof none.
  const uv = new Float32Array(count * 2);
  if (style) for (let i = 0; i < count; i++) uv.set(style, i * 2);
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  return colour(g);
}

/** The vertex colour other styles would draw: a finish's own colour, else a pale stone. */
function colour(g: BufferGeometry) {
  const facade = g.getAttribute('facade');
  const colours = new Float32Array(facade.count * 3);
  const linear = new Map<number, number[]>();
  for (let i = 0; i < facade.count; i++) {
    const hex = facade.getY(i) ? facade.getZ(i) : 0xb3ada5;
    let c = linear.get(hex);
    if (!c) linear.set(hex, (c = new Color(hex).toArray()));
    colours.set(c, i * 3);
  }
  g.setAttribute('color', new Float32BufferAttribute(colours, 3));
  g.clearGroups();
  return g;
}

/** TASK-544: a new block's penthouse (facade-style.ts `penthouseOf`) on its roof at `y`: four
 * walls, each its own run of bays, in the block's style with the penthouse bit (glazed nearly all
 * along, no street storey), under a flat roof slab that overhangs them by 0.35 m. */
function penthouseGeometry(
  box: NonNullable<ReturnType<typeof penthouseOf>>,
  y: number,
  style: readonly [number, number],
  finish: number[],
  seed: number,
) {
  const code = style[1];
  const bit = (b: number, n = 1) => Math.floor(code / b) % 2 ** n;
  const walled =
    code -
    styleBits.ground * bit(styleBits.ground, 2) -
    styleBits.mappedLevels * bit(styleBits.mappedLevels) +
    styleBits.elevated * (1 - bit(styleBits.elevated)) +
    styleBits.penthouse;
  const h = box.heightM - 0.25;
  const corners = boxCorners(box);
  const positions: number[] = [],
    bands: number[] = [],
    walls: number[] = [];
  let distance = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!,
      b = corners[(i + 1) % 4]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    for (const [p, z, u] of [
      [a, 0, distance],
      [a, h, distance],
      [b, h, distance + length],
      [a, 0, distance],
      [b, h, distance + length],
      [b, 0, distance + length],
    ] as const) {
      positions.push(p.x, y + z, p.y);
      bands.push(u, z, h);
      walls.push(0, h, distance, length);
    }
    distance += length;
  }
  const wallGeometry = new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(positions, 3),
  );
  wallGeometry.computeVertexNormals();
  const count = positions.length / 3;
  wallGeometry.setAttribute('windowInfo', new Float32BufferAttribute(bands, 3));
  wallGeometry.setAttribute(
    'windowSeed',
    new Float32BufferAttribute(new Float32Array(count).fill(seed), 1),
  );
  wallGeometry.setAttribute('facade', new Float32BufferAttribute(walls, 4));
  const uv = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) uv.set([style[0], walled], i * 2);
  wallGeometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  // The slab: its top in the roof's finish, its edges a pale render.
  const slab = { ...box, w: box.w + 0.7, d: box.d + 0.7 };
  const top = boxCorners(slab);
  const y0 = y + h,
    y1 = y + box.heightM;
  const roofPositions = [top[0]!, top[3]!, top[2]!, top[0]!, top[2]!, top[1]!].flatMap((p) => [
    p.x,
    y1,
    p.y,
  ]);
  const edgePositions: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = top[i]!,
      b = top[(i + 1) % 4]!;
    edgePositions.push(
      ...[a.x, y0, a.y, a.x, y1, a.y, b.x, y1, b.y, a.x, y0, a.y, b.x, y1, b.y, b.x, y0, b.y],
    );
  }
  const under = [top[0]!, top[1]!, top[2]!, top[0]!, top[2]!, top[3]!].flatMap((p) => [
    p.x,
    y0,
    p.y,
  ]);
  const plain = (positions: number[]) =>
    new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3));
  const render = styleBits.valid + styleBits.material * 2 + styleBits.elevated;
  return [
    colourOf(wallGeometry, style[0]),
    attributes(plain(roofPositions), seed, finish),
    attributes(plain([...edgePositions, ...under]), seed, [0, 0, 0, 0], [packedPale, render]),
  ];
}
/** A pale render for the slab's edges, packed as the walls' style carries colours. */
const packedPale = (((0xe6 >> 3) & 31) << 11) + (((0xe3 >> 2) & 63) << 5) + ((0xdc >> 3) & 31);

/** The vertex colour other styles would draw for walls in `packed` (5, 6 and 5 bits). */
function colourOf(g: BufferGeometry, packed: number) {
  const c16 = packed % 65536;
  const c = new Color(
    (Math.floor(c16 / 2048) * 8) / 255,
    ((Math.floor(c16 / 32) % 64) * 4) / 255,
    ((c16 % 32) * 8) / 255,
  );
  const count = g.getAttribute('position').count;
  const colours = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colours.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new Float32BufferAttribute(colours, 3));
  return g;
}

/** The accessories as one geometry with the building material's attributes. */
function partsGeometry(parts: Parts) {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(parts.position, 3));
  g.setAttribute('normal', new Float32BufferAttribute(parts.normal, 3));
  g.setAttribute('windowInfo', new Float32BufferAttribute(parts.windowInfo, 3));
  g.setAttribute('windowSeed', new Float32BufferAttribute(parts.windowSeed, 1));
  g.setAttribute('facade', new Float32BufferAttribute(parts.facade, 4));
  g.setAttribute(
    'uv',
    new Float32BufferAttribute(new Float32Array(parts.windowSeed.length * 2), 2),
  );
  return colour(g);
}

/** Guessed roofs on the building pieces (the context's roof sources) within `radiusM` of `focus`,
 * with the accessories on them and on the mapped pitched roofs there, drawn with `material` (the
 * scene's building material, so every style's building code reaches them). `kept`: the buildings
 * among `features` that got none, for the roof props. */
export function guessedRoofs(
  sources: readonly RoofSource[],
  features: Features,
  focus: { x: number; y: number },
  radiusM: number,
  material: Material,
  region: RoofRegion = 'neutral',
  sun: 1 | -1 = 1,
) {
  const geometries: BufferGeometry[] = [];
  const accessories = new Parts();
  const roofed = new Set<object>();
  const roofInfo = new Map<string, ModelRoofInfo>();
  let count = 0;
  for (const source of sources) {
    const c = source.outline.rings[0]![0]!;
    if (Math.hypot(c.x - focus.x, c.y - focus.y) > radiusM) continue;
    // TASK-544: what the roof props need to know of a flat roof (rooftops.ts).
    const flat = !source.piece.roof?.shape || source.piece.roof.shape === 'flat';
    const info: ModelRoofInfo | undefined = flat
      ? {
          finish: finishOf(source, 'flat', region).finish,
          green: source.style
            ? greenRoofOf(
                source.piece,
                ringArea(source.piece.rings[0]!),
                ageOfStyle(source.style[1]),
                region,
                buildingSeed(source.outline.rings[0]!),
              )
            : undefined,
          newer: !!source.style && ageOfStyle(source.style[1]) === 'modern',
        }
      : undefined;
    if (info) roofInfo.set(roofPlanKey(source.piece.rings[0]!, source.topM), info);
    const saw = sawtoothOf(source.piece, sun);
    if (saw) {
      // TASK-543: a sawtooth on the shed's flat roof, its slopes in the shed roof's finish (the
      // ribs down the slope), its glazing in panes.
      const { metal, glass, panes } = sawtoothGeometry(saw, source.base + source.topM);
      const finish = finishOf(source, 'skillion', region);
      geometries.push(
        attributes(metal, saw.seed, finishFacade(0, { ...finish, finish: 'ribbed' })),
      );
      const glazing = attributes(
        glass,
        saw.seed,
        finishFacade(0, { finish: 'glass', colour: 0x2c3640, tone: 0 }),
      );
      glazing.setAttribute('windowInfo', new Float32BufferAttribute(panes, 3));
      geometries.push(glazing);
      roofed.add(source.outline);
      count++;
      continue;
    }
    // TASK-544: a penthouse on a new block's flat roof; the roof props keep clear of it.
    const penthouse =
      source.piece === source.outline && source.style
        ? penthouseOf(source.piece.rings, source.topM, source.flats)
        : undefined;
    if (penthouse) {
      const finish = finishFacade(0, finishOf(source, 'flat', region));
      geometries.push(
        ...penthouseGeometry(
          penthouse,
          source.base + source.topM,
          source.style!,
          finish,
          buildingSeed(source.outline.rings[0]!),
        ),
      );
      if (info) info.penthouse = penthouse;
      continue;
    }
    const roof = modelRoof(source, region, sun, accessories, focus);
    if (!roof) continue;
    const { built, guess } = roof;
    roofed.add(source.outline);
    count++;
    const finish = finishFacade(0, finishOf(source, built.shape, region));
    geometries.push(attributes(built.roof, guess.seed, finish));
    geometries.push(attributes(built.infill, guess.seed, [0, 0, 0, 0], source.style));
  }
  if (accessories.position.length) geometries.push(partsGeometry(accessories));
  const group = new Group();
  group.name = 'guessed-roofs';
  let mesh: Mesh | undefined;
  if (geometries.length) {
    const merged = mergeGeometries(geometries, false);
    for (const g of geometries) g.dispose();
    if (merged) {
      mesh = new Mesh(merged, material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return {
    group,
    /** The features without a guessed roof: the roof props go on these. */
    kept: features.filter((f) => !roofed.has(f)),
    /** TASK-544: the flat roofs' finishes, greening and penthouses, by `roofPlanKey`. */
    roofInfo,
    count,
    /** Accessories' triangles. */
    accessories: accessories.position.length / 9,
    dispose() {
      mesh?.geometry.dispose();
      group.removeFromParent();
    },
  };
}

function ringArea(ring: readonly { x: number; y: number }[]) {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}
