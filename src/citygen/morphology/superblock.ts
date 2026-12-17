import { attached, type Draft } from './footprints';
import {
  add,
  boxOf,
  cleanRing,
  left,
  meet,
  sub,
  unit,
  type Point,
} from './geometry';
import {
  bandsAlong,
  box,
  estateNetwork,
  fits,
  inset,
  isInner,
  packRows,
  sideRole,
  STOREY_M,
  type EstateSpec,
} from './estate';
import { namer, ROLES } from './network';
import type {
  Block,
  Context,
  Morphology,
  Network,
  NetworkStreet,
  Plot,
  StreetRole,
  Zoning,
} from './types';

/**
 * TASK-557: superblocks, in two forms (docs/tasks/TASK-557.md).
 *
 * The superilla (the default): Cerdà's Eixample grid, blocks 113 m between building lines on 20 m
 * streets, every corner cut by a 15 m chamfer, grouped three by three. The streets round each group
 * keep their through traffic (collectors); the two streets crossing it each way are calmed to
 * living streets, one lane at 10 km/h. Plots are perimeter strips; the apartment houses stand on
 * the building line the 20 m street gave them, so on a calmed street they stand 6.5 m behind its
 * lot line, and that strip is the plaza the superilla gave to people on foot. Each block's middle
 * is a courtyard.
 *
 * The microdistrict (`variant` 1): the Soviet mikrorayon or the Chinese work-unit superblock.
 * Arterials 400 m apart; inside each square a service road loops round, reached from the south
 * and north arterials. Between the loop and the arterials, slab blocks line the arterials; inside
 * the loop they stand in rows facing south, as far apart as the sun asks (the slab's height times
 * a ratio), with a school in the middle.
 */

const CALMED: StreetRole = 'lane';
const THROUGH: StreetRole = 'collector';
/** On a calmed street the building line stays where the 20 m street had it. */
const CALMED_SETBACK_M = ROLES[THROUGH].clearance - ROLES[CALMED].clearance;
const MICRO_ROAD: StreetRole = 'alley';

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

const microSpec = (ctx: Context): EstateSpec => ({
  pitch: ctx.params.superblockSize!,
  strip: ctx.params.strip!,
  road: MICRO_ROAD,
});

/** The Cerdà grid, its superillas' inner streets calmed. */
function superillaStreets(ctx: Context): Network {
  const p = ctx.params;
  const pitch = p.blockPitch!;
  const per = Math.round(p.blocksPerSuperilla!);
  const n = Math.max(per, Math.floor(ctx.sizeM / pitch + 1e-6));
  const groups = Math.floor(n / per);
  const offset = Math.floor((n - per * groups) / 2);
  const end = offset + per * groups;
  const coords = Array.from({ length: n + 1 }, (_, i) => (i - n / 2) * pitch);
  /** A line inside a superilla that is not its ring. */
  const interior = (i: number) => i > offset && i < end && (i - offset) % per !== 0;
  const name = namer(ctx.random('names'));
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
  const streets: NetworkStreet[] = [];
  for (const vertical of [true, false])
    for (const [i, c] of coords.entries()) {
      const title = name(' Carrer');
      // Pieces of the line between crossings, calmed inside a superilla.
      const roleOf = (j: number): StreetRole =>
        p.calmed === 1 && interior(i) && j >= offset && j < end ? CALMED : THROUGH;
      let run: number[] = [];
      let role = roleOf(0);
      const flush = () => {
        if (run.length > 1) streets.push({ role, nodes: run, name: title });
      };
      for (const [j, d] of coords.entries()) {
        const node = vertical ? at(c, d) : at(d, c);
        if (j > 0 && j < n && roleOf(j) !== role) {
          run.push(node);
          flush();
          run = [node];
          role = roleOf(j);
          continue;
        }
        run.push(node);
      }
      flush();
    }
  return { points, streets };
}

/**
 * A corner plot's building: a band turning the corner, each arm behind its own street's setback,
 * its corner cut by `chamfer` along both building lines where the lot is chamfered.
 */
function cornerBand(
  plot: Plot,
  block: Block,
  setbackOf: (role: StreetRole) => number,
  depth: number,
  chamfer: number,
): Draft | null {
  const f = plot.front;
  if (!f || f.length < 3) return null;
  const a = f[0]!,
    c = f.at(-1)!;
  const u0 = unit(sub(f[1]!, a)),
    u1 = unit(sub(c, f.at(-2)!));
  const n0 = left(u0),
    n1 = left(u1);
  const r0 = sideRole(block, a, f[1]!) ?? THROUGH,
    r1 = sideRole(block, f.at(-2)!, c) ?? THROUGH;
  const s0 = setbackOf(r0),
    s1 = setbackOf(r1);
  const cut = f.length >= 4 ? chamfer : 0;
  for (const d of [depth, depth * 0.85, depth * 0.7]) {
    const near = meet(add(a, n0, s0), u0, add(c, n1, s1), u1);
    const far = meet(add(a, n0, s0 + d), u0, add(c, n1, s1 + d), u1);
    if (!near || !far) return null;
    const corner = cut > 0 ? [add(near, u0, -cut), add(near, u1, cut)] : [near];
    const ring = cleanRing([
      add(a, n0, s0),
      ...corner,
      add(c, n1, s1),
      add(c, n1, s1 + d),
      far,
      add(a, n0, s0 + d),
    ]);
    if (!fits(ring, plot)) continue;
    return {
      plot: plot.id,
      ring,
      role: 'apartments',
      attached: true,
      rules: [
        s0 > 0 || s1 > 0
          ? `On the old building line: ${fmt(Math.max(s0, s1))} behind a calmed street's lot line`
          : 'On the build-to line',
        cut > 0 ? `Corner cut by the ${fmt(cut)} chamfer (xamfrà)` : 'Square corner',
        `Attached, turning the corner, ${fmt(d)} deep`,
      ],
    };
  }
  return null;
}

function superillaFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  const setbackOf = (role: StreetRole) => (role === CALMED ? CALMED_SETBACK_M : 0);
  if (plot.kind === 'corner') {
    const depth = Math.min(p.buildingDepth!, plot.depth - CALMED_SETBACK_M - 2);
    const b = cornerBand(plot, block, setbackOf, depth, p.chamfer!);
    return b ? [b] : [];
  }
  const s = setbackOf(plot.frontRole ?? THROUGH);
  const depth = Math.min(p.buildingDepth!, plot.depth - s - 2);
  const b = attached(plot, s, depth, 'apartments');
  if (!b) return [];
  if (s > 0) b.rules[0] = `On the old building line: ${fmt(s)} behind the calmed street's lot line`;
  return [b];
}

/** The tallest slab, metres: the height the rows' sun spacing is measured from. */
const slabHeight = () => superblock.styles.slab!.levels[1] * STOREY_M;

function microFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  const random = ctx.random(`footprint:${plot.id}`);
  const fire = p.blockGap!;
  const sun = Math.max(fire, p.sunRatio! * slabHeight());
  const length = [Math.min(p.slabMin!, p.slabMax!), Math.max(p.slabMin!, p.slabMax!)] as const;
  if (!isInner(block, MICRO_ROAD))
    return bandsAlong(
      plot,
      block,
      {
        roles: ['arterial'],
        setback: 8,
        depth: p.slabDepth!,
        length,
        gap: fire,
        endClear: 12,
        role: 'slab',
        rules: ['Slab lining the arterial, 8 m behind its lot line', `Ends ${fmt(fire)} apart`],
      },
      random,
    );
  const ground = inset(
    plot.ring,
    plot.ring.map(() => 6),
  );
  if (!ground) return [];
  // The school in the middle of the ground, its yard round it kept free of slabs.
  const b = boxOf(ground);
  const mid = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  const out: Draft[] = [];
  const keepOut: Point[][] = [];
  const school = box(mid.x - 30, mid.y - 8, mid.x + 30, mid.y + 8);
  if (fits(school, plot) && b.maxX - b.minX > 140 && b.maxY - b.minY > 120) {
    keepOut.push(box(mid.x - 50, mid.y - 30, mid.x + 50, mid.y + 30));
    out.push({
      plot: plot.id,
      ring: school,
      role: 'school',
      attached: false,
      rules: ['The school in the middle of the microdistrict, its yard round it', '60 m × 16 m'],
    });
  }
  for (const ring of packRows(ground, { length, depth: p.slabDepth!, rowGap: sun, endGap: fire }, random, keepOut))
    if (fits(ring, plot))
      out.push({
        plot: plot.id,
        ring,
        role: 'slab',
        attached: false,
        rules: [
          'Long side facing south',
          `Rows ${fmt(sun)} apart: ${p.sunRatio} × the tallest slab's ${fmt(slabHeight())}`,
          `Ends ${fmt(fire)} apart; 6 m from the service road`,
        ],
      });
  return out;
}

export const superblock: Morphology = {
  id: 'superblock',
  name: 'Superblocks',
  country: 'de',
  sizeM: 800,
  reference: {
    blockM:
      'Barcelona superilla about 400 × 400 (3 × 3 Eixample blocks of 113 × 113, 133.3 street to street); Soviet mikrorayon 10-60 ha; Chinese superblock 300-500 a side',
    streetsM:
      'Eixample streets 20 between building lines; superilla inner streets one lane, 10-20 km/h, the rest plaza; microdistrict arterials 30-50, service roads 3.5-6',
    plotM: 'Eixample plots 14-22 frontage; a microdistrict is one plot a group of slabs',
    setbackM: 'Eixample 0 (build-to), corners chamfered 15 along each side; slabs free-standing',
    coverage: 'Eixample 60-70 %, FAR 4-5; microdistrict 15-30 %, FAR 1-2',
    storeys: '5-8 (Eixample); 5, 9, 12-16 (microdistrict); 5-6 (Chinese work-unit)',
    roofs: 'Flat (Eixample terraces); flat concrete panels, grey or white',
    parking:
      'Underground under the Eixample blocks; on the superilla ring only; surface lots in the microdistrict yards',
    greenery:
      'Eixample courtyards; superilla plazas with planters; microdistrict lawns, a school in the middle',
  },
  params: [
    { key: 'variant', label: 'Microdistrict (not the superilla)', min: 0, max: 1, step: 1, toggle: true },
    { key: 'blockPitch', label: 'Block pitch', min: 90, max: 200, step: 0.1, unit: ' m' },
    { key: 'blocksPerSuperilla', label: 'Blocks a superilla side', min: 2, max: 4, step: 1 },
    { key: 'calmed', label: 'Inner streets calmed', min: 0, max: 1, step: 1, toggle: true },
    { key: 'chamfer', label: 'Corner chamfer', min: 0, max: 20, step: 0.5, unit: ' m' },
    { key: 'frontageMin', label: 'Plot frontage from', min: 6, max: 40, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 6, max: 60, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 20, max: 60, step: 1, unit: ' m' },
    { key: 'buildingDepth', label: 'Building depth', min: 10, max: 30, step: 0.5, unit: ' m' },
    { key: 'minLevels', label: 'Storeys from (superilla)', min: 1, max: 20, step: 1 },
    { key: 'maxLevels', label: 'Storeys to (superilla)', min: 1, max: 20, step: 1 },
    { key: 'treeSpacing', label: 'Street trees every', min: 5, max: 30, step: 0.5, unit: ' m' },
    { key: 'superblockSize', label: 'Microdistrict: arterial spacing', min: 250, max: 600, step: 10, unit: ' m' },
    { key: 'strip', label: 'Microdistrict: strip along the arterials', min: 15, max: 80, step: 1, unit: ' m' },
    { key: 'slabDepth', label: 'Microdistrict: slab depth', min: 10, max: 16, step: 0.5, unit: ' m' },
    { key: 'slabMin', label: 'Microdistrict: slab length from', min: 24, max: 150, step: 1, unit: ' m' },
    { key: 'slabMax', label: 'Microdistrict: slab length to', min: 24, max: 200, step: 1, unit: ' m' },
    { key: 'blockGap', label: 'Microdistrict: gap between slab ends', min: 6, max: 40, step: 1, unit: ' m' },
    { key: 'sunRatio', label: 'Microdistrict: row spacing (× height)', min: 0, max: 3, step: 0.05 },
  ],
  defaults: {
    variant: 0,
    blockPitch: 133.3,
    blocksPerSuperilla: 3,
    calmed: 1,
    chamfer: 15,
    frontageMin: 14,
    frontageMax: 22,
    plotDepth: 36,
    buildingDepth: 24,
    minLevels: 5,
    maxLevels: 8,
    treeSpacing: 9,
    superblockSize: 400,
    strip: 40,
    slabDepth: 12,
    slabMin: 60,
    slabMax: 110,
    blockGap: 15,
    sunRatio: 1.5,
  },
  presets: {
    'Superilla (Barcelona)': {},
    'Eixample, not calmed': { calmed: 0 },
    'Microdistrict (Soviet)': { variant: 1 },
    'Work-unit superblock (China)': {
      variant: 1,
      superblockSize: 300,
      strip: 25,
      chamfer: 0,
      slabMin: 40,
      slabMax: 60,
      blockGap: 10,
      sunRatio: 1.7,
    },
  },
  styles: {
    apartments: {
      tags: {
        building: { apartments: 7, residential: 3 },
        'roof:shape': { flat: 9, '-': 1 },
        'roof:material': { '-': 6, roof_tiles: 2, gravel: 1 },
        'roof:colour': { '-': 6, '#b46a4c': 2, '#8f8a82': 1 },
        'building:material': { plaster: 5, stone: 3, brick: 1 },
        'building:colour': {
          '-': 2,
          '#d9c3a0': 3,
          '#e6d8bf': 3,
          '#c9a27e': 2,
          '#b98a6a': 1,
          '#efe4d0': 2,
        },
      },
      levels: [5, 8],
      built: [1870, 1935],
    },
    slab: {
      tags: {
        building: { apartments: 9, residential: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 6, concrete: 2, asphalt: 2 },
        'roof:colour': { '-': 6, '#6f6f6f': 2 },
        'building:material': { concrete: 6, brick: 3, plaster: 1 },
        'building:colour': { '-': 2, '#c9c5bd': 3, '#d8d2c4': 3, '#b9b2a6': 2, '#e2dccd': 2 },
      },
      levels: [5, 9],
      built: [1960, 1990],
    },
    school: {
      tags: {
        building: { school: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { brick: 4, plaster: 4, concrete: 2 },
        'building:colour': { '-': 2, '#d7b98e': 2, '#e4ddd0': 2 },
      },
      levels: [2, 4],
      built: [1960, 1990],
    },
  },
  build: {
    streets(ctx) {
      return ctx.params.variant === 1
        ? estateNetwork(ctx, microSpec(ctx), ' Prospekt')
        : superillaStreets(ctx);
    },
    zone(ctx, blocks) {
      const p = ctx.params;
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (p.variant === 1) return { use: 'perimeter', subdivision: { kind: 'whole' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth: p.plotDepth!,
            frontage: [lo, hi],
            fronting: [THROUGH, CALMED],
          },
        };
      });
    },
    footprints(ctx, plot, block) {
      return ctx.params.variant === 1
        ? microFootprints(ctx, plot, block)
        : superillaFootprints(ctx, plot, block);
    },
    parking: ['underground'],
    greenery: ['courtyard', 'street-trees', 'yard-trees'],
  },
};
