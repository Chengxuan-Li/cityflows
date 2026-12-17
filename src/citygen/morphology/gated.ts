import type { Draft } from './footprints';
import { dist, inside, orientedBox, type Point } from './geometry';
import {
  articulated,
  bandsAlong,
  cross4,
  estateNetwork,
  estateOf,
  estates,
  fits,
  gatehouse,
  inset,
  isInner,
  marginsOf,
  packRows,
  placeNear,
  STOREY_M,
  type EstateSpec,
} from './estate';
import { ROLES } from './network';
import type { Block, Context, Morphology, Plot, StreetRole, Zoning } from './types';

/**
 * TASK-557: the Asian estate (docs/tasks/TASK-557.md): a Singapore HDB precinct by default, read
 * from Punggol and Sengkang; a Singapore condominium and the Chinese xiaoqu (walled, gated) as
 * presets.
 *
 * Precincts on a grid `pitch` apart. Every `every`-th line is a corridor: two carriageways
 * `median` apart, slip roads cutting the corners where corridors cross, the median open where
 * two precincts' entrances face each other; the lines between are single local streets. Each
 * precinct's service road loops inside it and leaves by two entrances, south and north.
 *
 * In the HDB precinct (`ring` on) the blocks stand in a ring in the strip between the streets and
 * the loop, `roadSetback` behind the street's lot line, some linked end to end (`linked`); point
 * blocks stand inside the loop with the multi-storey car park by the north entrance. In the
 * condominium and the xiaoqu (`ring` off) the strip holds street-front shops (`shops`) and the
 * guard houses (`gates`); inside the loop the homes stand round a central garden (`enclosed`) or
 * in rows across the ground: slabs whose long sides face south, as far apart north to south as
 * the sun asks (`sunRatio` times the tallest building's height), their ends the fire spacing
 * apart, a clubhouse by the main gate.
 */

const ROAD: StreetRole = 'alley';
const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

const specOf = (ctx: Context): EstateSpec => {
  const p = ctx.params;
  return {
    pitch: p.pitch!,
    strip: p.strip!,
    road: ROAD,
    every: p.every!,
    median: p.median!,
    // Two carriageways of two lanes each, or one road of four.
    carriageway: p.median! > 0 ? 'collector' : 'arterial',
    minor: 'local',
    slip: p.slip!,
    openings: p.openings!,
  };
};

/** The spacings: the fire spacing between any two buildings, the sun spacing between rows. */
function spacing(ctx: Context) {
  const p = ctx.params;
  const fire = p.blockGap!;
  const tallest = Math.max(p.minLevels!, p.maxLevels!) * STOREY_M;
  return { fire, sun: Math.max(fire, p.sunRatio! * tallest), tallest };
}

const lengthOf = (ctx: Context) =>
  [
    Math.min(ctx.params.slabMin!, ctx.params.slabMax!),
    Math.max(ctx.params.slabMin!, ctx.params.slabMax!),
  ] as const;

/** The least frontage of a plot in the ring round the garden: one slab between half-gaps along
 * the sides, or one slab's depth between half sun spacings across them. */
function ringFrontage(ctx: Context): [number, number] {
  const { fire, sun } = spacing(ctx);
  const least = Math.max(ctx.params.slabDepth! + sun, lengthOf(ctx)[0] + fire);
  return [least, 2 * least];
}

/** The ground inside the loop: the HDB precinct's point blocks and car park, or the estate's
 * homes, clubhouse and car park. */
function innerFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  const random = ctx.random(`footprint:${plot.id}`);
  const { fire, sun, tallest } = spacing(ctx);
  const estate = estateOf(estates(ctx, specOf(ctx)), block, p.pitch!);
  const reach = ROLES[ROAD].clearance + 10;
  const club = estate && p.ring !== 1 ? { x: estate.southGate, y: estate.loop.y0 + reach } : null;
  // Each precinct draws its own: the car park by the north or the south entrance, the point
  // blocks' size.
  const own = ctx.random(`precinct:${estate ? `${estate.centre.x},${estate.centre.y}` : plot.id}`);
  const parkSouth = p.ring === 1 && own.next() < 0.5;
  const towerSize = Math.round(p.tower! * own.uniform(0.85, 1.15));
  const park =
    estate && p.carPark === 1
      ? parkSouth
        ? { x: estate.southGate, y: estate.loop.y0 + reach }
        : { x: estate.northGate, y: estate.loop.y1 - reach }
      : null;
  estate && p.carPark === 1 ? { x: estate.northGate, y: estate.loop.y1 - reach } : null;
  const setback = p.roadSetback!;
  // Low buildings keep 5 m from the estate road and half the fire spacing.
  const lowGround = inset(
    plot.ring,
    marginsOf(plot, block, (role) => (role ? 5 : fire / 2)),
  );
  const clubhouse = (at: Point): Draft | null => {
    const ring = lowGround && placeNear(lowGround, plot, at, 36, 20);
    return ring
      ? {
          plot: plot.id,
          ring,
          role: 'clubhouse',
          attached: false,
          rules: ['Clubhouse by the main gate, the pool deck beside it', '36 m × 20 m'],
        }
      : null;
  };
  const carPark = (at: Point): Draft | null => {
    const ring = lowGround && placeNear(lowGround, plot, at, 60, 32);
    return ring
      ? {
          plot: plot.id,
          ring,
          role: 'garage',
          attached: false,
          rules: ['Multi-storey car park by the north entrance', '60 m × 32 m'],
        }
      : null;
  };
  const point = p.ring === 1;
  const rule = point
    ? {
        length: [towerSize, towerSize] as const,
        depth: towerSize,
        rowGap: p.towerGap!,
        endGap: p.towerGap!,
      }
    : { length: lengthOf(ctx), depth: p.slabDepth!, rowGap: sun, endGap: fire };
  const tower = rule.length[1] <= rule.depth + 2;
  const homes = (ground: Point[] | null, keepOut: Point[][] = []): Draft[] =>
    (ground ? packRows(ground, rule, random, keepOut) : [])
      .filter((ring) => fits(ring, plot))
      .map((ring) => ({
        plot: plot.id,
        // A point block is a cross of four wings round its core.
        ring: point ? cross4(ring, 0.6 * towerSize) : ring,
        role: 'apartments',
        attached: false,
        rules: point
          ? [
              'Point block inside the ring, a cross of four wings',
              `${fmt(p.towerGap!)} from the next point block`,
              `${fmt(setback)} from the service road`,
            ]
          : [
              tower ? 'Point tower' : 'Slab, its long side facing south',
              `${fmt(sun)} from the next building north or south: ${p.sunRatio} × ${fmt(tallest)} (${p.maxLevels} storeys), at least the fire spacing`,
              `${fmt(fire)} from the next building east or west (fire spacing)`,
              `${fmt(setback)} from the estate road`,
            ],
      }));

  if (p.enclosed === 1 && !point) {
    // One building or a row per plot of the ring; plots apart by half the spacings each side.
    if (club && inside(club, plot.ring)) {
      const c = clubhouse(club);
      return c ? [c] : [];
    }
    if (park && inside(park, plot.ring)) {
      const c = carPark(park);
      return c ? [c] : [];
    }
    const ground = inset(
      plot.ring,
      marginsOf(plot, block, (role, eastWest) => (role ? setback : eastWest ? sun / 2 : fire / 2)),
    );
    return homes(ground);
  }
  // Rows across the whole ground, the clubhouse and car park kept free.
  const out: Draft[] = [];
  for (const [at, make] of [
    [club, clubhouse],
    [park, carPark],
  ] as const)
    if (at) {
      const d = make(at);
      if (d) out.push(d);
    }
  let ground = inset(
    plot.ring,
    plot.ring.map(() => (point ? 5 : setback)),
  );
  // Point blocks fill the ground beyond the car park, their spacing clear of it.
  if (point && ground)
    for (const d of out) {
      const ys = d.ring.map((q) => q.y);
      ground =
        ground &&
        (parkSouth
          ? clipSide(ground, Math.max(...ys) + p.towerGap!, false)
          : clipSide(ground, Math.min(...ys) - p.towerGap!, true));
    }
  // The rows keep their own spacing from the clubhouse and car park.
  return [...out, ...homes(ground, point ? [] : out.map((d) => d.ring))];
}

/** The part of a ground south of `y` (`south`), or north of it. */
function clipSide(ground: Point[], y: number, south: boolean): Point[] | null {
  const out: Point[] = [];
  for (let k = 0; k < ground.length; k++) {
    const a = ground[k]!,
      b = ground[(k + 1) % ground.length]!;
    if (south ? a.y <= y : a.y >= y) out.push(a);
    if (a.y < y !== b.y < y) {
      const t = (y - a.y) / (b.y - a.y);
      out.push({ x: a.x + t * (b.x - a.x), y });
    }
  }
  return out.length >= 3 ? out : null;
}

/** Blocks linked end to end: each pair along one side `gap` apart joins, with chance `share`,
 * the first stretched to meet the second (a shared lift core). */
function link(drafts: Draft[], gap: number, share: number, random: () => number): Draft[] {
  for (let k = 0; k + 1 < drafts.length; k++) {
    const a = drafts[k]!.ring,
      b = drafts[k + 1]!.ring;
    if (a.length !== 4 || b.length !== 4) continue;
    // `rect` corners: a's far end (1, 2) faces b's near end (0, 3) along the same band.
    const d1 = dist(a[1]!, b[0]!),
      d2 = dist(a[2]!, b[3]!);
    if (Math.abs(d1 - gap) > 1e-3 || Math.abs(d2 - gap) > 1e-3) continue;
    if (random() >= share) continue;
    drafts[k] = {
      ...drafts[k]!,
      ring: [a[0]!, { ...b[0]! }, { ...b[3]! }, a[3]!],
      attached: true,
      rules: [...drafts[k]!.rules, 'Linked to the next block (a shared lift core)'],
    };
    drafts[k + 1] = { ...drafts[k + 1]!, attached: true };
  }
  return drafts;
}

/** The strip outside the loop: the HDB precinct's ring of blocks, or shops along the street, and
 * a guard house at each gate. */
function stripFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  const out: Draft[] = [];
  const random = ctx.random(`footprint:${plot.id}`);
  const streets: StreetRole[] = ['arterial', 'collector', 'local'];
  if (p.ring === 1) {
    const blocks = bandsAlong(
      plot,
      block,
      {
        roles: streets,
        setback: p.roadSetback!,
        depth: p.slabDepth!,
        length: lengthOf(ctx),
        gap: p.blockGap!,
        endClear: 8,
        role: 'apartments',
        turnCorners: true,
        rules: [
          `Block in the precinct's ring, ${fmt(p.roadSetback!)} behind the street's lot line (URA road buffer)`,
          `${fmt(p.blockGap!)} from the next block`,
        ],
      },
      random,
    );
    // Articulated as the blocks are: bays 6 m wide and 2.5 m deep about every 12 m.
    out.push(
      ...link(blocks, p.blockGap!, p.linked!, () => random.next()).map((d) => ({
        ...d,
        ring: articulated(d.ring, 6, 2.5, 12),
      })),
    );
  }
  const shopDepth = 12,
    shopSetback = 3;
  if (p.ring !== 1 && p.shops === 1 && p.strip! >= shopSetback + shopDepth + 3)
    out.push(
      ...bandsAlong(
        plot,
        block,
        {
          roles: streets,
          setback: shopSetback,
          depth: shopDepth,
          length: [24, 48],
          gap: 6,
          endClear: 14,
          // A low row of shops: the `mall` role keeps its own one or two storeys.
          role: 'mall',
          rules: ['Street-front shops facing the street, the fence behind them'],
        },
        random,
      ),
    );
  if (p.gates === 1) out.push(...gatehouse(plot, block, ROAD));
  return out;
}

export const gated: Morphology = {
  id: 'gated',
  name: 'Asian estates',
  country: 'de',
  sizeM: 600,
  reference: {
    blockM:
      'HDB precinct 2.5-3.5 ha, about 200 m a side (Punggol, Sengkang); Singapore condominium sites 1-3 ha; Chinese xiaoqu 2-4 ha (GB 50180-2018), large estates 300-500 a side',
    streetsM:
      'Singapore: dual carriageways (two carriageways, a planted median) about 400 m apart, slip roads at the corners, local streets between the precincts; service roads loop inside; xiaoqu arterials 40-60 red line, estate roads 4-7 inside the gate',
    plotM:
      'One precinct or walled estate a square; shops along the street outside the fence (xiaoqu)',
    setbackM:
      'URA road buffer 7.5-30, boundary setback 3-15.5 by storeys; Chinese slabs 1.0-1.7 × height apart north to south (sunlight on the coldest day), 13 apart at the ends (fire)',
    coverage: 'HDB plot ratio 2.8 and above, coverage about 20 %; condominium 1.4-3; xiaoqu 2-3.5',
    storeys:
      '12-16 older HDB (Punggol, Sengkang median 15-16), 25-40 new; condominium towers 24-36; xiaoqu 11-18 or 26-33',
    roofs: 'Flat with framed tops; painted concrete, white, beige, pastel',
    parking:
      'A multi-storey car park each HDB precinct (4-5 % of the ground); basement about one a home (xiaoqu, condominium)',
    greenery:
      'Precinct gardens and playgrounds; green ratio 30 % or more (China); a pool deck and clubhouse (condominium)',
  },
  params: [
    {
      key: 'pitch',
      label: 'Precinct size (street spacing)',
      min: 150,
      max: 500,
      step: 10,
      unit: ' m',
    },
    { key: 'every', label: 'A corridor every … lines', min: 1, max: 3, step: 1 },
    {
      key: 'median',
      label: 'Corridor: carriageways apart (0: one road)',
      min: 0,
      max: 40,
      step: 1,
      unit: ' m',
    },
    {
      key: 'slip',
      label: 'Slip roads at crossings (0: none)',
      min: 0,
      max: 60,
      step: 1,
      unit: ' m',
    },
    {
      key: 'openings',
      label: 'Median opens every (0: at entrances)',
      min: 0,
      max: 300,
      step: 10,
      unit: ' m',
    },
    {
      key: 'strip',
      label: 'Strip outside the service road',
      min: 10,
      max: 60,
      step: 1,
      unit: ' m',
    },
    {
      key: 'ring',
      label: 'HDB ring of blocks (else shops and an estate)',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
    { key: 'linked', label: 'Ring blocks linked end to end', min: 0, max: 1, step: 0.05 },
    { key: 'tower', label: 'Point block size', min: 16, max: 40, step: 1, unit: ' m' },
    { key: 'towerGap', label: 'Point blocks apart', min: 10, max: 60, step: 1, unit: ' m' },
    { key: 'shops', label: 'Street-front shops', min: 0, max: 1, step: 1, toggle: true },
    { key: 'gates', label: 'Gated: guard houses', min: 0, max: 1, step: 1, toggle: true },
    {
      key: 'enclosed',
      label: 'Round a central garden (else rows)',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
    {
      key: 'carPark',
      label: 'Multi-storey car park (else basement)',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
    { key: 'plotDepth', label: 'Ring of plots: depth', min: 30, max: 80, step: 1, unit: ' m' },
    { key: 'slabMin', label: 'Building length from', min: 16, max: 120, step: 1, unit: ' m' },
    { key: 'slabMax', label: 'Building length to', min: 16, max: 150, step: 1, unit: ' m' },
    { key: 'slabDepth', label: 'Building depth', min: 10, max: 30, step: 0.5, unit: ' m' },
    { key: 'blockGap', label: 'Fire spacing', min: 6, max: 40, step: 1, unit: ' m' },
    { key: 'sunRatio', label: 'Sun spacing (× height)', min: 0, max: 2, step: 0.05 },
    {
      key: 'roadSetback',
      label: 'Setback from the street (estate road)',
      min: 3,
      max: 15,
      step: 0.5,
      unit: ' m',
    },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 50, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 50, step: 1 },
    { key: 'treeSpacing', label: 'Street trees every', min: 5, max: 30, step: 0.5, unit: ' m' },
  ],
  defaults: {
    pitch: 200,
    every: 2,
    median: 16,
    slip: 40,
    openings: 80,
    strip: 32,
    ring: 1,
    linked: 0.5,
    tower: 26,
    towerGap: 20,
    shops: 0,
    gates: 0,
    enclosed: 0,
    carPark: 1,
    plotDepth: 50,
    slabMin: 28,
    slabMax: 46,
    slabDepth: 22,
    blockGap: 14,
    sunRatio: 0,
    roadSetback: 9,
    minLevels: 12,
    maxLevels: 18,
    treeSpacing: 10,
  },
  presets: {
    'HDB precinct (Singapore)': {},
    'Singapore condominium': {
      pitch: 240,
      strip: 15,
      ring: 0,
      gates: 1,
      carPark: 0,
      plotDepth: 45,
      slabMin: 24,
      slabMax: 26,
      slabDepth: 24,
      blockGap: 30,
      roadSetback: 5,
      minLevels: 24,
      maxLevels: 36,
    },
    'Chinese xiaoqu': {
      pitch: 280,
      every: 1,
      median: 0,
      slip: 0,
      strip: 24,
      ring: 0,
      shops: 1,
      gates: 1,
      enclosed: 1,
      carPark: 0,
      slabMin: 30,
      slabMax: 50,
      slabDepth: 14,
      blockGap: 13,
      sunRatio: 1,
      roadSetback: 5,
      minLevels: 11,
      maxLevels: 18,
    },
    'Xiaoqu in rows': {
      pitch: 280,
      every: 1,
      median: 0,
      slip: 0,
      strip: 24,
      ring: 0,
      shops: 1,
      gates: 1,
      enclosed: 0,
      carPark: 0,
      slabMin: 30,
      slabMax: 50,
      slabDepth: 14,
      blockGap: 13,
      sunRatio: 1,
      roadSetback: 5,
      minLevels: 11,
      maxLevels: 18,
    },
  },
  styles: {
    apartments: {
      tags: {
        building: { apartments: 8, residential: 2 },
        'roof:shape': { flat: 9, '-': 1 },
        'roof:material': { '-': 6, concrete: 2, roof_tiles: 1 },
        'roof:colour': { '-': 6, '#8a8a8a': 2, '#9c5a43': 1 },
        'building:material': { plaster: 5, concrete: 3, tiles: 2, glass: 1 },
        'building:colour': {
          '-': 2,
          '#efe9dc': 3,
          '#e3d3b8': 3,
          '#d9c9b0': 2,
          '#c7cdd3': 1,
          '#e8c9a8': 1,
        },
      },
      levels: [11, 18],
      built: [1998, 2022],
    },
    mall: {
      tags: {
        building: { retail: 4, commercial: 4, yes: 2 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { plaster: 4, concrete: 3, glass: 2 },
        'building:colour': { '-': 3, '#e6dccb': 2, '#cfc6b6': 2 },
      },
      levels: [1, 2],
      built: [1998, 2022],
    },
    clubhouse: {
      tags: {
        building: { commercial: 3, yes: 2, civic: 1 },
        'roof:shape': { flat: 3, hipped: 1 },
        'roof:material': { '-': 2, roof_tiles: 1 },
        'roof:colour': { '-': 2, '#7a5a48': 1 },
        'building:material': { glass: 3, plaster: 3, stone: 1 },
        'building:colour': { '-': 2, '#f0ece2': 2 },
      },
      levels: [1, 2],
      built: [1998, 2022],
    },
    gatehouse: {
      tags: {
        building: { yes: 1 },
        'roof:shape': { flat: 3, hipped: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 2, '#7a5a48': 1 },
        'building:material': { plaster: 2, stone: 1 },
        'building:colour': { '-': 2, '#e9e3d6': 1 },
      },
      levels: [1, 1],
      built: [1998, 2022],
    },
    garage: {
      tags: {
        building: { parking: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { concrete: 1 },
        'building:colour': { '-': 2, '#d6d2c8': 1 },
      },
      levels: [5, 8],
      built: [1985, 2020],
    },
  },
  build: {
    streets(ctx) {
      return estateNetwork(ctx, specOf(ctx), ' Road');
    },
    zone(ctx, blocks) {
      const p = ctx.params;
      return blocks.map((b): Zoning => {
        // A corridor's median and a slip road's island are planted, not built.
        if (!b.lot || orientedBox(b.lot).width < 20)
          return { use: 'none', subdivision: { kind: 'none' } };
        if (isInner(b, ROAD) && p.enclosed === 1 && p.ring !== 1)
          return {
            use: 'perimeter',
            subdivision: {
              kind: 'perimeter',
              depth: p.plotDepth!,
              frontage: ringFrontage(ctx),
              fronting: [ROAD],
            },
          };
        return { use: 'perimeter', subdivision: { kind: 'whole' } };
      });
    },
    footprints(ctx, plot, block) {
      return isInner(block, ROAD)
        ? innerFootprints(ctx, plot, block)
        : stripFootprints(ctx, plot, block);
    },
    parking: ['underground'],
    greenery: ['garden', 'street-trees', 'yard-trees'],
  },
};
