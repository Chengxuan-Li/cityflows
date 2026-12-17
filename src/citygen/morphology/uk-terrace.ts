import { attached, type Draft } from './footprints';
import { dist, dot, sub, unit, type Point } from './geometry';
import { namer, ROLES } from './network';
import { across, behind, frameOf, outline } from './plot-frame';
import type { Block, Context, Morphology, NetworkStreet, Plot, StreetRole, Zoning } from './types';

/**
 * TASK-558: Victorian and Edwardian by-law terraces. Long parallel terrace streets (36 ft by-law
 * streets, here 13 m between the lot lines), each lined on both sides by a row of narrow plots;
 * between two streets the rows stand back to back, with a back alley between their yards where
 * `alleys` is on. Cross streets close the rows every `terraceLength` metres; the one in the middle
 * is the high road, a collector. Only the terrace streets give plots a front, so the rows run to
 * the cross streets and the last house's side wall stands on them (the end of terrace).
 *
 * Each house is two storeys on the street line or behind a small front garden (a share of the
 * streets has them), the main body two rooms deep across the plot's whole width, and a narrower
 * rear outrigger (the back kitchen and scullery) along one party wall, paired with the
 * neighbour's so that the two share a wall and their yards open beside them; the yard behind is
 * at least 10 ft deep as the by-laws asked. The end houses on the high road are corner shops or
 * pubs, and a share of those on the other cross streets.
 */

const FRONTING: StreetRole[] = ['street'];
/** The by-law rear yard: 10 ft deep at least. */
const YARD_MIN_M = 3;

/** Where the terrace streets, alleys and cross streets lie. */
function layout(ctx: Context) {
  const p = ctx.params;
  const alleys = p.alleys === 1;
  const depth = p.plotDepth!;
  // Street centre to street centre: two plots, the street's clearance on each side, the alley's.
  const period = 2 * (ROLES.street.clearance + depth) + (alleys ? 2 * ROLES.alley.clearance : 0);
  const rows = Math.max(2, Math.floor(ctx.sizeM / period));
  const ys = Array.from({ length: rows + 1 }, (_, j) => (j - rows / 2) * period);
  const spacing = p.terraceLength! + 2 * ROLES.local.clearance;
  const cols = Math.max(2, Math.round(ctx.sizeM / spacing));
  const random = ctx.random('cross');
  const xs = Array.from({ length: cols + 1 }, (_, i) => {
    const x = (i - cols / 2) * spacing;
    return i === 0 || i === cols ? x : x + random.uniform(-0.12, 0.12) * spacing;
  });
  const high = p.highRoad === 1 ? Math.floor(cols / 2) : -1;
  return { alleys, depth, period, ys, xs, high };
}

/** The plot's end on a cross street, if it has one: that street's role. */
function endRole(plot: Plot, block: Block): StreetRole | null {
  const lot = block.lot;
  if (!lot || !plot.front) return null;
  const n = lot.length;
  for (let i = 0; i < n; i++) {
    const v = lot[i]!;
    // The run starts at v: the edge before v is the cross street; it ends at v: the edge after.
    if (dist(plot.front[0]!, v) < 0.01) return block.edgeRoles[(i + n - 1) % n]!;
    if (dist(plot.front.at(-1)!, v) < 0.01) return block.edgeRoles[i]!;
  }
  return null;
}

/** The street the plot fronts: the lot-line edge under its front's middle. */
function frontStreet(plot: Plot, block: Block): number {
  const lot = block.lot!;
  const f = plot.front!;
  const mid = { x: (f[0]!.x + f.at(-1)!.x) / 2, y: (f[0]!.y + f.at(-1)!.y) / 2 };
  let best = 0,
    bestD = Infinity;
  for (let i = 0; i < lot.length; i++) {
    const a = lot[i]!,
      b = lot[(i + 1) % lot.length]!;
    const u = unit(sub(b, a));
    const t = Math.min(dist(a, b), Math.max(0, dot(sub(mid, a), u)));
    const d = dist(mid, { x: a.x + u.x * t, y: a.y + u.y * t });
    if (d < bestD) [best, bestD] = [i, d];
  }
  return block.edgeStreets[best]!;
}

/** A terraced house: the main body across the plot behind the garden, the outrigger behind it
 * along one party wall; a plain band where the outrigger does not fit. */
function house(
  plot: Plot,
  garden: number,
  p: Record<string, number>,
  role: 'townhouse' | 'shop',
): Draft | null {
  const frame = frameOf(plot);
  const main = p.houseDepth!;
  if (frame) {
    const t0 = behind(frame, garden),
      t1 = behind(frame, garden + main);
    const room = frame.depth - garden - main - YARD_MIN_M;
    const back = Math.min(p.outriggerDepth!, room);
    const wing = across(frame, p.outriggerWidth!);
    if (back >= 2 && wing <= 0.8) {
      const t2 = behind(frame, garden + main + back);
      // Paired: an even plot's outrigger on its far side, an odd plot's on its near side, so the
      // two meet at their party wall.
      const st: [number, number][] =
        plot.id % 2 === 0
          ? [
              [0, t0],
              [1, t0],
              [1, t2],
              [1 - wing, t2],
              [1 - wing, t1],
              [0, t1],
            ]
          : [
              [0, t0],
              [1, t0],
              [1, t1],
              [wing, t1],
              [wing, t2],
              [0, t2],
            ];
      const ring = outline(plot, frame, st);
      if (ring)
        return {
          plot: plot.id,
          ring,
          role,
          attached: true,
          rules: [
            garden > 0 ? `Front garden ${fmt(garden)}` : 'On the street line',
            `Main body ${fmt(main)} deep across the plot`,
            `Rear outrigger ${fmt(p.outriggerWidth!)} × ${fmt(back)} along the party wall, paired with the neighbour's`,
          ],
        };
    }
  }
  return attached(plot, garden, Math.min(main, plot.depth - garden - YARD_MIN_M), role);
}

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

export const ukTerrace: Morphology = {
  id: 'uk-terrace',
  name: 'UK row houses',
  country: 'gb',
  sizeM: 600,
  reference: {
    blockM: '100-150 long × 35-45 deep: two rows back to back with an alley between',
    streetsM: '36 ft (11 m) by-law streets; back alleys 3-4.5; ginnels every 4 houses',
    plotM: 'Frontage 4.5-5.5, depth 15-25',
    setbackM:
      '0 or a 1.8 m (6 ft) front garden; rear yard at least 150 sq ft and 10 ft deep (Manchester 1890)',
    coverage: '50-70 %; 40-60 homes a hectare',
    storeys: '2, with a rear outrigger',
    roofs: 'Dual pitch about 35° in grey Welsh slate; red or buff brick',
    parking: 'On-street only',
    greenery: 'No street trees; yards',
  },
  params: [
    { key: 'terraceLength', label: 'Terrace length', min: 50, max: 220, step: 1, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 14, max: 32, step: 0.5, unit: ' m' },
    { key: 'alleys', label: 'Back alleys', min: 0, max: 1, step: 1, toggle: true },
    { key: 'highRoad', label: 'High road', min: 0, max: 1, step: 1, toggle: true },
    { key: 'frontageMin', label: 'Plot frontage from', min: 4, max: 8, step: 0.1, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 4, max: 9, step: 0.1, unit: ' m' },
    { key: 'gardenShare', label: 'Streets with front gardens', min: 0, max: 1, step: 0.05 },
    { key: 'gardenDepth', label: 'Front garden depth', min: 0.5, max: 4, step: 0.1, unit: ' m' },
    { key: 'houseDepth', label: 'Main body depth', min: 6, max: 11, step: 0.1, unit: ' m' },
    { key: 'outriggerDepth', label: 'Outrigger depth', min: 0, max: 10, step: 0.5, unit: ' m' },
    { key: 'outriggerWidth', label: 'Outrigger width', min: 2.5, max: 4.5, step: 0.1, unit: ' m' },
    { key: 'cornerShops', label: 'Corner shops on side streets', min: 0, max: 1, step: 0.05 },
  ],
  defaults: {
    terraceLength: 120,
    plotDepth: 21,
    alleys: 1,
    highRoad: 1,
    frontageMin: 4.6,
    frontageMax: 5.4,
    gardenShare: 0.4,
    gardenDepth: 1.8,
    houseDepth: 8.5,
    outriggerDepth: 5.5,
    outriggerWidth: 2.9,
    cornerShops: 0.25,
  },
  styles: {
    townhouse: {
      tags: {
        building: { house: 4, terrace: 1 },
        'roof:shape': { gabled: 9, hipped: 1 },
        'roof:material': { slate: 9, roof_tiles: 1 },
        'roof:colour': { '#4e5257': 4, '#5a5f66': 3, '#3f4347': 2 },
        'building:material': { brick: 9, plaster: 1 },
        'building:colour': { '#8c4a3a': 3, '#a35d43': 2, '#b89a6a': 2, '#c9a878': 1, '#efe9dc': 1 },
      },
      levels: [2, 2],
      built: [1870, 1914],
    },
    shop: {
      tags: {
        building: { retail: 3, commercial: 1 },
        'roof:shape': { gabled: 6, hipped: 4 },
        'roof:material': { slate: 1 },
        'roof:colour': { '#4e5257': 3, '#5a5f66': 2 },
        'building:material': { brick: 4, plaster: 1 },
        'building:colour': { '#8c4a3a': 3, '#a35d43': 2, '#b89a6a': 2, '#e9e2d0': 1 },
      },
      levels: [2, 3],
      built: [1870, 1914],
    },
  },
  build: {
    streets(ctx) {
      const name = namer(ctx.random('names'));
      const { alleys, period, ys, xs, high } = layout(ctx);
      const points: Point[] = [];
      const index = new Map<string, number>();
      const at = (x: number, y: number) => {
        const key = `${x},${y}`;
        let i = index.get(key);
        if (i === undefined) {
          i = points.push({ x, y }) - 1;
          index.set(key, i);
        }
        return i;
      };
      const alleyYs = alleys ? ys.slice(1).map((y) => y - period / 2) : [];
      const streets: NetworkStreet[] = [];
      for (const [i, x] of xs.entries()) {
        const stops = [...ys, ...alleyYs].sort((a, b) => a - b);
        streets.push({
          role: i === high ? 'collector' : 'local',
          nodes: stops.map((y) => at(x, y)),
          name: name(i === high ? ' Road' : ' Street'),
        });
      }
      for (const y of ys)
        streets.push({
          role: 'street',
          nodes: xs.map((x) => at(x, y)),
          name: name(ctx.random(`suffix:${y}`).pick([' Street', ' Terrace', ' Grove', ' Road'])),
        });
      for (const y of alleyYs)
        streets.push({ role: 'alley', nodes: xs.map((x) => at(x, y)), name: '' });
      return { points, streets };
    },
    zone(ctx, blocks) {
      const p = ctx.params;
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            // The whole lot's depth to the alley, or half of it back to back.
            depth: p.plotDepth! - 0.01,
            frontage: [lo, hi],
            fronting: FRONTING,
          },
        };
      });
    },
    footprints(ctx, plot, block) {
      const p = ctx.params;
      if (!plot.front) return [];
      const end = endRole(plot, block);
      const shop =
        end === 'collector' ||
        (end === 'local' && ctx.random(`corner:${plot.id}`).next() < p.cornerShops!);
      const street = frontStreet(plot, block);
      const garden =
        !shop && ctx.random(`garden:${street}`).next() < p.gardenShare! ? p.gardenDepth! : 0;
      const b = house(plot, garden, p, shop ? 'shop' : 'townhouse');
      if (!b) return [];
      if (shop) b.rules.unshift('Corner shop or pub at the end of the terrace');
      else if (end) b.rules.unshift('End of terrace: its side wall on the cross street');
      return [b];
    },
    parking: ['on-street'],
    greenery: [],
  },
};
