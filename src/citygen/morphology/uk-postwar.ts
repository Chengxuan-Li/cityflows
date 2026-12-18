import { themed } from './style';
import { PARKING_PRESETS } from './parking-presets';
import type { Random } from '../../geo/random';
import type { Draft } from './footprints';
import {
  add,
  cross,
  dist,
  dot,
  inside,
  left,
  lerp,
  orientedBox,
  pointPolyline,
  pointSegment,
  polylineLength,
  scale,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer, ROLES } from './network';
import { frameAlong, rectIn, Site } from './site';
import { bezier, pointAlong, StreetDrafts, type DraftStreet } from './street-drafts';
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
 * TASK-559: UK post-war public housing, the council estate of the 1950s to the 1970s.
 *
 * A square of existing roads (a main road on the south) holds the estate. An estate distributor
 * (the spine) crosses it from the main road to the north road in a gentle curve; two estate roads
 * run in from the west and the east roads to the spine at staggered T-junctions, never a
 * crossroads. From every road but the main one, short cul-de-sacs ("closes", the Radburn service
 * roads) run in square to it, each ending in a turning head; houses take no access from the main
 * road. The four or so superblocks are council land, one holding each (no private plots):
 *
 * - low-rise superblocks: terraces of two-storey houses in rows square to the closes and estate
 *   roads, gable ends to the road and fronts to the footpaths between the rows, staggered in pairs;
 *   deck-access maisonette blocks of three to five storeys on the ground left in the middle;
 * - high-rise superblocks ("towers in the park"): point blocks and slab blocks on a lattice along
 *   the superblock's long axis, set in communal green (the superblock is a park) and spaced by the
 *   daylight rule; slabs 110 m long and, half of them (`turnShare`), turning a corner in an L
 *   (TASK-568: Aylesbury's slabs run 100-200 m and join round corners);
 * - square rows linked in pairs (`linkShare`) by a link block across the footpath at their far
 *   ends, a court open to the road (TASK-568: Thamesmead's linked terraces);
 * - every close ends in a garage court: rows of lock-up garages facing its turning head;
 * - a parade of shops with flats above stands on the main road where the spine leaves it, behind a
 *   forecourt.
 *
 * Roofs are flat on the towers, slabs, maisonettes, garages and shops; the terraces have shallow
 * gables in concrete tile. Footpaths (TASK-568, TASK-565's footway): between two neighbouring
 * closes a path runs in from the road and on to the next street (`footpaths`).
 */

/** What a superblock holds; a garden is ground kept open behind a row of houses, not drawn. */
type Kind = 'house' | 'garage' | 'tower' | 'slab' | 'maisonette' | 'shop' | 'garden' | 'path';

/** Lock-up garage bay: 2.6 m wide, 5.4 m deep over its walls (council lock-ups 2.4-2.8 × 4.7-5.2
 * inside). */
const BAY_M = 2.6;
const BAY_DEPTH_M = 5.4;
/** A terrace house's depth, from a shallow wide-frontage plan to a through plan. */
const HOUSE_DEPTH_M: readonly [number, number] = [7.5, 9.5];
const TOWER_M: readonly [number, number] = [18, 22];
/** Deck-access slabs about 10 m deep (Aylesbury's run 100-150 m long). */
const SLAB_DEPTH_M = 10.5;
const MAISONETTE_DEPTH_M = 11;
/** Deck-access maisonette blocks up to this long (Thamesmead's and Aylesbury's low blocks
 * 60-90 m). */
const MAISONETTE_LENGTH_M = 72;
const PARADE_DEPTH_M = 12;
/** A link block between two rows: a house deep. */
const LINK_DEPTH_M = 8;
/** Ground kept open between an outline and the superblock's lot line. */
const MARGIN: Record<Kind, number> = {
  house: 2,
  garage: 0.5,
  tower: 12,
  slab: 10,
  maisonette: 6,
  shop: 1,
  garden: 0,
  path: 0,
};
/** Superblocks smaller than this are a green. */
const MIN_ESTATE_M2 = 2500;
/** A superblock this large may be high-rise. */
const MIN_HIGH_RISE_M2 = 20000;
const SPINE = ' Drive';
/** A loop road's corner radius. */
const LOOP_CORNER_M = 14;
/** Square rows only along a straight stretch of road at least this long. */
const MIN_SQUARE_RUN_M = 40;

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

/** What the zone stage leaves for the footprints of one run. */
interface Plan {
  network: Network;
  spineFoot: Point | null;
  high: Set<number>;
  parade: number;
}
const PLANS = new WeakMap<Context, Plan>();

/** Least distances between outlines, by kind: towers and slabs by the daylight spacing `S`
 * (`highRiseSpacing`), the low-rise by privacy and access. */
function spacingOf(p: Params) {
  const S = p.highRiseSpacing!;
  const high = new Set<Kind>(['tower', 'slab']);
  return (a: Kind, b: Kind): number => {
    // Footpaths: a house's front on one is behind a 2 m strip; the high-rise stand back.
    if (a === 'path' || b === 'path') {
      const other = a === 'path' ? b : a;
      return other === 'path' || other === 'garden' ? 0 : high.has(other) ? 4 : 2;
    }
    // Gardens keep other buildings out; they may meet each other at the fence.
    if (a === 'garden' || b === 'garden') {
      const other = a === 'garden' ? b : a;
      return other === 'garden' ? 0.5 : high.has(other) ? 6 : 1;
    }
    if (high.has(a) && high.has(b)) return a === 'slab' && b === 'slab' ? 0.8 * S : S;
    if (high.has(a) || high.has(b)) {
      const other = high.has(a) ? b : a;
      return other === 'garage' ? 10 : other === 'shop' ? 20 : 0.6 * S;
    }
    const pair = [a, b].sort().join('-');
    const table: Record<string, number> = {
      'house-house': 10,
      'garage-house': 6,
      'house-maisonette': 12,
      'house-shop': 10,
      'garage-garage': 6,
      'garage-maisonette': 8,
      'garage-shop': 6,
      'maisonette-maisonette': 18,
      'maisonette-shop': 12,
      'shop-shop': 6,
    };
    return table[pair] ?? 10;
  };
}

export const ukPostwar: Morphology = {
  id: 'uk-postwar',
  name: 'UK post-war housing',
  country: 'gb',
  sizeM: 700,
  reference: {
    blockM: 'Estates of 5-20 ha; Radburn superblocks with cul-de-sacs',
    streetsM: 'Cul-de-sac service roads 5-6; separate footpaths',
    plotM: 'Council land, one holding; terrace houses 5-6 frontage',
    setbackM: 'Houses 3-6 front gardens; slabs and towers 15-30 apart',
    coverage: '15-25 %; 50-100 homes a hectare',
    storeys: 'Houses 2; deck-access maisonettes 3-5; slabs 6-12; point blocks 12-22',
    roofs: 'Towers flat; houses shallow-pitch concrete tile; precast panels, buff or red brick',
    parking: 'Garage courts of lock-ups (about 2.6 × 5.2) at the closes; undercrofts',
    greenery: 'Amenity grass 30-50 %; Radburn parks about 15 % of the area',
  },
  params: [
    { key: 'curvature', label: 'Spine curvature', min: 0, max: 1, step: 0.05 },
    { key: 'loopShare', label: 'Crescents', min: 0, max: 1, step: 0.05 },
    { key: 'loopWidth', label: 'Crescent width', min: 50, max: 140, step: 5, unit: ' m' },
    { key: 'loopDepth', label: 'Crescent depth', min: 40, max: 120, step: 5, unit: ' m' },
    { key: 'closeLength', label: 'Close length up to', min: 40, max: 160, step: 5, unit: ' m' },
    { key: 'closeGap', label: 'Gap between streets', min: 20, max: 60, step: 1, unit: ' m' },
    { key: 'closeSpacing', label: 'Close spacing', min: 40, max: 200, step: 5, unit: ' m' },
    { key: 'highRiseShare', label: 'High-rise superblocks', min: 0, max: 1, step: 0.05 },
    { key: 'parkShare', label: 'Park', min: 0, max: 0.5, step: 0.05 },
    { key: 'towerShare', label: 'Towers among high-rise', min: 0, max: 1, step: 0.05 },
    { key: 'slabLength', label: 'Slab length', min: 30, max: 200, step: 5, unit: ' m' },
    { key: 'turnShare', label: 'Blocks turning a corner (L)', min: 0, max: 1, step: 0.05 },
    {
      key: 'highRiseSpacing',
      label: 'High-rise spacing',
      min: 20,
      max: 60,
      step: 1,
      unit: ' m',
    },
    { key: 'houseFrontage', label: 'House frontage', min: 4.5, max: 7, step: 0.1, unit: ' m' },
    { key: 'rowHouses', label: 'Houses a terrace up to', min: 3, max: 16, step: 1 },
    { key: 'frontShare', label: 'Rows facing the road', min: 0, max: 1, step: 0.05 },
    { key: 'frontGarden', label: 'Front garden', min: 1, max: 8, step: 0.5, unit: ' m' },
    { key: 'backGarden', label: 'Back garden', min: 6, max: 16, step: 0.5, unit: ' m' },
    { key: 'rowGap', label: 'Gap between facing rows', min: 2, max: 20, step: 0.5, unit: ' m' },
    { key: 'rowSpacing', label: 'Terrace spacing', min: 16, max: 36, step: 0.5, unit: ' m' },
    { key: 'frontPiece', label: 'Houses between steps (facing rows)', min: 1, max: 8, step: 1 },
    { key: 'gableGap', label: 'Gable end from the road', min: 0.5, max: 6, step: 0.5, unit: ' m' },
    { key: 'squarePiece', label: 'Houses between steps (square rows)', min: 1, max: 8, step: 1 },
    { key: 'stagger', label: 'Stagger', min: 0, max: 4, step: 0.25, unit: ' m' },
    { key: 'linkShare', label: 'Rows linked into courts', min: 0, max: 1, step: 0.05 },
    { key: 'maisonettes', label: 'Maisonette blocks', min: 0, max: 1, step: 1, toggle: true },
    { key: 'garageRow', label: 'Lock-ups a row up to (0 none)', min: 0, max: 14, step: 1 },
    { key: 'parade', label: 'Parade of shops', min: 0, max: 1, step: 1, toggle: true },
    { key: 'paradeLength', label: 'Parade length', min: 30, max: 100, step: 5, unit: ' m' },
    {
      key: 'footpaths',
      label: 'Footpaths between the closes',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
    { key: 'treeSpacing', label: 'Street tree spacing', min: 6, max: 40, step: 1, unit: ' m' },
  ],
  defaults: {
    curvature: 0.5,
    loopShare: 0.7,
    loopWidth: 130,
    loopDepth: 65,
    closeLength: 80,
    closeGap: 30,
    closeSpacing: 55,
    highRiseShare: 0.25,
    parkShare: 0.15,
    towerShare: 0.4,
    slabLength: 110,
    turnShare: 0.5,
    highRiseSpacing: 30,
    houseFrontage: 5.4,
    rowHouses: 12,
    frontShare: 0.7,
    frontGarden: 2.5,
    backGarden: 10,
    rowGap: 6,
    rowSpacing: 21,
    frontPiece: 2,
    gableGap: 1.5,
    squarePiece: 6,
    stagger: 1.5,
    linkShare: 0.5,
    maisonettes: 1,
    garageRow: 8,
    parade: 1,
    paradeLength: 60,
    footpaths: 1,
    treeSpacing: 6,
  },
  styles: {
    townhouse: {
      tags: {
        building: { terrace: 1 },
        'roof:shape': { gabled: 7, hipped: 1, flat: 2 },
        'roof:material': { concrete: 5, roof_tiles: 3, '-': 2 },
        'roof:colour': { '#5a524c': 3, '#6e4a3c': 2, '#4a4a4a': 2, '-': 1 },
        'building:material': { brick: 7, plaster: 2, wood: 1 },
        'building:colour': {
          '#c9b48a': 3,
          '#a5674e': 3,
          '#c2a171': 2,
          '#e8e4da': 1,
          '-': 1,
        },
      },
      levels: [2, 3],
      built: [1950, 1979],
    },
    apartments: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 3, asphalt: 1 },
        'roof:colour': { '-': 1 },
        'building:material': { brick: 5, concrete: 3 },
        'building:colour': { '#a5674e': 2, '#c9b48a': 3, '#b8b2a6': 2, '-': 1 },
      },
      levels: [3, 6],
      built: [1955, 1975],
    },
    slab: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 3, asphalt: 1 },
        'roof:colour': { '-': 1 },
        // TASK-573: the theme's concrete panels and greys apply.
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [6, 12],
      built: [1952, 1975],
    },
    tower: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 3, asphalt: 1 },
        'roof:colour': { '-': 1 },
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [12, 22],
      built: [1958, 1975],
    },
    shop: {
      tags: {
        building: { retail: 3, commercial: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 2, asphalt: 1 },
        'roof:colour': { '-': 1 },
        'building:material': { brick: 5, concrete: 2 },
        'building:colour': { '#a5674e': 2, '#c9b48a': 2, '-': 1 },
      },
      levels: [2, 3],
      built: [1955, 1970],
    },
    garage: {
      tags: {
        building: { garages: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 2, metal: 1 },
        'roof:colour': { '-': 1 },
        'building:material': { brick: 3, concrete: 2 },
        'building:colour': { '#a5674e': 1, '#b8b2a6': 1, '-': 1 },
      },
      levels: [1, 1],
      built: [1955, 1975],
    },
  },
  build: {
    streets(ctx) {
      return estateStreets(ctx);
    },
    zone(ctx, blocks, network) {
      const p = ctx.params;
      const random = ctx.random('zone');
      const spine = network.streets.find((s) => s.name.endsWith(SPINE));
      const spineFoot = spine ? network.points[spine.nodes[0]!]! : null;
      const estates = blocks
        .filter((b) => b.lot && signedArea(b.lot) >= MIN_ESTATE_M2)
        .map((b) => b.id);
      // The parade: the superblock on the main road nearest the spine's foot.
      let parade = -1,
        best = Infinity;
      if (p.parade === 1 && spineFoot)
        for (const id of estates) {
          const b = blocks[id]!;
          if (!b.edgeRoles.includes('arterial')) continue;
          const d = Math.min(...b.lot!.map((q) => dist(q, spineFoot)));
          if (d < best) [best, parade] = [d, id];
        }
      // Towers and slabs go to the large superblocks only; a crescent's island is houses.
      const large = estates.filter((id) => signedArea(blocks[id]!.lot!) >= MIN_HIGH_RISE_M2);
      // The high-rise superblocks: those whose area together comes nearest `highRiseShare` of
      // the estate's.
      const pool = large.filter((id) => id !== parade);
      const areaOf = (id: number) => signedArea(blocks[id]!.lot!);
      const target = p.highRiseShare! * estates.reduce((sum, id) => sum + areaOf(id), 0);
      let bestSet = 0,
        bestGap = target;
      for (let set = 1; set < 1 << Math.min(pool.length, 10); set++) {
        let sum = 0;
        for (let k = 0; k < pool.length && k < 10; k++) if (set & (1 << k)) sum += areaOf(pool[k]!);
        const gap = Math.abs(sum - target) * random.uniform(0.9, 1.1);
        if (gap < bestGap) [bestGap, bestSet] = [gap, set];
      }
      const high = new Set(pool.filter((_, k) => k < 10 && bestSet & (1 << k)));
      // The estate's park: the large superblock left whose area comes nearest `parkShare` of the
      // estate's, open grass with no building (the towers stand in their own grounds).
      let park = -1,
        parkGap = Infinity;
      const parkTarget = p.parkShare! * estates.reduce((sum, id) => sum + areaOf(id), 0);
      // A close into the park would lead nowhere: each counts as 20,000 m² off the target.
      const closesOf = (id: number) =>
        new Set(blocks[id]!.edgeStreets.filter((k) => network.streets[k]!.role === 'cul-de-sac'))
          .size;
      for (const id of pool) {
        const miss = Math.abs(areaOf(id) - parkTarget) + 20000 * closesOf(id);
        if (!high.has(id) && miss < parkGap) [park, parkGap] = [id, miss];
      }
      PLANS.set(ctx, { network, spineFoot, high, parade });
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (!estates.includes(b.id)) return { use: 'park', subdivision: { kind: 'none' } };
        if (b.id === park) return { use: 'park', subdivision: { kind: 'none' } };
        // Council land, one holding a superblock.
        return { use: 'perimeter', subdivision: { kind: 'whole' } };
      });
    },
    footprints(ctx, plot, block) {
      const plan = PLANS.get(ctx);
      if (!plan) throw new Error('The estate was not zoned');
      return estateLayout(ctx, plot, block, plan);
    },
    ...PARKING_PRESETS['uk-postwar'],
    greenery: ['park', 'street-trees'],
  },
};

/** A polyline with its inner corners rounded to radius `r` (or less, where its legs are short). */
function rounded(line: Point[], r: number): Point[] {
  const out: Point[] = [line[0]!];
  for (let k = 1; k + 1 < line.length; k++) {
    const a = line[k - 1]!,
      c = line[k]!,
      b = line[k + 1]!;
    const d = Math.min(r, dist(a, c) / 2, dist(c, b) / 2);
    const p0 = add(c, unit(sub(a, c)), d),
      p1 = add(c, unit(sub(b, c)), d);
    out.push(...bezier(p0, lerp(p0, c, 0.55), lerp(p1, c, 0.55), p1, 3));
  }
  out.push(line.at(-1)!);
  return out;
}

/** A point on a line, or the line's vertex where it lies within a few centimetres of one: a street
 * joined that near a vertex would get no node of its own on the line, and be left unjoined
 * (TASK-568: a close at 1,000 m, seed 2). */
function snapped(line: Point[], q: Point): Point {
  for (const v of line) if (dist(v, q) < 0.05) return v;
  return q;
}

/** The estate's roads: the square of existing roads, the spine, two estate roads and the closes. */
function estateStreets(ctx: Context): Network {
  const p = ctx.params;
  const random = ctx.random('streets');
  const name = namer(ctx.random('names'));
  const h = ctx.sizeM / 2;
  const drafts = new StreetDrafts();
  const south = drafts.add(
    'arterial',
    [
      { x: -h, y: -h },
      { x: h, y: -h },
    ],
    name(' Road'),
  );
  const east = drafts.add(
    'collector',
    [
      { x: h, y: -h },
      { x: h, y: h },
    ],
    name(' Road'),
  );
  const north = drafts.add(
    'local',
    [
      { x: h, y: h },
      { x: -h, y: h },
    ],
    name(' Avenue'),
  );
  const west = drafts.add(
    'collector',
    [
      { x: -h, y: h },
      { x: -h, y: -h },
    ],
    name(' Lane'),
  );

  // The spine: north from the main road, a gentle S, into the north road.
  const xs = random.uniform(-0.15, 0.15) * h,
    xn = xs + (random.next() < 0.5 ? -1 : 1) * random.uniform(0.05, 0.2) * h;
  const y0 = -h + Math.min(60, 0.25 * h),
    y1 = h - Math.min(60, 0.25 * h);
  const third = (y1 - y0) / 3;
  const bend = random.uniform(-1, 1) * 0.3 * h * p.curvature!;
  const body = bezier(
    { x: xs, y: y0 },
    { x: xs + bend, y: y0 + third },
    { x: xn - bend, y: y1 - third },
    { x: xn, y: y1 },
    20,
  );
  const spine = drafts.add('local', [{ x: xs, y: -h }, ...body, { x: xn, y: h }], name(SPINE));
  drafts.join(south, spine.line[0]!);
  drafts.join(north, spine.line.at(-1)!);

  // Two estate roads to the spine, their junctions staggered: T-junctions, never a crossroads.
  const ends = spine.line.slice(2, -2);
  const nearest = (y: number, not?: Point) =>
    ends
      .filter((q) => !not || Math.abs(q.y - not.y) > 0.25 * h)
      .reduce<Point | null>((b, q) => (!b || Math.abs(q.y - y) < Math.abs(b.y - y) ? q : b), null);
  const yw = random.uniform(-0.3, 0.3) * h;
  const tw = nearest(yw);
  const roadTo = (from: Point, target: Point, side: DraftStreet) => {
    const run = target.x - from.x;
    const line = bezier(
      from,
      { x: from.x + run / 3, y: from.y },
      { x: target.x - run / 3, y: target.y + random.uniform(-0.15, 0.15) * Math.abs(run) },
      target,
      20,
    );
    drafts.add('local', line, name(' Way'));
    drafts.join(side, from);
  };
  if (tw && tw.x + h > 120) roadTo({ x: -h, y: yw }, tw, west);
  const ye = Math.max(-0.6 * h, Math.min(0.6 * h, yw + (random.next() < 0.5 ? -1 : 1) * 0.45 * h));
  const te = nearest(ye, tw ?? undefined);
  if (te && h - te.x > 120) roadTo({ x: h, y: ye }, te, east);

  // Crescents and closes. Off the estate roads (spine and ways) a crescent: a loop road out from
  // the road and back to it, its island a court of houses; off every road but the main one a
  // close: a short cul-de-sac square to it. Each keeps `gap` from every other street, and from its
  // own road as it leaves and rejoins it.
  const gap = p.closeGap!;
  const estateRoads = new Set(drafts.drafts.filter((d) => d.role === 'local' && d !== north));
  const clear = (line: Point[], parent: DraftStreet) => {
    const total = polylineLength(line);
    // Points every 5 m along the line, with their arc length.
    const samples: { q: Point; t: number }[] = [{ q: line[0]!, t: 0 }];
    let t0 = 0;
    for (let k = 1; k < line.length; k++) {
      const l = dist(line[k - 1]!, line[k]!);
      for (let x = 5; x < l; x += 5)
        samples.push({ q: lerp(line[k - 1]!, line[k]!, x / l), t: t0 + x });
      t0 += l;
      samples.push({ q: line[k]!, t: t0 });
    }
    for (const { q, t } of samples) {
      if ((Math.abs(q.x) > h - 25 || Math.abs(q.y) > h - 25) && pointPolyline(q, parent.line) > 1)
        return false;
      const tt = Math.min(t, total - t);
      for (const d of drafts.drafts) {
        const e = pointPolyline(q, d.line);
        if (d === parent ? e < 0.9 * Math.min(tt, gap) - 1e-6 : e < gap) return false;
      }
    }
    return true;
  };
  // First the crescents, on both sides of the estate roads.
  for (const parent of estateRoads) {
    const total = polylineLength(parent.line);
    for (const side of [1, -1]) {
      for (let s = 30 + random.uniform(0, 30); s < total - 40;) {
        const width = p.loopWidth! * random.uniform(0.7, 1.4);
        const depth = p.loopDepth! * random.uniform(0.7, 1.3);
        if (random.next() >= p.loopShare! || s + width > total - 30) {
          s += 30;
          continue;
        }
        const { p: at0, u } = pointAlong(parent.line, s);
        const { p: at1, u: u2 } = pointAlong(parent.line, s + width);
        const start = snapped(parent.line, at0),
          end = snapped(parent.line, at1);
        // A loop road: half square to the road (out, across and back, corners rounded), half a
        // crescent bowed out from it (more squared loops order the network past Thamesmead's).
        const o0 = scale(left(u), side),
          o1 = scale(left(u2), side);
        const arch =
          random.next() < 0.5
            ? rounded([start, add(start, o0, depth), add(end, o1, depth), end], LOOP_CORNER_M)
            : bezier(
                start,
                add(start, o0, (4 / 3) * depth),
                add(end, o1, (4 / 3) * depth),
                end,
                15,
              );
        if (!clear(arch, parent)) {
          s += 15;
          continue;
        }
        drafts.add('local', arch, name(' Crescent'));
        drafts.join(parent, start);
        drafts.join(parent, end);
        s += width + gap;
      }
    }
  }
  // Then the closes, off every road but the main one (a crescent's among them).
  const closes: { parent: DraftStreet; s: number; side: number }[] = [];
  for (const parent of drafts.drafts.filter((d) => d.role !== 'arterial')) {
    const total = polylineLength(parent.line);
    for (const side of [1, -1]) {
      for (let s = 30; s < total - 30;) {
        const { p: at, u } = pointAlong(parent.line, s);
        const start = snapped(parent.line, at);
        const out = scale(left(u), side);
        let accepted: Point[] | null = null;
        for (let length = p.closeLength!; length >= 35 && !accepted; length -= 10) {
          const line = [start, add(start, out, length)];
          if (clear(line, parent)) accepted = line;
        }
        if (!accepted) {
          s += 10;
          continue;
        }
        drafts.add('cul-de-sac', accepted, name(' Close'));
        drafts.join(parent, accepted[0]!);
        closes.push({ parent, s, side });
        s += p.closeSpacing!;
      }
    }
  }
  if (p.footpaths === 1) footpaths(drafts, closes, h);
  return drafts.network();
}

/** A footpath keeps this far from streets other than the two it joins. */
const PATH_CLEAR_M = 7;
/** A footpath runs on at most this far before it meets a street. */
const MAX_PATH_M = 220;

/** The point of a polyline nearest `q`. */
function nearestOn(line: Point[], q: Point): Point {
  let best = line[0]!,
    bestD = Infinity;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1]!,
      d = sub(line[k]!, a);
    const t = Math.max(0, Math.min(1, dot(sub(q, a), d) / Math.max(dot(d, d), 1e-12)));
    const x = add(a, d, t);
    if (dist(x, q) < bestD) [best, bestD] = [x, dist(x, q)];
  }
  return best;
}

/**
 * Estate paths (TASK-568; the footway of TASK-565): the Radburn footpath network apart from the
 * roads (Thamesmead's and Aylesbury's 13-19 km of paths a km²). Between two neighbouring closes
 * off the same road, a path leaves the road midway and runs on beside them, square to the road,
 * into the superblock until it meets the next street (a close from the other side, or a road),
 * at most `MAX_PATH_M`; it keeps `PATH_CLEAR_M` from every other street. Paths split no block;
 * buildings keep off them (`estateLayout`).
 */
function footpaths(
  drafts: StreetDrafts,
  closes: { parent: DraftStreet; s: number; side: number }[],
  h: number,
) {
  const groups = new Map<DraftStreet, Map<number, number[]>>();
  for (const c of closes) {
    const bySide = groups.get(c.parent) ?? new Map<number, number[]>();
    bySide.set(c.side, [...(bySide.get(c.side) ?? []), c.s]);
    groups.set(c.parent, bySide);
  }
  const inArea = (q: Point) => Math.abs(q.x) < h - 1 && Math.abs(q.y) < h - 1;
  for (const [parent, bySide] of groups)
    for (const [side, ss] of bySide) {
      const sorted = ss.toSorted((a, b) => a - b);
      for (let k = 0; k + 1 < sorted.length; k++) {
        if (sorted[k + 1]! - sorted[k]! < 2 * PATH_CLEAR_M + 10) continue;
        const { p: at, u } = pointAlong(parent.line, (sorted[k]! + sorted[k + 1]!) / 2);
        const start = snapped(parent.line, at);
        const out = scale(left(u), side);
        // On until a street other than the road it leaves.
        let hit: { d: DraftStreet; q: Point } | null = null;
        let clear = true;
        for (let t = 2; t <= MAX_PATH_M && !hit && clear; t += 2) {
          const q = add(start, out, t);
          if (!inArea(q)) clear = false;
          for (const d of drafts.drafts) {
            const e = pointPolyline(q, d.line);
            if (d === parent ? t > 5 && e < 1 : e < 1) {
              hit = { d, q: nearestOn(d.line, q) };
              break;
            }
            if (d !== parent && t > PATH_CLEAR_M && e < PATH_CLEAR_M) {
              // Near a street: fine only where it is the one the path is about to meet.
              const ahead = add(start, out, t + PATH_CLEAR_M + 2);
              if (pointPolyline(ahead, d.line) > e && !crosses(start, ahead, d.line)) clear = false;
            }
          }
        }
        if (!hit || !clear || hit.d === parent || dist(start, hit.q) < 25) continue;
        drafts.add('footway', [start, hit.q], '');
        drafts.join(parent, start);
        drafts.join(hit.d, hit.q);
      }
    }
}

/** Whether segment a-b crosses the polyline. */
function crosses(a: Point, b: Point, line: Point[]): boolean {
  for (let k = 1; k < line.length; k++) {
    const c = line[k - 1]!,
      d = line[k]!;
    const s1 = cross(sub(b, a), sub(c, a)),
      s2 = cross(sub(b, a), sub(d, a)),
      s3 = cross(sub(d, c), sub(a, c)),
      s4 = cross(sub(d, c), sub(b, c));
    if (s1 * s2 < 0 && s3 * s4 < 0) return true;
  }
  return false;
}

/** The buildings of one superblock, all on its one plot. */
function estateLayout(ctx: Context, plot: Plot, block: Block, plan: Plan): Draft[] {
  const p = ctx.params;
  const random = ctx.random(`estate:${block.id}`);
  const site = new Site<Kind>(plot.ring, spacingOf(p));
  const out: Draft[] = [];
  const high = plan.high.has(block.id);
  const put = (
    ring: Point[],
    kind: Kind,
    role: Draft['role'],
    rules: string[],
    group = -1,
    attached = false,
  ) => {
    site.place(ring, kind, group);
    out.push({ plot: plot.id, ring, role, attached, rules });
  };

  // The footpaths across the superblock first: nothing is built on them.
  const half = ROLES.footway.clearance;
  for (const s of plan.network.streets) {
    if (s.role !== 'footway') continue;
    const [a, b] = [plan.network.points[s.nodes[0]!]!, plan.network.points[s.nodes.at(-1)!]!];
    if (!inside(lerp(a, b, 0.5), plot.ring)) continue;
    const u = unit(sub(b, a));
    site.place(rectIn(u, left(u), 0, dist(a, b), -half, half, a), 'path');
  }
  if (block.id === plan.parade && plan.spineFoot) parade(block, plan.spineFoot, p, site, put);
  if (p.garageRow! > 0) garageCourts(block, plan.network, p, site, put);
  if (!high) terraces(block, p, random, site, put);
  highRise(plot, high, p, random, site, put);
  return out;
}

type Put = (
  ring: Point[],
  kind: Kind,
  role: Draft['role'],
  rules: string[],
  group?: number,
  attached?: boolean,
) => void;

/** The parade: shops with flats above, behind a forecourt on the main road, by the spine. */
function parade(block: Block, foot: Point, p: Params, site: Site<Kind>, put: Put) {
  const lot = block.lot!;
  let edge: { a: Point; b: Point } | null = null;
  for (let i = 0; i < lot.length; i++) {
    if (block.edgeRoles[i] !== 'arterial') continue;
    const a = lot[i]!,
      b = lot[(i + 1) % lot.length]!;
    if (!edge || dist(a, b) > dist(edge.a, edge.b)) edge = { a, b };
  }
  if (!edge) return;
  const f = frameAlong(edge.a, edge.b);
  const fromA = dist(edge.a, foot) < dist(edge.b, foot);
  for (let length = p.paradeLength!; length >= 30; length -= 10)
    for (let shift = 8; shift + length < f.length - 8; shift += 6) {
      const s0 = fromA ? shift : f.length - shift - length;
      const ring = f.rect(s0, s0 + length, 6, 6 + PARADE_DEPTH_M);
      if (!site.fits(ring, 1) || !site.clear(ring, 'shop')) continue;
      put(ring, 'shop', 'shop', [
        `Parade of shops with flats above, ${fmt(length)} × ${fmt(PARADE_DEPTH_M)}`,
        'Behind a 6 m forecourt on the main road, where the estate spine leaves it',
      ]);
      return;
    }
}

/** Each close's garage court: rows of lock-ups facing its turning head, across its end and along
 * both sides of its last stretch. */
function garageCourts(block: Block, network: Network, p: Params, site: Site<Kind>, put: Put) {
  const closes = [...new Set(block.edgeStreets)]
    .map((i) => network.streets[i]!)
    .filter((s) => s.role === 'cul-de-sac');
  const clearance = ROLES['cul-de-sac'].clearance;
  const front = clearance + 1;
  for (const close of closes) {
    const line = close.nodes.map((k) => network.points[k]!);
    const end = line.at(-1)!;
    const u = unit(sub(end, line.at(-2)!));
    const n = left(u);
    const length = polylineLength(line);
    const rows: { ring: (g: number) => Point[]; max: number; where: string }[] = [
      {
        // Across the end, beyond the turning head.
        ring: (g) =>
          rectIn(u, n, front, front + BAY_DEPTH_M, (-g * BAY_M) / 2, (g * BAY_M) / 2, end),
        max: p.garageRow!,
        where: 'across the end of the close',
      },
      ...[1, -1].map((side) => ({
        // Along a side of the last stretch, ending at the head.
        ring: (g: number) => {
          const t0 = side > 0 ? front : -front - BAY_DEPTH_M;
          return rectIn(u, n, -2 - g * BAY_M, -2, t0, t0 + BAY_DEPTH_M, end);
        },
        max: Math.min(p.garageRow!, Math.floor((length - 30) / BAY_M)),
        where: 'along the close',
      })),
    ];
    for (const row of rows)
      for (let g = row.max; g >= 3; g--) {
        const ring = row.ring(g);
        if (!site.fits(ring, MARGIN.garage) || !site.clear(ring, 'garage')) continue;
        put(ring, 'garage', 'garage', [
          `Garage court: ${g} lock-ups of ${fmt(BAY_M)} × ${fmt(BAY_DEPTH_M)} ${row.where}`,
          'Doors to the turning head; cars back out onto it',
        ]);
        break;
      }
  }
}

/** The lot's sides as straight runs: consecutive edges on one street role whose corners all lie
 * within `tol` of the chord between the run's ends (a curve becomes chords about 20-30 m long). */
function straightRuns(lot: Point[], roles: StreetRole[], tol = 1.5) {
  const n = lot.length;
  // Start at the sharpest corner, so that no run wraps round the ring's start.
  let start = 0,
    sharpest = 2;
  for (let i = 0; i < n; i++) {
    const a = unit(sub(lot[i]!, lot[(i + n - 1) % n]!)),
      b = unit(sub(lot[(i + 1) % n]!, lot[i]!));
    if (dot(a, b) < sharpest) [sharpest, start] = [dot(a, b), i];
  }
  const runs: { a: Point; b: Point; role: StreetRole }[] = [];
  for (let k = 0; k < n;) {
    const i = (start + k) % n;
    let m = 1;
    while (k + m < n && roles[(start + k + m) % n] === roles[i]) {
      const a = lot[i]!,
        b = lot[(start + k + m + 1) % n]!;
      let ok = true;
      for (let q = 1; q <= m && ok; q++) ok = pointSegment(lot[(i + q) % n]!, a, b) <= tol;
      if (!ok) break;
      m++;
    }
    runs.push({ a: lot[i]!, b: lot[(start + k + m) % n]!, role: roles[i]! });
    k += m;
  }
  return runs;
}

/** Terraces along the closes and estate roads. Along some sides (`frontShare`) rows face the
 * road behind front gardens, with back gardens behind them; then, from every side, rows square to
 * it fill the ground behind in tiers: gable ends to the road and fronts to footpaths between the
 * rows (Radburn). Rows are built in pairs of houses, staggered. */
function terraces(block: Block, p: Params, random: Random, site: Site<Kind>, put: Put) {
  const lot = block.lot!;
  const fw = p.houseFrontage!;
  const pitch = Math.max(p.rowSpacing!, HOUSE_DEPTH_M[1] + 6);
  const stagger = Math.min(p.stagger!, HOUSE_DEPTH_M[0] - 4);
  /** Each row its own depth: plans differ from one contract to the next. */
  const depthOf = () => random.uniform(HOUSE_DEPTH_M[0], HOUSE_DEPTH_M[1]);
  const garden = p.frontGarden!;
  const ROWS: StreetRole[] = ['cul-de-sac', 'local', 'collector'];
  let group = 0;
  const row = (pieces: Point[][], houses: number, hd: number, rules: string[], g = group) => {
    if (!pieces.every((r) => site.fits(r, MARGIN.house) && site.clear(r, 'house', g))) return false;
    if (g === group) group++;
    for (const r of pieces)
      put(
        r,
        'house',
        'townhouse',
        [
          `Terrace of ${houses} houses, ${fmt(fw)} frontage, ${fmt(hd)} deep`,
          ...rules,
          stagger > 0 ? `Stepped by ${fmt(stagger)} between pieces` : 'In a straight row',
        ],
        g,
        pieces.length > 1,
      );
    return true;
  };
  const sides = straightRuns(lot, block.edgeRoles)
    .filter((e) => ROWS.includes(e.role) && dist(e.a, e.b) >= 3 * fw)
    .map((e) => ({ ...e, facing: random.next() < p.frontShare! }));
  for (const { a, b } of sides.filter((e) => e.facing)) {
    const f = frameAlong(a, b);
    for (let s = 2; s <= f.length - 3 * fw;) {
      let placed = false;
      const hd = depthOf();
      const per = p.frontPiece!;
      for (let houses = p.rowHouses!; houses >= 3 && !placed; houses--) {
        if (s + houses * fw > f.length - 2) continue;
        const pieces: Point[][] = [];
        for (let j = 0; j * per < houses; j++) {
          const width = Math.min(per, houses - per * j) * fw;
          const t = garden + (j % 2) * stagger;
          pieces.push(f.rect(s + per * j * fw, s + per * j * fw + width, t, t + hd));
        }
        // Behind the row its back gardens, as deep as fit, at least 6 m.
        const back = garden + stagger + hd;
        let yard: Point[] | null = null;
        for (let d = p.backGarden!; d >= 6 && !yard; d -= 1) {
          const ring = f.rect(s, s + houses * fw, back, back + d);
          if (site.fits(ring, 0) && site.clear(ring, 'garden', group)) yard = ring;
        }
        if (!yard) continue;
        const rules = [
          `Facing the road behind ${fmt(garden)} front gardens`,
          `Back gardens up to ${fmt(p.backGarden!)} deep`,
        ];
        const g = group;
        if (row(pieces, houses, hd, rules)) {
          site.place(yard, 'garden', g);
          placed = true;
          s += houses * fw + p.rowGap!;
        }
      }
      if (!placed) s += 2;
    }
  }
  // Square rows in tiers, each `rowHouses` long and a footpath beyond the last.
  const rowLength = p.rowHouses! * fw;
  for (const { a, b, facing } of sides) {
    const f = frameAlong(a, b);
    // Square rows stand along a straight stretch of road, not fanned round a curve.
    if (f.length < MIN_SQUARE_RUN_M) continue;
    const first = facing ? garden + stagger + HOUSE_DEPTH_M[1] + p.backGarden! + 4 : p.gableGap!;
    for (let tier = 0; tier < 8; tier++) {
      let any = false;
      let k = 0;
      // The rows of a tier, one group: a pair of them may be linked into a court (below).
      const tierGroup = group++;
      const placed: { k: number; s: number; hd: number; t1: number; shift: number }[] = [];
      for (let s = 4; s + HOUSE_DEPTH_M[1] + stagger <= f.length - 4; s += pitch, k++) {
        const hd = depthOf();
        // Alternate rows step in from the road, so that the gable ends do not line up.
        const t0 = first + tier * (rowLength + 8) + (k % 2) * random.uniform(1, 3);
        for (let houses = p.rowHouses!; houses >= 3; houses--) {
          const pieces: Point[][] = [];
          const per = p.squarePiece!;
          for (let j = 0; j * per < houses; j++) {
            const shift = (j % 2) * stagger;
            const width = Math.min(per, houses - per * j) * fw;
            const ta = t0 + per * j * fw;
            pieces.push(f.rect(s + shift, s + shift + hd, ta, ta + width));
          }
          const rules = [
            tier === 0 && !facing
              ? `Gable end ${fmt(t0)} from the road; rows ${fmt(pitch)} apart, fronts to footpaths`
              : `Rows ${fmt(pitch)} apart, square to the road, fronts to footpaths`,
          ];
          if (row(pieces, houses, hd, rules, tierGroup)) {
            const last = Math.ceil(houses / per) - 1;
            placed.push({ k, s, hd, t1: t0 + houses * fw, shift: (last % 2) * stagger });
            any = true;
            break;
          }
        }
      }
      // Linked terraces: two neighbouring rows joined at their far ends by a link block across
      // the footpath between them, a court open to the road (Thamesmead's linked rows).
      for (let i = 0; i + 1 < placed.length; i++) {
        const r0 = placed[i]!,
          r1 = placed[i + 1]!;
        if (r1.k !== r0.k + 1 || random.next() >= p.linkShare!) continue;
        const t1 = Math.min(r0.t1, r1.t1);
        const s0 = r0.s + r0.shift + r0.hd,
          s1 = r1.s + r1.shift;
        if (s1 - s0 < 4) continue;
        const ring = f.rect(s0, s1, t1 - LINK_DEPTH_M, t1);
        if (!site.fits(ring, MARGIN.house) || !site.clear(ring, 'house', tierGroup)) continue;
        put(
          ring,
          'house',
          'townhouse',
          [
            'Link block: two rows joined at their far ends round a court',
            `${fmt(s1 - s0)} across the footpath, ${fmt(LINK_DEPTH_M)} deep`,
          ],
          tierGroup,
          true,
        );
        i++;
      }
      if (!any && tier > 0) break;
    }
  }
}

/** Towers and slabs on a lattice along the superblock's long axis (or, in a low-rise superblock,
 * maisonette blocks on the ground the terraces leave). */
function highRise(
  plot: Plot,
  high: boolean,
  p: Params,
  random: Random,
  site: Site<Kind>,
  put: Put,
) {
  if (!high && p.maisonettes !== 1) return;
  const box = orientedBox(plot.ring);
  const S = p.highRiseSpacing!;
  const length = high ? p.slabLength! : Math.min(p.slabLength!, MAISONETTE_LENGTH_M);
  const depth = high ? SLAB_DEPTH_M : MAISONETTE_DEPTH_M;
  const pu = length + (high ? 0.8 * S : 18),
    pv = depth + (high ? 0.8 * S : 18);
  const ou = random.next() * pu,
    ov = random.next() * pv;
  const cells: Point[] = [];
  for (let a = -box.length / 2 - ou; a < box.length / 2 + pu; a += pu)
    for (let b = -box.width / 2 - ov; b < box.width / 2 + pv; b += pv)
      cells.push(add(add(box.centre, box.u, a), box.v, b));
  // A random order, so that the lattice fills from no one side.
  for (let k = cells.length - 1; k > 0; k--) {
    const r = Math.floor(random.next() * (k + 1));
    [cells[k], cells[r]] = [cells[r]!, cells[k]!];
  }
  const u = box.u,
    v = box.v;
  const at = (c: Point, l: number, w: number) => rectIn(u, v, -l / 2, l / 2, -w / 2, w / 2, c);
  const tryTower = (c: Point) => {
    const side = random.uniform(TOWER_M[0], TOWER_M[1]);
    const ring = at(c, side, side);
    if (!site.fits(ring, MARGIN.tower) || !site.clear(ring, 'tower')) return false;
    put(ring, 'tower', 'tower', [
      `Point block, ${fmt(side)} square, flats round a central core`,
      `At least ${fmt(S)} from other towers and slabs, ${fmt(MARGIN.tower)} of green to the roads`,
    ]);
    return true;
  };
  /** A slab, or with `turnShare` of the time an L: a wing turning square at one end, joined to
   * it at the deck (Aylesbury's and Thamesmead's blocks run on round corners). */
  const ell = (c: Point, l: number, w: number, side: 1 | -1, end: 1 | -1): Point[] => {
    const local = [
      [-l / 2, -depth / 2],
      [l / 2, -depth / 2],
      [l / 2, depth / 2 + w],
      [l / 2 - depth, depth / 2 + w],
      [l / 2 - depth, depth / 2],
      [-l / 2, depth / 2],
    ];
    const ring = local.map(([a, b]) => add(add(c, u, end * a!), v, side * b!));
    return signedArea(ring) > 0 ? ring : ring.reverse();
  };
  const trySlab = (c: Point) => {
    const kind: Kind = high ? 'slab' : 'maisonette';
    const turn = random.next() < p.turnShare!;
    const wing = random.uniform(0.3, 0.5) * length;
    const first = random.next() < 0.5 ? 1 : -1;
    const turns: [1 | -1, 1 | -1][] = [
      [first, 1],
      [first, -1],
      [-first as 1 | -1, 1],
      [-first as 1 | -1, -1],
    ];
    for (const share of [1, 0.8, 0.6]) {
      const l = length * share;
      if (l < 24) break;
      const shapes: [number, 1 | -1, 1 | -1][] = [
        ...(turn ? turns.map(([sd, en]): [number, 1 | -1, 1 | -1] => [wing, sd, en]) : []),
        [0, 1, 1],
      ];
      for (const [w, side, end] of shapes) {
        const ring = w > 0 ? ell(c, l, w, side, end) : at(c, l, depth);
        if (!site.fits(ring, MARGIN[kind]) || !site.clear(ring, kind)) continue;
        const shape = w > 0 ? `an L: ${fmt(l)} and a ${fmt(w)} wing` : fmt(l);
        put(
          ring,
          kind,
          high ? 'slab' : 'apartments',
          high
            ? [
                `Slab block, ${shape}, ${fmt(depth)} deep, deck access`,
                `Along the superblock's long axis, ${fmt(0.8 * S)} from other slabs`,
              ]
            : [
                `Deck-access maisonettes, ${shape}, ${fmt(depth)} deep`,
                'On the ground the terraces leave',
              ],
        );
        return true;
      }
    }
    return false;
  };
  // Each cell tries its centre, then places a quarter of a cell off it (a block cut by closes).
  const near = (c: Point) =>
    [0, 0.25, -0.25].flatMap((a) => [0, 0.25, -0.25].map((b) => add(add(c, u, a * pu), v, b * pv)));
  for (const c of cells) {
    const tower = high && random.next() < p.towerShare!;
    for (const q of near(c)) {
      if (tower ? tryTower(q) || trySlab(q) : trySlab(q) || (high && tryTower(q))) break;
    }
  }
}

// TASK-573: the estates in the Model city's postwar theme (garages and sheds keep their own look).
themed(ukPostwar.styles, (role) =>
  role === 'garage' || role === 'workshop' ? undefined : 'uk-postwar',
);
