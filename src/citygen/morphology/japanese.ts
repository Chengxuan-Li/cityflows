import { PARKING_PRESETS } from './parking-presets';
import { themed } from './style';
import type { Random } from '../../geo/random';
import { attached, type Draft } from './footprints';
import {
  add,
  cross,
  dist,
  dot,
  left,
  len,
  lerp,
  minWidth,
  orientedBox,
  pointPolyline,
  segmentDistance,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { faces, namer, ROLES } from './network';
import {
  clipSegment,
  direction,
  fillPatch,
  layout,
  patches,
  recoverLots,
  type FabricRule,
} from './patchwork';
import {
  cleanGraph,
  fixedNodes,
  incidence,
  MIN_DEAD_END_M,
  planarize,
  toNetwork,
  type Edge,
  type Graph,
  type Line,
} from './planar';
import { frameAlong, rectIn, Site } from './site';
import type {
  Block,
  Context,
  Morphology,
  Network,
  Params,
  Plot,
  StreetRole,
  Zoning,
} from './types';

/**
 * TASK-559, TASK-568: a Japanese residential neighbourhood, in two fabrics.
 *
 * Tokyo residential (the default; Suginami): the farmland it was built over in the 1920s-60s
 * still shapes it. A main road crosses, bending, a two-lane street leaves it, and old farm roads
 * wander between them; every field between those was laid out on its own, at its own angle: 4 m
 * lanes (`lane`, a living street: the 4 m roads of Building Standards Act art. 42) about two plot
 * depths apart, short cross lanes between them at staggered places (T-junctions), some stopping
 * short (dead ends), a roji (alley) down a strip now and then. Junctions jog and lanes bend, so no
 * lane runs straight for long (`fieldNet`).
 *
 * Kyoto machiya (a preset; Nishijin): the old city's grid of long blocks (about 60 × 200 m), the
 * blocks' insides reached by roji, the street fronts lined with machiya, narrow deep row houses
 * wall to wall with a rear room or storehouse behind their inner garden, among later detached
 * houses (`kyotoGrid`).
 *
 * Every block is cut into perimeter plots (`parcels.ts`), a deep block's plots into a front house
 * and a flag lot behind it. On them:
 *
 * - detached houses of two or three storeys, half a metre or more from the side lines (Civil Code
 *   art. 234), 0.5-2 m behind the front, many with a one-car pad beside or in front;
 * - small apartment blocks (apaato, mansions) on the wider plots;
 * - corner shops; mid-rise mansions and shops along the main roads;
 * - now and then a vacant plot (half of them coin parking lots, TASK-560's presets);
 * - a shrine and a temple on quiet blocks of their own, and a pocket park or two.
 *
 * Roofs are gabled or hipped in dark tile or metal, some sloped one way or flat; walls are siding
 * and render in white, beige, grey and a few dark colours.
 */

const FRONTING: StreetRole[] = ['arterial', 'collector', 'street', 'lane', 'local', 'alley'];
const ROADSIDE: StreetRole[] = ['arterial', 'collector'];
/** The side gap of the Civil Code (art. 234): 50 cm from the boundary. */
const SIDE_M = 0.5;
/** A one-car pad: 2.5 × 5 m, and its kerb. */
const PAD_W_M = 2.7;
const PAD_D_M = 5.5;
const MIN_HOUSE_W_M = 4.5;
/** A pencil house (kyōshō jūtaku): three storeys on a lot 4-6 m wide. */
const PENCIL_W_M = 4;
/** A school's block (m²): Suginami's elementary schools stand on 8,000-15,000 m². */
const SCHOOL_M2 = [6000, 16000] as const;
/** A quiet block this large (m²) or larger may be a temple's grounds. */
const TEMPLE_M2 = 2000;
/** Kyoto's grid: the share of its cross streets offset from band to band (T junctions). */
const KYOTO_STAGGER = 0.4;
/**
 * TASK-569: the share of Kyoto's cross-street segments (one band's) left out, so that two blocks
 * along a row are one twice as long. Nishijin's blocks vary (tanzaku blocks run on along the
 * streets past where a cross street would be); a uniform grid of one length reads 104 junctions a
 * km² at seed 1 against Nishijin's 72 (fingerprint v3).
 */
export const KYOTO_LONG_BLOCKS = 0.25;

/** A machiya's small inner garden (tsuboniwa) and service yard behind it, at least. */
const MACHIYA_YARD_M = 3;

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

export const japanese: Morphology = {
  id: 'japanese',
  name: 'Japanese neighbourhood',
  // Japan's origin (TASK-565): left-hand traffic.
  country: 'jp',
  sizeM: 500,
  reference: {
    blockM:
      'Arterial superblocks 200-500 with a fine interior of 4-6 m lanes; lane-blocks 25-40 × 60-120',
    streetsM:
      '4 m minimum; a plot sets back 2 m from the centre of an older narrow road; 2 m of road frontage at least',
    plotM: '80-150 m2, frontage 6-11, depth 11-14',
    setbackM: 'About 0.5 from the side line (Civil Code art. 234); 0.5-1.5 at the front',
    coverage:
      '50-60 % in low-rise zones (80 % on the main roads); FAR 100-200 %; height cap 10 or 12 m',
    storeys: '2-3; apartments 2-4; mid-rise mansions 5-9 on the main roads',
    roofs: 'Hip or gable in dark-grey kawara tile or metal; ceramic siding in white, beige, grey',
    parking: 'A one-car pad on the plot; coin lots on vacant plots; no overnight street parking',
    greenery: 'Few street trees; pot plants and small gardens; pocket parks and shrine groves',
  },
  params: [
    { key: 'kyoto', label: 'Kyoto grid', min: 0, max: 1, step: 1, toggle: true },
    { key: 'fields', label: 'Old farm roads', min: 0, max: 10, step: 1 },
    { key: 'laneSpacing', label: 'Lane spacing', min: 30, max: 140, step: 1, unit: ' m' },
    { key: 'crossSpacing', label: 'Cross lane spacing', min: 40, max: 240, step: 5, unit: ' m' },
    { key: 'alleyShare', label: 'Roji (alleys)', min: 0, max: 1, step: 0.05 },
    { key: 'irregularity', label: 'Irregularity', min: 0, max: 1, step: 0.05 },
    { key: 'jog', label: 'Junction jog', min: 0, max: 8, step: 0.5, unit: ' m' },
    { key: 'deadEnds', label: 'Dead ends', min: 0, max: 0.5, step: 0.05 },
    { key: 'machiya', label: 'Machiya (row houses)', min: 0, max: 1, step: 0.05 },
    { key: 'frontageMin', label: 'Plot frontage from', min: 5, max: 12, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 6, max: 20, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 8, max: 24, step: 0.5, unit: ' m' },
    { key: 'setback', label: 'Front setback', min: 0.5, max: 3, step: 0.1, unit: ' m' },
    { key: 'coverage', label: 'Coverage', min: 0.3, max: 0.8, step: 0.05 },
    { key: 'carPads', label: 'Car pads', min: 0, max: 1, step: 0.05 },
    { key: 'miniDev', label: 'Mini-developments', min: 0, max: 1, step: 0.05 },
    { key: 'houseSize', label: 'House size', min: 0.7, max: 1.4, step: 0.05 },
    { key: 'apartmentShare', label: 'Apartments (wide plots)', min: 0, max: 1, step: 0.05 },
    { key: 'cornerShops', label: 'Corner shops', min: 0, max: 1, step: 0.05 },
    { key: 'vacantShare', label: 'Vacant plots', min: 0, max: 0.2, step: 0.01 },
    { key: 'parkShare', label: 'Pocket parks', min: 0, max: 0.1, step: 0.005 },
    { key: 'shrine', label: 'Shrine and temple', min: 0, max: 1, step: 1, toggle: true },
    { key: 'school', label: 'School', min: 0, max: 1, step: 1, toggle: true },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 4, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 4, step: 1 },
    { key: 'treeSpacing', label: 'Street tree spacing', min: 6, max: 40, step: 1, unit: ' m' },
  ],
  defaults: {
    kyoto: 0,
    fields: 4,
    laneSpacing: 48,
    crossSpacing: 92,
    alleyShare: 0.5,
    irregularity: 0.6,
    jog: 4,
    deadEnds: 0.25,
    machiya: 0,
    frontageMin: 6,
    frontageMax: 10.5,
    plotDepth: 16,
    setback: 0.8,
    coverage: 0.8,
    carPads: 0.25,
    miniDev: 0.25,
    houseSize: 1.25,
    apartmentShare: 0.55,
    cornerShops: 0.15,
    vacantShare: 0.02,
    parkShare: 0.02,
    shrine: 1,
    school: 1,
    minLevels: 2,
    maxLevels: 3,
    treeSpacing: 32,
  },
  presets: {
    'Tokyo residential': {},
    // Nishijin: long blocks of about 10,000 m² (Hideyoshi's 1590 tanzaku blocks, a street run down
    // the middle of the old 120 m squares), roji into them, machiya 6-9 m wide and 20 m deep.
    'Kyoto machiya': {
      kyoto: 1,
      laneSpacing: 58,
      crossSpacing: 200,
      alleyShare: 0.8,
      irregularity: 0.4,
      jog: 1.5,
      machiya: 0.55,
      frontageMin: 6,
      frontageMax: 9,
      plotDepth: 20,
      apartmentShare: 0.2,
      vacantShare: 0.06,
      treeSpacing: 12,
    },
  },
  styles: {
    house: {
      tags: {
        building: { house: 6, detached: 2 },
        'roof:shape': { gabled: 5, hipped: 3, skillion: 2, flat: 1 },
        'roof:material': { roof_tiles: 4, metal: 4, '-': 1 },
        'roof:colour': { '#3f4348': 6, '#2d3a4a': 1, '#5a3a2e': 1, '#6b6f72': 3 },
        // TASK-574: the walls are the theme's (siding in Tokyo, plaster in Kyoto).
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [2, 3],
      built: [1965, 2020],
    },
    apartments: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 5, gabled: 2, hipped: 1 },
        'roof:material': { '-': 3, metal: 2 },
        'roof:colour': { '-': 3, '#3f4348': 1, '#6b6f72': 1 },
        'building:material': { concrete: 3, plaster: 3, metal: 2 },
        'building:colour': { '#eeeae2': 3, '#d8cdb8': 2, '#b0aaa0': 2, '#9a8470': 1 },
      },
      levels: [2, 5],
      built: [1975, 2020],
    },
    slab: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { concrete: 4, plaster: 2 },
        'building:colour': { '#d8cfc0': 3, '#c2b8a8': 2, '#e9e4da': 2, '#9b8f80': 1 },
      },
      levels: [3, 8],
      built: [1975, 2015],
    },
    shop: {
      tags: {
        building: { retail: 3, commercial: 1, yes: 2 },
        'roof:shape': { flat: 4, gabled: 1 },
        'roof:material': { '-': 3, metal: 1 },
        'roof:colour': { '-': 3, '#3f4348': 1 },
        'building:material': { plaster: 3, concrete: 2, metal: 1 },
        'building:colour': { '#ece8e0': 3, '#cfc4ae': 2, '#a8a29a': 1 },
      },
      levels: [2, 3],
      built: [1965, 2015],
    },
    shrine: {
      tags: {
        building: { shrine: 1 },
        'roof:shape': { gabled: 3, hipped: 2 },
        'roof:material': { copper: 2, roof_tiles: 1, wood: 1 },
        'roof:colour': { '#5d8a76': 2, '#3f4348': 1, '#6a5a48': 1 },
        'building:material': { wood: 1 },
        'building:colour': { '#8a6a4a': 2, '#b0452e': 1 },
      },
      levels: [1, 1],
      built: [1700, 1960],
    },
    school: {
      tags: {
        building: { school: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { concrete: 1 },
        'building:colour': { '#e9e4da': 2, '#d8cfc0': 1 },
      },
      levels: [3, 4],
      built: [1960, 2000],
    },
    // A temple's main hall (hondo): a large hipped tile roof over a timber hall.
    church: {
      tags: {
        building: { temple: 1 },
        'roof:shape': { hipped: 3, gabled: 1 },
        'roof:material': { roof_tiles: 3, copper: 1 },
        'roof:colour': { '#3f4348': 3, '#5d8a76': 1 },
        'building:material': { wood: 1 },
        'building:colour': { '#6e5640': 2, '#8a6a4a': 1 },
      },
      levels: [1, 1],
      built: [1600, 1930],
    },
    // Kyoto machiya: two low storeys (tsushi-nikai) under a gabled kawara roof, dark timber
    // lattice fronts and white or earth-coloured plaster.
    townhouse: {
      tags: {
        building: { house: 3, terrace: 1 },
        'roof:shape': { gabled: 1 },
        'roof:material': { roof_tiles: 1 },
        'roof:colour': { '#3f4348': 3, '#4a4d52': 2 },
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [2, 2],
      built: [1870, 1960],
      // TASK-574: hirairi, the ridge parallel to the street. A machiya is deeper than it is wide,
      // and a roof's ridge runs along the longer side unless told otherwise.
      fixed: [['roof:orientation', 'across']],
    },
  },
  build: {
    streets(ctx) {
      return ctx.params.kyoto === 1 ? kyotoGrid(ctx) : fieldNet(ctx);
    },
    zone(ctx, blocks, network) {
      const p = ctx.params;
      recoverLots(blocks, network, clearanceFor, MIN_LOT_M2);
      const random = ctx.random('zone');
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      const area = (id: number) => signedArea(blocks[id]!.lot!);
      const usable = blocks.filter((b) => b.lot && signedArea(b.lot) >= 450).map((b) => b.id);
      const pick = (pool: number[]) =>
        pool.length ? pool.splice(Math.floor(random.next() * pool.length), 1)[0]! : null;
      // A shrine on a quiet block of its own, off the main roads.
      const quiet = usable.filter(
        (id) =>
          area(id) >= 700 &&
          area(id) <= 3500 &&
          !blocks[id]!.edgeRoles.some((r) => ROADSIDE.includes(r)),
      );
      const shrine = p.shrine === 1 ? pick(quiet) : null;
      // A temple and its grounds on a larger quiet block (the hall in the middle, `footprints`).
      const temple =
        p.shrine === 1
          ? pick(
              usable.filter(
                (id) =>
                  id !== shrine &&
                  area(id) >= TEMPLE_M2 &&
                  area(id) <= 7000 &&
                  !blocks[id]!.edgeRoles.some((r) => ROADSIDE.includes(r)),
              ),
            )
          : null;
      // A school on a large block (Suginami's elementary schools: a three- or four-storey bar
      // and a gym beside a sports ground).
      const school =
        p.school === 1
          ? pick(
              usable.filter(
                (id) =>
                  id !== shrine &&
                  id !== temple &&
                  area(id) >= SCHOOL_M2[0] &&
                  area(id) <= SCHOOL_M2[1] &&
                  orientedBox(blocks[id]!.lot!).width >= 50,
              ),
            )
          : null;
      const parks = new Set<number>();
      const small = usable.filter(
        (id) =>
          id !== shrine && id !== temple && id !== school && area(id) >= 500 && area(id) <= 4000,
      );
      for (let k = Math.round(p.parkShare! * usable.length); k > 0; k--) {
        const id = pick(small);
        if (id !== null) parks.add(id);
      }
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (signedArea(b.lot) < 450 || parks.has(b.id))
          return { use: 'park', subdivision: { kind: 'none' } };
        if (b.id === shrine || b.id === temple)
          return { use: 'church', subdivision: { kind: 'whole' } };
        if (b.id === school) return { use: 'open', subdivision: { kind: 'whole' } };
        // Each block its own plot depth (fields were sold off plot by plot). A block too wide for
        // two plot depths takes deeper plots: in Tokyo two houses deep, the back one a flag lot
        // (`flagLot`); in Kyoto the machiya's long plot (unagi no nedoko, the eel's bed).
        const plotDepth = p.plotDepth! * random.uniform(0.85, 1.2);
        const half = orientedBox(b.lot).width / 2;
        const deep = half > 1.6 * plotDepth;
        const kyoto = p.kyoto === 1;
        // Plots reach the block's middle (no yard left over inside), up to two plot depths.
        const depth = Math.min(half - 0.5, (kyoto ? 1.6 : 2) * plotDepth);
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth,
            // A lot split into a front house and a flag lot is wider: the pole takes 2.5 m.
            frontage: deep && !kyoto ? [lo + 3, hi + 3] : [lo, hi],
            fronting: FRONTING,
            capCorners: true,
            fullest: true,
          },
        };
      });
    },
    footprints(ctx, plot) {
      const random = ctx.random(`footprint:${plot.id}`);
      if (plot.use === 'church') {
        const temple = signedArea(plot.ring) >= TEMPLE_M2;
        const hall =
          (temple ? hallIn(plot, 20, 16, 8, 'church') : null) ?? hallIn(plot, 11, 8, 5, 'shrine');
        if (hall)
          hall.rules.unshift(
            temple
              ? 'Temple: the main hall (hondo) in the middle of its grounds'
              : 'Neighbourhood shrine in its grove, the hall at the middle',
          );
        return hall ? [hall] : [];
      }
      if (plot.use === 'open') return schoolOn(plot);
      if (plot.use !== 'perimeter') return [];
      return plotBuildings(ctx.params, plot, random);
    },
    ...PARKING_PRESETS.japanese,
    greenery: ['park', 'street-trees'],
  },
};

/** The area's frame runs this far outside it, so that the area is a window on the fabric. */
const FRAME_MARGIN_M = 15;
/** A face smaller than this, or narrower, is merged with a neighbour. */
const MIN_LOT_M2 = 450;
const MIN_LOT_WIDTH_M = 8;
/** Street pieces shorter than this collapse; a jog never makes one. */
const MIN_EDGE_M = 12;
/**
 * Lot lines from a lane's or an alley's centre: a 4 m road's lots set back 2 m from its centre
 * (Building Standards Act art. 42-2), and half a metre of eaves and gutter; a roji about 3 m wide;
 * a two-way street 8 m between its lot lines (the old city's streets, 4-4.5 ken).
 */
const NARROW_CLEARANCE: Partial<Record<StreetRole, number>> = { street: 4, lane: 2.5, alley: 2 };
const clearanceFor = (role: StreetRole) => NARROW_CLEARANCE[role] ?? ROLES[role].clearance;
/** The network with the narrow roads' own clearances. */
function narrow(network: Network): Network {
  for (const s of network.streets) if (NARROW_CLEARANCE[s.role]) s.clearance = clearanceFor(s.role);
  return network;
}
/** A farm road starts this far from any road at least, and runs no nearer alongside one. */
const FIELD_CLEAR_M = 22;

const frame = (half: number): Point[] => [
  { x: -half, y: -half },
  { x: half, y: -half },
  { x: half, y: half },
  { x: -half, y: half },
];

/** Where segment a→b first meets one of `lines` (as a share of a→b, past `from`), and the
 * direction of the line it meets there. */
function firstHit(a: Point, b: Point, lines: Line[], from = 1e-6) {
  let best: { t: number; dir: Point } | null = null;
  const r = sub(b, a);
  for (const line of lines)
    for (let i = 1; i < line.points.length; i++) {
      const c = line.points[i - 1]!,
        q = sub(line.points[i]!, c);
      const den = cross(r, q);
      if (Math.abs(den) < 1e-12) continue;
      const t = cross(sub(c, a), q) / den,
        s = cross(sub(c, a), r) / den;
      if (t > from && t <= 1 && s >= 0 && s <= 1 && (!best || t < best.t))
        best = { t, dir: unit(q) };
    }
  return best;
}

/**
 * A road grown from `start` in steps of 30-60 m, turning up to `turn` (pseudo-angle) at each,
 * until it meets one of `lines`: the polyline, or null where it meets none within `maxM` or meets
 * one at under 30°.
 */
function grow(
  start: Point,
  q: number,
  turn: number,
  lines: Line[],
  random: Random,
  maxM: number,
): Point[] | null {
  const pts = [start];
  for (let run = 0; run < maxM;) {
    const step = random.uniform(30, 60);
    const here = pts.at(-1)!;
    const next = add(here, direction(q), step);
    const hit = firstHit(here, next, lines, pts.length === 1 ? 1 / step : 1e-6);
    if (hit) {
      if (Math.abs(cross(direction(q), hit.dir)) < 0.5) return null;
      pts.push(lerp(here, next, hit.t));
      return pts;
    }
    pts.push(next);
    run += step;
    q += random.uniform(-turn, turn);
  }
  return null;
}

/**
 * Tokyo's residential wards (Suginami): the fabric of the farmland it was built over in the
 * 1920s-60s, field by field. A main road crosses the area, bending once, and a two-lane street
 * leaves it; old farm roads wander across between them, each ending where it meets a road (a T).
 * Every field between them was laid out on its own: lanes along it about two plot depths apart
 * and short cross lanes between them, staggered (T-junctions), at the field's own angle, some
 * stopping short (dead ends), with now and then a roji (alley) down a strip. The junctions then
 * jog a few metres and the lanes bend: no lane runs straight for long.
 */
function fieldNet(ctx: Context): Network {
  const p = ctx.params;
  const random = ctx.random('streets');
  const name = namer(ctx.random('names'));
  const irr = p.irregularity!;
  const size = ctx.sizeM;
  const corners = frame(size / 2 + FRAME_MARGIN_M);
  const fixed: Line[] = corners.map((c, k) => ({
    points: [c, corners[(k + 1) % 4]!],
    role: 'lane',
    name: '',
    fixed: true,
  }));
  // The main road: through the middle third, bending once (Suginami's Ome-kaido).
  const c = { x: random.uniform(-0.15, 0.15) * size, y: random.uniform(-0.15, 0.15) * size };
  const q = random.uniform(0, 4);
  const q2 = q + random.uniform(-0.25, 0.25);
  const end1 = clipSegment(corners, c, add(c, direction(q), -3 * size))[0]?.[1];
  const end2 = clipSegment(corners, c, add(c, direction(q2), 3 * size))[0]?.[1];
  if (end1 && end2)
    fixed.push({ points: [end1, c, end2], role: 'arterial', name: name(' Dori'), fixed: true });
  // A two-lane street off it, to the frame (a T), wandering a little.
  if (end1 && end2) {
    const at = lerp(c, random.next() < 0.5 ? end1 : end2, random.uniform(0.2, 0.6));
    const side = random.next() < 0.5 ? 1 : -1;
    const road = grow(at, q + side + random.uniform(-0.2, 0.2), 0.08, fixed, random, 2 * size);
    if (road) fixed.push({ points: road, role: 'street', name: name(' Dori'), fixed: true });
  }
  // Old farm roads: grown both ways from a point clear of the roads, each way to the first road
  // it meets.
  for (let k = 0, tries = 0; k < p.fields! && tries < 40; tries++) {
    const start = {
      x: random.uniform(-0.42, 0.42) * size,
      y: random.uniform(-0.42, 0.42) * size,
    };
    if (fixed.some((l) => pointPolyline(start, l.points) < FIELD_CLEAR_M)) continue;
    const q0 = random.uniform(0, 4);
    const a = grow(start, q0, 0.15 * irr, fixed, random, 2 * size);
    const b = a && grow(start, q0 + 2, 0.15 * irr, fixed, random, 2 * size);
    if (!a || !b) continue;
    const road = [...b.reverse(), ...a.slice(1)];
    // No farm road alongside another road: its points away from its ends keep clear of every one.
    const inner = road.filter((pt) => dist(pt, road[0]!) > 45 && dist(pt, road.at(-1)!) > 45);
    if (inner.some((pt) => fixed.some((l) => pointPolyline(pt, l.points) < FIELD_CLEAR_M)))
      continue;
    fixed.push({ points: road, role: 'lane', name: '', fixed: true });
    k++;
  }
  const lines: Line[] = [...fixed];
  for (const patch of patches(fixed)) {
    if (Math.abs(signedArea(patch.ring)) < 2 * MIN_LOT_M2) continue;
    // The field's lanes run along one of its sides (the road it was laid out from), or square to
    // it, turned a little.
    const n = patch.ring.length;
    const weights = patch.ring.map((pt, k) => dist(pt, patch.ring[(k + 1) % n]!));
    let pick = random.uniform(
        0,
        weights.reduce((x, y) => x + y, 0),
      ),
      side = 0;
    while (side < n - 1 && pick > weights[side]!) pick -= weights[side++]!;
    const along = unit(sub(patch.ring[(side + 1) % n]!, patch.ring[side]!));
    const turn = random.uniform(-0.3, 0.3) * irr;
    const u =
      random.next() < 0.8 * irr
        ? direction(random.uniform(0, 4))
        : unit(random.next() < 0.5 ? add(along, left(along), turn) : add(left(along), along, turn));
    // Fields were laid out by different owners: some with lanes only, small blocks; some
    // (`alleyShare`) coarser, a roji down each strip and most cross lanes roji too.
    const roji = random.next() < p.alleyShare!;
    const rule: FabricRule = {
      u,
      rowSpacing: p.laneSpacing! * (roji ? random.uniform(1.1, 1.35) : random.uniform(0.85, 1.1)),
      crossSpacing: p.crossSpacing! * random.uniform(0.85, 1.2),
      stagger: 0.9,
      jitter: 0.2 * irr,
      skew: random.uniform(-0.3, 0.3) * irr,
      alley: roji,
      row: { role: 'lane', name: () => '' },
      cross: { role: 'lane', name: () => '' },
    };
    const fabric = layout(
      patch.ring,
      rule,
      random,
      rule.skew,
      add(patch.ring[side]!, left(u), random.uniform(0, rule.rowSpacing)),
    );
    // Roji are alleys a car can barely use (`service=alley`): Suginami maps 12 km of them a km²
    // beside 18 km of local streets.
    for (const line of fillPatch(patch.ring, rule, fabric)) {
      const d = unit(sub(line.points.at(-1)!, line.points[0]!));
      if (line.role === 'lane' && Math.abs(dot(d, u)) < 0.6 && random.next() < (roji ? 0.8 : 0.3))
        line.role = 'alley';
      lines.push(line);
    }
  }
  const graph = planarize(lines, 0.5);
  cleanGraph(graph, MIN_EDGE_M, smallFace);
  stopShort(graph, random, p.deadEnds!);
  jog(graph, random, p.jog!);
  return narrow(rojiThrough(toNetwork(graph), random));
}

/** A block wider than this (m) is reached by a roji down its middle. */
const ROJI_WIDTH_M = 52;

/**
 * Blocks too wide for two rows of plots and their flag lots are reached by a roji down the middle,
 * along the block's length: through, or (half of them) stopping a plot depth short of the far
 * side, 45 m long or more.
 */
function rojiThrough(network: Network, random: Random): Network {
  const lines: Line[] = network.streets.map((st) => ({
    points: st.nodes.map((i) => network.points[i]!),
    role: st.role,
    name: st.name,
    fixed: true,
  }));
  for (const face of faces(network)) {
    if (Math.abs(signedArea(face.ring)) < 2500) continue;
    const box = orientedBox(face.ring);
    if (box.width < ROJI_WIDTH_M) continue;
    const c = add(box.centre, box.v, random.uniform(-0.08, 0.08) * box.width);
    const pieces = clipSegment(face.ring, add(c, box.u, -box.length), add(c, box.u, box.length));
    const piece = pieces.sort((x, y) => dist(y[0], y[1]) - dist(x[0], x[1]))[0];
    if (!piece || dist(piece[0], piece[1]) < 2 * MIN_DEAD_END_M) continue;
    let [a, b] = piece;
    let deadEnd = false;
    if (random.next() < 0.5) {
      b = add(b, unit(sub(a, b)), random.uniform(18, 24));
      if (random.next() < 0.5) [a, b] = [b, a];
      deadEnd = true;
    }
    lines.push({ points: [a, b], role: 'alley', name: '', deadEnd });
  }
  const graph = planarize(lines, 0.5);
  cleanGraph(graph, MIN_EDGE_M, smallFace);
  return toNetwork(graph);
}

/**
 * A share (`deadEnds`) of lane pieces between two junctions stop short of the far one by a plot
 * depth (18-24 m), as lanes do where a field's owner never sold the last plot: a dead end, 45 m
 * long or more from its junction, and one block where there were two. A junction left with two
 * streets is a bend.
 */
function stopShort(graph: Graph, random: Random, share: number) {
  const pts = graph.points;
  for (const e of [...graph.edges].sort((x, y) => x.line - y.line || x.order - y.order)) {
    if (graph.lines[e.line]!.fixed || graph.lines[e.line]!.role === 'arterial') continue;
    const at = incidence(graph);
    const gap = random.uniform(18, 24);
    const l = dist(pts[e.a]!, pts[e.b]!);
    if (random.next() >= share || l - gap < MIN_DEAD_END_M) continue;
    // Both ends junctions of three or more, the far one keeping three (no new dead end there).
    const [near, far] = random.next() < 0.5 ? [e.a, e.b] : [e.b, e.a];
    if (at.get(near)!.length < 3 || at.get(far)!.length < 3) continue;
    if (at.get(far)!.some((f) => f !== e && at.get(f.a === far ? f.b : f.a)!.length === 1))
      continue;
    const end = pts.push(lerp(pts[near]!, pts[far]!, (l - gap) / l)) - 1;
    if (e.a === far) e.a = end;
    else e.b = end;
  }
}

const smallFace = (block: Block) =>
  block.lot
    ? signedArea(block.lot) < MIN_LOT_M2 || minWidth(block.lot) < MIN_LOT_WIDTH_M
    : block.area < 4 * MIN_LOT_M2;

/**
 * Junctions jog and lanes bend: each junction off the fixed roads moves up to `amount` metres,
 * and each lane piece longer than 40 m bends at points every 30 m or so, by up to half that,
 * wherever the move keeps every piece 12 m long or more, every angle at a junction 20° or more,
 * and every street as far from those it does not meet as before (or 10 m).
 */
function jog(graph: Graph, random: Random, amount: number) {
  if (amount <= 0) return;
  const pts = graph.points;
  const fixed = fixedNodes(graph);
  const touches = (e: Edge, f: Edge) => e.a === f.a || e.a === f.b || e.b === f.a || e.b === f.b;
  const gap = (e: Edge, f: Edge) => segmentDistance(pts[e.a]!, pts[e.b]!, pts[f.a]!, pts[f.b]!);
  const angles = (node: number, at: Map<number, Edge[]>) => {
    const o = pts[node]!;
    const list = at.get(node) ?? [];
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const e = list[i]!,
          f = list[j]!;
        const u = sub(pts[e.a === node ? e.b : e.a]!, o),
          v = sub(pts[f.a === node ? f.b : f.a]!, o);
        if (dot(u, v) > 0 && Math.abs(cross(u, v)) < 0.34 * len(u) * len(v)) return false;
      }
    return true;
  };
  /** Moves node `n` to `to` if the pieces at it stay clear; reports whether it did. */
  const tryMove = (n: number, to: Point, at: Map<number, Edge[]>) => {
    const moved = at.get(n) ?? [];
    const others = graph.edges.filter((f) => !moved.includes(f));
    const before = moved.map((e) => others.map((f) => (touches(e, f) ? Infinity : gap(e, f))));
    const from = pts[n]!;
    pts[n] = to;
    const ok =
      moved.every((e) => dist(pts[e.a]!, pts[e.b]!) >= MIN_EDGE_M) &&
      moved.every((e, i) =>
        others.every((f, j) => touches(e, f) || gap(e, f) >= Math.min(before[i]![j]!, 10) - 1e-6),
      ) &&
      [n, ...moved.map((e) => (e.a === n ? e.b : e.a))].every((m) => angles(m, at));
    if (!ok) pts[n] = from;
    return ok;
  };
  let at = incidence(graph);
  for (const [n] of [...at].sort((x, y) => x[0] - y[0])) {
    if (fixed.has(n)) continue;
    const d = direction(random.uniform(0, 4));
    tryMove(n, add(pts[n]!, d, random.uniform(0.3, 1) * amount), at);
  }
  // Bends: a new point on each long lane piece, moved off its line.
  for (const e of [...graph.edges]) {
    if (graph.lines[e.line]!.fixed) continue;
    const a = pts[e.a]!,
      b = pts[e.b]!;
    const l = dist(a, b);
    if (l < 40) continue;
    const count = Math.max(1, Math.round(l / 30) - 1);
    let prev = e;
    for (let k = 1; k <= count; k++) {
      const m = pts.push(lerp(a, b, k / (count + 1))) - 1;
      const next: Edge = { a: m, b: prev.b, line: e.line, order: e.order + k / (count + 1) };
      prev.b = m;
      graph.edges.push(next);
      at = incidence(graph);
      tryMove(m, add(pts[m]!, left(unit(sub(b, a))), random.uniform(-0.5, 0.5) * amount), at);
      prev = next;
    }
  }
}

/**
 * Kyoto's machiya grid (Nishijin): one fabric of long blocks over the area, its streets running
 * on from band to band (four-way crossings) or, `KYOTO_STAGGER` of the time, offset (T junctions);
 * one of its streets is the main road (Imadegawa-dori). Roji, narrow alleys, run into the blocks
 * from their streets: through, or stopping a plot depth short of the far street.
 */
function kyotoGrid(ctx: Context): Network {
  const p = ctx.params;
  const random = ctx.random('streets');
  const name = namer(ctx.random('names'));
  const irr = p.irregularity!;
  const size = ctx.sizeM;
  const corners = frame(size / 2 + FRAME_MARGIN_M);
  const fixed: Line[] = corners.map((c, k) => ({
    points: [c, corners[(k + 1) % 4]!],
    role: 'lane',
    name: '',
    fixed: true,
  }));
  const u = direction(random.uniform(-0.02, 0.02));
  const rule: FabricRule = {
    u,
    rowSpacing: p.laneSpacing!,
    crossSpacing: p.crossSpacing!,
    stagger: KYOTO_STAGGER,
    jitter: 0.1 * irr,
    skew: 0,
    row: { role: 'street', name: () => name(' Dori') },
    cross: { role: 'lane', name: () => name(' Dori') },
  };
  // One fabric over the whole area, so that its streets run on across the main road.
  const fabric = layout(corners, rule, random);
  const lines: Line[] = [...fixed];
  // Its own stream, so that the rest of the grid is the same with long blocks or without.
  const long = ctx.random('long blocks');
  for (const patch of patches(fixed))
    for (const line of fillPatch(patch.ring, rule, fabric))
      if (line.role !== rule.cross.role || long.next() >= KYOTO_LONG_BLOCKS) lines.push(line);
  // The main road (Imadegawa-dori through Nishijin) is one of the grid's streets, the row nearest
  // the middle third's random point: no street of its own across the grid.
  const v = left(u);
  const y0 = random.uniform(-0.3, 0.3) * size;
  const rows = lines.filter((l) => !l.fixed && l.role === 'street');
  const main = rows.sort(
    (a, b) => Math.abs(dot(a.points[0]!, v) - y0) - Math.abs(dot(b.points[0]!, v) - y0),
  )[0];
  if (main) Object.assign(main, { role: 'arterial', fixed: true });
  // Roji: from a street into its block every 25-45 m along it, through to the far street or
  // stopping a plot depth (18-24 m) short of it.
  const bands = [-Infinity, ...fabric.rows, Infinity];
  for (let k = 1; k + 2 < bands.length; k++) {
    const lo = bands[k]!,
      hi = bands[k + 1]!;
    for (let a = -size / 2 + random.uniform(10, 40); a < size / 2; a += random.uniform(25, 45)) {
      if (random.next() >= p.alleyShare!) continue;
      const from = add({ x: u.x * a, y: u.y * a }, v, lo);
      const through = random.next() < 0.3;
      const depth = through ? hi - lo : hi - lo - random.uniform(18, 24);
      if (!through && depth < MIN_DEAD_END_M) continue;
      const [s, e] =
        random.next() < 0.5 || through
          ? [from, add(from, v, depth)]
          : [add(from, v, hi - lo), add(from, v, hi - lo - depth)];
      for (const [pa, pb] of clipSegment(corners, s, e))
        lines.push({ points: [pa, pb], role: 'alley', name: '', deadEnd: !through });
    }
  }
  const graph = planarize(lines, 0.5);
  cleanGraph(graph, MIN_EDGE_M, smallFace);
  jog(graph, random, p.jog!);
  return narrow(toNetwork(graph));
}

/** A hall in its grounds, along their long side, `margin` m clear of their edge: at the middle of
 * the grounds or, where that is not inside them (an L-shaped plot), the nearest place that fits;
 * 10% smaller each time nothing fits, up to three times. */
function hallIn(
  plot: Plot,
  length: number,
  width: number,
  margin: number,
  role: 'church' | 'shrine',
): Draft | null {
  const box = orientedBox(plot.ring);
  const v = left(box.u);
  const site = new Site<'b'>(plot.ring, () => 0);
  const spots: Point[] = [];
  for (let s = -box.length / 2; s <= box.length / 2; s += 3)
    for (let t = -box.width / 2; t <= box.width / 2; t += 3)
      spots.push(add(add(box.centre, box.u, s), v, t));
  spots.sort((a, b) => dist(a, box.centre) - dist(b, box.centre));
  for (let k = 0, l = length, w = width; k < 4; k++, l *= 0.9, w *= 0.9)
    for (const c of spots) {
      const ring = rectIn(
        box.u,
        v,
        dot(c, box.u) - l / 2,
        dot(c, box.u) + l / 2,
        dot(c, v) - w / 2,
        dot(c, v) + w / 2,
      );
      if (site.fits(ring, margin))
        return {
          plot: plot.id,
          ring,
          role,
          attached: false,
          rules: [
            role === 'church' ? 'Temple hall (hondō) in its precinct' : 'Shrine hall in its grove',
            `${fmt(l)} × ${fmt(w)}, ${fmt(margin)} m clear of the precinct's edge`,
          ],
        };
    }
  return null;
}

/** A school on its block: the classroom bar along one of its longer sides, 14 m deep and 4 m in,
 * and the gym behind one end of it, the sports ground beyond. */
function schoolOn(plot: Plot): Draft[] {
  const site = new Site<'b'>(plot.ring, () => 0);
  const ring = signedArea(plot.ring) > 0 ? plot.ring : [...plot.ring].reverse();
  const edges = ring
    .map((a, i) => frameAlong(a, ring[(i + 1) % ring.length]!))
    .filter((f) => f.length >= 40)
    .sort((x, y) => y.length - x.length);
  for (const f of edges)
    for (let length = Math.min(72, f.length - 4); length >= 26; length -= 6) {
      const s0 = (f.length - length) / 2;
      const bar = f.rect(s0, s0 + length, 4, 18);
      if (!site.fits(bar, 2)) continue;
      const gym = f.rect(s0 + length - 30, s0 + length, 22, 42);
      const out: Draft[] = [
        {
          plot: plot.id,
          ring: bar,
          role: 'school',
          attached: false,
          rules: [
            'School: the classroom bar along one side of its grounds',
            `${fmt(length)} × 14 m`,
          ],
        },
      ];
      if (site.fits(gym, 2))
        out.push({
          plot: plot.id,
          ring: gym,
          role: 'school',
          attached: false,
          rules: ['School gym behind the classroom bar, the sports ground beyond', '30 × 20 m'],
        });
      return out;
    }
  return [];
}

/** The plot's frames, best first: `u` along one of its front sides (the longest first), `n` into
 * it, the front line at that side's deeper end (a corner plot's other front, or a bend's, is then a
 * side) and the plot's back; then, for an odd plot (a wedge, the cap of a dead end), along its
 * other sides and its front's chord. */
function framesOf(plot: Plot) {
  const front = plot.front ?? plot.ring;
  const sides = (line: Point[], closed: boolean) =>
    line
      .slice(closed ? 0 : 1)
      .map((q, i) =>
        closed
          ? { a: q, b: line[(i + 1) % line.length]!, l: dist(q, line[(i + 1) % line.length]!) }
          : { a: line[i]!, b: q, l: dist(line[i]!, q) },
      )
      .filter((e) => e.l > 3)
      .sort((x, y) => y.l - x.l);
  const chord = { a: front[0]!, b: front.at(-1)!, l: dist(front[0]!, front.at(-1)!) };
  const ccw = signedArea(plot.ring) > 0;
  const fronts = sides(front, false).slice(0, 3);
  const main = fronts[0] ? unit(sub(fronts[0].b, fronts[0].a)) : null;
  // The plot's other sides only where within 25° of square to its front or along it.
  const square = (e: { a: Point; b: Point }) => {
    if (!main) return true;
    const c = Math.abs(dot(unit(sub(e.b, e.a)), main));
    return c > 0.9 || c < 0.43;
  };
  const candidates = [
    ...fronts,
    ...(chord.l > 3 ? [chord] : []),
    ...sides(ccw ? plot.ring : [...plot.ring].reverse(), true)
      .filter(square)
      .slice(0, 4),
  ];
  return candidates.map(({ a, b }) => {
    const u = unit(sub(b, a));
    const n = left(u);
    return {
      u,
      n,
      frontN: Math.max(dot(a, n), dot(b, n)),
      backN: Math.max(...plot.ring.map((q) => dot(q, n))),
    };
  });
}

type Use = 'house' | 'apartments' | 'slab' | 'shop' | 'vacant';

/** What a plot carries: by its street, its corner and its width. */
function plotUse(p: Params, plot: Plot, random: Random): Use {
  const roadside = ROADSIDE.includes(plot.frontRole ?? 'lane');
  const street = plot.frontRole === 'street';
  const r = random.next();
  if (roadside) return plot.frontage >= 9 && r < 0.6 ? 'slab' : 'shop';
  if (r < p.vacantShare!) return 'vacant';
  const corner = plot.kind === 'corner';
  const shop = p.cornerShops! * (street ? 2 : 1);
  if (corner && random.next() < shop) return 'shop';
  const flats = p.apartmentShare! * (street ? 2 : 1);
  if (plot.frontage >= 10.5 && random.next() < flats) return 'apartments';
  return 'house';
}

/** Where the line at depth `t` (along `n`) crosses the ring: the least and greatest `u`. */
function sectionAt(ring: Point[], u: Point, n: Point, t: number): [number, number] | null {
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const na = dot(a, n) - t,
      nb = dot(b, n) - t;
    if (na * nb > 0 || na === nb) continue;
    const x = dot(a, u) + ((dot(b, u) - dot(a, u)) * na) / (na - nb);
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return lo < hi ? [lo, hi] : null;
}

/** The building of one plot, if any: a rectangle square to the front, the band between its front
 * and back clear of the side lines by the Civil Code's half metre at both its ends. */
function plotBuildings(p: Params, plot: Plot, random: Random): Draft[] {
  const use = plotUse(p, plot, random);
  if (use === 'vacant') return [];
  // A machiya: wall to wall across the plot's front, a small yard (tsuboniwa) behind.
  if (use === 'house' && plot.kind === 'middle' && random.next() < p.machiya!) {
    const depth = Math.min(plot.depth - MACHIYA_YARD_M, random.uniform(9, 13));
    const row = depth >= 7 ? attached(plot, 0, depth, 'townhouse') : null;
    if (row) {
      row.rules.unshift('Machiya: a row house wall to wall along the street, its yard behind');
      // Behind the inner garden (tsuboniwa), the rear room or storehouse (kura).
      const frame = framesOf(plot)[0];
      const rear = frame ? rearRoom(plot, row, frame, random) : null;
      return rear ? [row, rear] : [row];
    }
  }
  // On the main roads, mansions and shops stand wall to wall along the street, half a metre back.
  if (
    (use === 'slab' || use === 'shop') &&
    ROADSIDE.includes(plot.frontRole!) &&
    plot.kind === 'middle'
  ) {
    const row = attached(plot, 0.5, Math.min(plot.depth - 1.5, use === 'slab' ? 16 : 12), use);
    if (row) {
      row.rules.unshift(
        use === 'slab'
          ? 'Mid-rise mansion on the main road'
          : 'Shop with rooms above, on the main road',
      );
      return [row];
    }
  }
  const site = new Site<'b'>(plot.ring, () => 0);
  const draw = {
    pad: random.next(),
    padLeft: random.next() < 0.5,
    place: random.next(),
    setback: random.uniform(0.6, 2.2),
  };
  const wantW = use === 'house' ? random.uniform(7.5, 11) * p.houseSize! : Infinity;
  const wantD =
    use === 'house' ? random.uniform(8.5, 12.5) * p.houseSize! : use === 'shop' ? 12 : 16;
  const frames = framesOf(plot);
  // A wide deep plot sold off as a mini-development; else, two houses deep, a house at the front
  // and a flag lot behind it.
  if (use === 'house' && frames.length && random.next() < p.miniDev!) {
    const lots = miniDev(p, plot, frames[0]!, site) ?? pencilPair(p, plot, frames[0]!, site, wantD);
    if (lots) return lots;
  }
  if (use === 'house' && frames.length) {
    const pair = flagLot(p, plot, frames[0]!, site, draw.padLeft, wantW);
    if (pair) return pair;
  }
  // The largest house of the frames; a front's own unless another's is much larger (a plot
  // askew to its street on a bending lane takes the house square to its sides).
  let best: Draft | null = null,
    bestArea = 0;
  for (const [k, frame] of frames.entries()) {
    const out = inFrame(p, plot, use, frame, site, draw, wantW, wantD);
    const a = out ? signedArea(out.ring) : 0;
    if (out && a > bestArea * (k === 0 ? 1 : 1.2)) [best, bestArea] = [out, a];
  }
  if (!best) return [];
  const rear =
    p.kyoto === 1 && use === 'house' && frames[0] ? rearRoom(plot, best, frames[0], random) : null;
  return rear ? [best, rear] : [best];
}

/** Kyoto: behind a house on a long plot, past a garden 2-3.5 m deep, its rear room or storehouse
 * (hanare, kura), 4-6.5 m deep and as wide as the house, half a metre clear of the plot's lines. */
function rearRoom(
  plot: Plot,
  house: Draft,
  { u, n, backN }: ReturnType<typeof framesOf>[number],
  random: Random,
): Draft | null {
  const t0 = Math.max(...house.ring.map((q) => dot(q, n))) + random.uniform(2, 3.5);
  const t1 = Math.min(t0 + random.uniform(4, 6.5), backN - SIDE_M);
  if (t1 - t0 < 4) return null;
  const band = bandOf(plot, u, n, t0, t1);
  const a = house.ring.map((q) => dot(q, u));
  const a0 = Math.max(band?.[0] ?? Infinity, Math.min(...a)),
    a1 = Math.min(band?.[1] ?? -Infinity, Math.max(...a));
  if (a1 - a0 < MIN_HOUSE_W_M) return null;
  const ring = rectIn(u, n, a0, a1, t0, t1);
  if (!new Site<'b'>(plot.ring, () => 0).fits(ring, SIDE_M - 0.01)) return null;
  return {
    plot: plot.id,
    ring,
    role: 'house',
    attached: false,
    rules: [
      'Rear room or storehouse (hanare, kura) behind the house and its garden',
      `${fmt(a1 - a0)} × ${fmt(t1 - t0)}`,
    ],
  };
}

/** The band from depth `t0` to `t1` that is the plot's own at both ends, less the side gaps. */
function bandOf(plot: Plot, u: Point, n: Point, t0: number, t1: number) {
  const a = sectionAt(plot.ring, u, n, t0 - SIDE_M),
    b = sectionAt(plot.ring, u, n, t1 + SIDE_M);
  if (!a || !b) return null;
  return [Math.max(a[0], b[0]) + SIDE_M, Math.min(a[1], b[1]) - SIDE_M] as const;
}

/**
 * A plot deep enough for two houses (a block too deep for its plots to reach the middle) is two
 * lots: a house at the front, narrowed to leave a 2.5 m pole along one side, and a flag lot
 * (hatazao-chi) behind it reached by the pole: the Building Standards Act asks 2 m of road frontage
 * of every building plot (art. 43).
 */
function flagLot(
  p: Params,
  plot: Plot,
  { u, n, frontN, backN }: ReturnType<typeof framesOf>[number],
  site: Site<'b'>,
  poleLeft: boolean,
  wantW: number,
): Draft[] | null {
  const front = p.setback!;
  const depth = backN - frontN;
  const d1 = Math.min(10, (depth - front - SIDE_M - 1.5) / 2);
  if (d1 < 7) return null;
  const t0 = frontN + front,
    t1 = t0 + d1 + 1.5,
    d2 = Math.min(11, backN - SIDE_M - t1);
  const band1 = bandOf(plot, u, n, t0, t0 + d1),
    band2 = bandOf(plot, u, n, t1, t1 + d2);
  if (!band1 || !band2) return null;
  const pole = 2.5;
  const w1 = Math.min(wantW, band1[1] - band1[0] - pole);
  const w2 = Math.min(wantW + 1, band2[1] - band2[0]);
  if (w1 < MIN_HOUSE_W_M + 0.5 || w2 < MIN_HOUSE_W_M + 0.5 || d2 < 6) return null;
  const a1 = poleLeft ? band1[1] - w1 : band1[0];
  const a2 = poleLeft ? band2[1] - w2 : band2[0];
  const house = rectIn(u, n, a1, a1 + w1, t0, t0 + d1);
  const back = rectIn(u, n, a2, a2 + w2, t1, t1 + d2);
  if (!site.fits(house, SIDE_M - 0.01) || !site.fits(back, SIDE_M - 0.01)) return null;
  const gaps = `Side gaps at least ${fmt(SIDE_M)} (Civil Code art. 234)`;
  return [
    {
      plot: plot.id,
      ring: house,
      role: 'house',
      attached: false,
      rules: [
        'Detached house at the front of a plot two houses deep',
        `${fmt(w1)} × ${fmt(d1)}, ${fmt(front)} behind the front`,
        `A ${fmt(pole)} pole beside it to the flag lot behind`,
        gaps,
      ],
    },
    {
      plot: plot.id,
      ring: back,
      role: 'house',
      attached: false,
      rules: [
        'Detached house on a flag lot (hatazao-chi), reached by the pole',
        `${fmt(w2)} × ${fmt(d2)}, 1.5 m of garden from the front house`,
        gaps,
      ],
    },
  ];
}

/**
 * A mini-development (mini-kaihatsu): a plot 11.5 m wide or more and deep enough for two rows,
 * cut into four lots of 40-75 m² for narrow three-storey houses: two at the front either side of
 * a 2.5 m shared drive (art. 43's 2 m of frontage), two behind reached by it.
 */
function miniDev(
  p: Params,
  plot: Plot,
  { u, n, frontN, backN }: ReturnType<typeof framesOf>[number],
  site: Site<'b'>,
): Draft[] | null {
  const pole = 2.5;
  const t0 = frontN + p.setback!;
  const d1 = 7.5;
  const t1 = t0 + d1 + 1;
  const d2 = Math.min(8, backN - SIDE_M - t1);
  if (d2 < 6) return null;
  const band1 = bandOf(plot, u, n, t0, t0 + d1),
    band2 = bandOf(plot, u, n, t1, t1 + d2);
  if (!band1 || !band2) return null;
  const w1 = (band1[1] - band1[0] - pole) / 2,
    w2 = (band2[1] - band2[0] - 2 * SIDE_M) / 2;
  if (w1 < MIN_HOUSE_W_M || w2 < MIN_HOUSE_W_M || w1 > 6.5 || w2 > 7) return null;
  const rings = [
    rectIn(u, n, band1[0], band1[0] + w1, t0, t0 + d1),
    rectIn(u, n, band1[1] - w1, band1[1], t0, t0 + d1),
    rectIn(u, n, band2[0], band2[0] + w2, t1, t1 + d2),
    rectIn(u, n, band2[1] - w2, band2[1], t1, t1 + d2),
  ];
  if (!rings.every((r) => site.fits(r, SIDE_M - 0.01))) return null;
  return rings.map((ring, k) => ({
    plot: plot.id,
    ring,
    role: 'house' as const,
    attached: false,
    rules: [
      'Mini-development: one plot sold as four lots of narrow houses',
      k < 2
        ? `At the front, either side of a ${fmt(pole)} shared drive`
        : 'Behind, reached by the shared drive',
      `Side gaps at least ${fmt(SIDE_M)} (Civil Code art. 234)`,
    ],
  }));
}

/** A plot 9.5 m wide or more sold as two narrow lots: two pencil houses side by side, a metre
 * apart (Civil Code art. 234), 4-6 m wide. */
function pencilPair(
  p: Params,
  plot: Plot,
  { u, n, frontN, backN }: ReturnType<typeof framesOf>[number],
  site: Site<'b'>,
  wantD: number,
): Draft[] | null {
  const t0 = frontN + p.setback!;
  const d = Math.min(wantD, backN - SIDE_M - t0, 11);
  if (d < 6) return null;
  const band = bandOf(plot, u, n, t0, t0 + d);
  if (!band) return null;
  const w = (band[1] - band[0] - 2 * SIDE_M) / 2;
  if (w < PENCIL_W_M || w > 6) return null;
  const rings = [
    rectIn(u, n, band[0], band[0] + w, t0, t0 + d),
    rectIn(u, n, band[1] - w, band[1], t0, t0 + d),
  ];
  if (!rings.every((r) => site.fits(r, SIDE_M - 0.01))) return null;
  return rings.map((ring) => ({
    plot: plot.id,
    ring,
    role: 'house' as const,
    attached: false,
    rules: [
      'Pencil house: one plot sold as two narrow lots',
      `${fmt(w)} × ${fmt(d)}, side gaps at least ${fmt(SIDE_M)} (Civil Code art. 234)`,
    ],
  }));
}

/** The plot's building in one frame, or null where none fits. */
function inFrame(
  p: Params,
  plot: Plot,
  use: Exclude<Use, 'vacant'>,
  { u, n, frontN, backN }: ReturnType<typeof framesOf>[number],
  site: Site<'b'>,
  draw: { pad: number; padLeft: boolean; place: number; setback: number },
  wantW: number,
  wantD: number,
): Draft | null {
  const area = signedArea(plot.ring);
  const roadside = use === 'slab' || (use === 'shop' && ROADSIDE.includes(plot.frontRole!));
  // Houses stand 0.5-2 m back, each as its builder chose.
  const front = roadside ? 0.5 : use === 'apartments' ? 1.5 : p.setback! * draw.setback;
  const rear = SIDE_M;
  const coverage = roadside ? 0.8 : use === 'shop' ? 0.7 : p.coverage!;
  const span = (t0: number, t1: number) => {
    const a = sectionAt(plot.ring, u, n, t0 - SIDE_M),
      b = sectionAt(plot.ring, u, n, t1 + SIDE_M);
    if (!a || !b) return null;
    return [Math.max(a[0], b[0]) + SIDE_M, Math.min(a[1], b[1]) - SIDE_M] as const;
  };
  // A car pad beside the house where the plot is wide enough, else in front where it is deep.
  const wide = span(frontN + front, frontN + front + 7);
  let pad: 'side' | 'front' | null = null;
  if (use === 'house' && draw.pad < p.carPads!) {
    if (wide && wide[1] - wide[0] - PAD_W_M >= MIN_HOUSE_W_M + 1) pad = 'side';
    else if (backN - frontN - PAD_D_M - rear >= 7) pad = 'front';
  }
  const { padLeft, place } = draw;
  const setback = pad === 'front' ? PAD_D_M : front;
  const t0 = frontN + setback;
  for (let d = Math.min(wantD, backN - rear - t0); d >= MIN_HOUSE_W_M; d -= 0.5) {
    const band = span(t0, t0 + d);
    if (!band) continue;
    const room = band[1] - band[0] - (pad === 'side' ? PAD_W_M : 0);
    let w = Math.min(room, wantW, (coverage * area) / d);
    if (w < MIN_HOUSE_W_M) continue;
    // Shops and flats fill the width; a house stands anywhere across it, or to one side of its pad.
    if (use !== 'house') w = Math.min(room, (coverage * area) / d);
    const a0 =
      pad === 'side'
        ? padLeft
          ? band[1] - w
          : band[0]
        : band[0] + (use === 'house' ? place : 0.5) * (room - w);
    const ring = rectIn(u, n, a0, a0 + w, t0, t0 + d);
    if (!site.fits(ring, SIDE_M - 0.01)) continue;
    const rules = [
      use === 'house'
        ? 'Detached house'
        : use === 'apartments'
          ? 'Small apartment block (apaato or mansion) on a wide plot'
          : use === 'slab'
            ? 'Mid-rise mansion on the main road'
            : roadside
              ? 'Shop with rooms above, on the main road'
              : 'Corner shop with the family upstairs',
      `${fmt(w)} × ${fmt(d)}, ${fmt(setback)} behind the front`,
      `Side gaps at least ${fmt(SIDE_M)} (Civil Code art. 234)`,
      `Coverage at most ${Math.round(coverage * 100)} %`,
    ];
    if (pad === 'side') rules.push(`One-car pad ${fmt(PAD_W_M)} wide beside it`);
    if (pad === 'front') rules.push('One-car pad in front of it');
    return { plot: plot.id, ring, role: use, attached: false, rules };
  }
  return null;
}

// TASK-574: Tokyo's houses, mansions and shops are `tokyo`, Kyoto's machiya and houses `machiya`
// (the Kyoto preset's `kyoto` parameter); shrines, temples and schools keep the Model city's look.
themed(japanese.styles, (role, p) => {
  if (role === 'townhouse' || (p.kyoto === 1 && (role === 'house' || role === 'shop')))
    return 'machiya';
  return role === 'house' || role === 'apartments' || role === 'slab' || role === 'shop'
    ? 'tokyo'
    : undefined;
});
