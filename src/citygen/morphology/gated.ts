import type { Draft } from './footprints';
import { inside, type Point } from './geometry';
import {
  bandsAlong,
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
 * TASK-557: the Asian gated community (docs/tasks/TASK-557.md): the Chinese xiaoqu by default, a
 * Singapore condominium and an HDB-like estate as presets.
 *
 * Arterials 280 m apart; each square is one walled estate. Its private road, a living street,
 * loops round inside the wall and leaves by two gates, the main gate on the south arterial and a
 * service gate on the north one, each with a guard house. Between the loop and the arterials runs
 * a strip: street-front shops facing the arterial, the fence and a green buffer behind them.
 * Inside the loop the homes stand round a central garden (or, `enclosed` off, in rows across the
 * whole ground): slabs whose long sides face south, as far apart north to south as the sun asks
 * (`sunRatio` times the tallest building's height) and their ends the fire spacing apart. A
 * clubhouse stands by the main gate, and with `carPark` a multi-storey car park by the service
 * gate; otherwise the cars park under the ground.
 */

const ROAD: StreetRole = 'lane';
const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

const specOf = (ctx: Context): EstateSpec => ({
  pitch: ctx.params.pitch!,
  strip: ctx.params.strip!,
  road: ROAD,
});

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

/** The homes on one plot inside the loop, and the clubhouse and car park where they go. */
function innerFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  const random = ctx.random(`footprint:${plot.id}`);
  const { fire, sun, tallest } = spacing(ctx);
  const estate = estateOf(estates(ctx, specOf(ctx)), block, p.pitch!);
  const reach = ROLES[ROAD].clearance + 10;
  const club = estate ? { x: estate.southGate, y: estate.loop.y0 + reach } : null;
  const park = estate && p.carPark === 1 ? { x: estate.northGate, y: estate.loop.y1 - reach } : null;
  const setback = p.roadSetback!;
  // Low buildings keep the road setback and half the fire spacing.
  const lowGround = inset(
    plot.ring,
    marginsOf(plot, block, (role) => (role ? setback : fire / 2)),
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
    const ring = lowGround && placeNear(lowGround, plot, at, 48, 32);
    return ring
      ? {
          plot: plot.id,
          ring,
          role: 'garage',
          attached: false,
          rules: ['Multi-storey car park by the service gate', '48 m × 32 m'],
        }
      : null;
  };
  const rule = { length: lengthOf(ctx), depth: p.slabDepth!, rowGap: sun, endGap: fire };
  const tower = rule.length[1] <= rule.depth + 2;
  const homes = (ground: Point[] | null, keepOut: Point[][] = []): Draft[] =>
    (ground ? packRows(ground, rule, random, keepOut) : [])
      .filter((ring) => fits(ring, plot))
      .map((ring) => ({
        plot: plot.id,
        ring,
        role: 'apartments',
        attached: false,
        rules: [
          tower ? 'Point tower' : 'Slab, its long side facing south',
          `${fmt(sun)} from the next building north or south: ${p.sunRatio} × ${fmt(tallest)} (${p.maxLevels} storeys), at least the fire spacing`,
          `${fmt(fire)} from the next building east or west (fire spacing)`,
          `${fmt(setback)} from the estate road`,
        ],
      }));

  if (p.enclosed === 1) {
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
      marginsOf(plot, block, (role, eastWest) =>
        role ? setback : eastWest ? sun / 2 : fire / 2,
      ),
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
  const ground = inset(
    plot.ring,
    plot.ring.map(() => setback),
  );
  return [
    ...out,
    ...homes(
      ground,
      out.map((d) => d.ring),
    ),
  ];
}

/** The strip outside the loop: shops along the arterial, a guard house at each gate. */
function stripFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  const out: Draft[] = [];
  const shopDepth = 12,
    shopSetback = 3;
  if (p.shops === 1 && p.strip! >= shopSetback + shopDepth + 3)
    out.push(
      ...bandsAlong(
        plot,
        block,
        {
          roles: ['arterial'],
          setback: shopSetback,
          depth: shopDepth,
          length: [24, 48],
          gap: 6,
          endClear: 14,
          role: 'shop',
          rules: ['Street-front shops facing the arterial, the fence behind them'],
        },
        ctx.random(`footprint:${plot.id}`),
      ),
    );
  if (p.gates === 1) out.push(...gatehouse(plot, block, ROAD));
  return out;
}

export const gated: Morphology = {
  id: 'gated',
  name: 'Asian gated communities',
  country: 'de',
  sizeM: 600,
  reference: {
    blockM:
      'Chinese xiaoqu block 2-4 ha (GB 50180-2018), large estates 300-500 a side; HDB precinct 2.5-3.5 ha; Singapore condominium sites 1-3 ha',
    streetsM:
      'Arterials 40-60 red line round the estate; estate roads 4-7 inside the gate, a fire lane loop',
    plotM: 'One walled estate plot; shops along the arterial outside the fence',
    setbackM:
      'Chinese slabs 1.0-1.7 × height apart north to south (sunlight on the coldest day), 13 apart at the ends (fire); URA road buffer 7.5-30, boundary setback 3-15.5 by storeys',
    coverage: 'Plot ratio 2-3.5 (xiaoqu), 2.8 and above (HDB), 1.4-3 (condominium)',
    storeys: '11-18 or 26-33 (xiaoqu); 12-16 older HDB, 25-40 new; condominium towers 24-36',
    roofs: 'Flat with pitched or framed tops; painted concrete or tile, beige, white, pastel',
    parking:
      'Basement about one a home (xiaoqu, condominium); a multi-storey car park each precinct (HDB)',
    greenery:
      'Green ratio 30 % or more (China); a central garden; pool deck and clubhouse (condominium)',
  },
  params: [
    { key: 'pitch', label: 'Estate size (arterial spacing)', min: 200, max: 500, step: 10, unit: ' m' },
    { key: 'strip', label: 'Strip outside the estate road', min: 10, max: 60, step: 1, unit: ' m' },
    { key: 'shops', label: 'Street-front shops', min: 0, max: 1, step: 1, toggle: true },
    { key: 'gates', label: 'Gated: guard houses', min: 0, max: 1, step: 1, toggle: true },
    { key: 'enclosed', label: 'Round a central garden (else rows)', min: 0, max: 1, step: 1, toggle: true },
    { key: 'carPark', label: 'Multi-storey car park (else basement)', min: 0, max: 1, step: 1, toggle: true },
    { key: 'plotDepth', label: 'Ring of plots: depth', min: 30, max: 80, step: 1, unit: ' m' },
    { key: 'slabMin', label: 'Building length from', min: 16, max: 120, step: 1, unit: ' m' },
    { key: 'slabMax', label: 'Building length to', min: 16, max: 150, step: 1, unit: ' m' },
    { key: 'slabDepth', label: 'Building depth', min: 10, max: 30, step: 0.5, unit: ' m' },
    { key: 'blockGap', label: 'Fire spacing', min: 6, max: 40, step: 1, unit: ' m' },
    { key: 'sunRatio', label: 'Sun spacing (× height)', min: 0, max: 2, step: 0.05 },
    { key: 'roadSetback', label: 'Setback from the estate road', min: 3, max: 15, step: 0.5, unit: ' m' },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 50, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 50, step: 1 },
    { key: 'treeSpacing', label: 'Street trees every', min: 5, max: 30, step: 0.5, unit: ' m' },
  ],
  defaults: {
    pitch: 280,
    strip: 24,
    shops: 1,
    gates: 1,
    enclosed: 1,
    carPark: 0,
    plotDepth: 50,
    slabMin: 30,
    slabMax: 50,
    slabDepth: 14,
    blockGap: 13,
    sunRatio: 1,
    roadSetback: 5,
    minLevels: 11,
    maxLevels: 18,
    treeSpacing: 10,
  },
  presets: {
    'Chinese xiaoqu': {},
    'Xiaoqu in rows': { enclosed: 0 },
    'Singapore condominium': {
      pitch: 240,
      strip: 15,
      shops: 0,
      plotDepth: 45,
      slabMin: 24,
      slabMax: 26,
      slabDepth: 24,
      blockGap: 30,
      sunRatio: 0,
      minLevels: 24,
      maxLevels: 36,
    },
    'HDB-like estate': {
      pitch: 240,
      gates: 0,
      carPark: 1,
      enclosed: 0,
      slabMin: 40,
      slabMax: 70,
      slabDepth: 15,
      blockGap: 30,
      sunRatio: 0,
      minLevels: 12,
      maxLevels: 16,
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
    shop: {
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
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (isInner(b, ROAD) && p.enclosed === 1)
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
