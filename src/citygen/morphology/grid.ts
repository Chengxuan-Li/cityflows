import { GREEN_FORMS } from './greenery-species';
import { attached, attachedWing, detached } from './footprints';
import { namer } from './network';
import type { Point } from './geometry';
import type { Context, Morphology, Network, NetworkStreet, StreetRole, Zoning } from './types';
import { PARKING_PRESETS } from './parking-presets';
import { themed } from './style';
import { superblock } from './superblock';

/**
 * TASK-556: the orthogonal grid. Straight streets a block length apart one way and a block width
 * the other; every `avenueEvery`-th street across the long side is an avenue (an arterial); with
 * `alleys`, a service alley runs down the middle of each block along its long side, and the plots
 * back onto it. Plots are perimeter strips (`parcels.ts`) of the drawn frontage; a share of them
 * carries attached buildings on the build-to line (row houses, apartment blocks, shops on the
 * avenues), the rest detached houses behind a front yard. With `chamfer`, each block's corners are
 * cut. A share of the blocks are parks.
 *
 * TASK-567: the Eixample preset (`eixample` on) is the superilla's generator (`superblock.ts`)
 * with its streets left uncalmed: Cerdà's 133.3 m blocks, chamfers, passatges cutting a share of
 * the blocks (`EIXAMPLE_PASSATGES`), plots 8-19 m wide and 28 m deep, interiors built over in a
 * share of them. Those are the rules that bring Barcelona's plots, footprints, coverage and
 * junctions into range (Sant Antoni, Poblenou); the grid's own sliders that the superilla shares
 * (block length as the pitch, chamfer, frontage, plot and building depth, storeys, tree spacing)
 * steer it.
 */

const FRONTING: StreetRole[] = ['arterial', 'collector', 'local'];

/**
 * The Eixample's passatges, measured in its references (fixtures/reference): of the interior
 * blocks between named grid streets, those with an open-air internal street or a way named
 * Passatge (garden paths through building passages and garage ramps left out). Sant Antoni 2 of
 * 29, Poblenou 5 of 21: 7 of 50, 0.14; one of the seven ends inside its block (Pere Calders).
 * Since fingerprint v3 (TASK-569) counts the nodes of one crossing as one junction, Barcelona's
 * junction range is 76-154 a km² and 0.14 passes Barcelona's targets on seeds 1 and 2 (19/21;
 * 0.10 passes too, 0.05 does not); TASK-567 needed 0.45 against the inflated v2 count. Dead ends
 * stay at the measured share. The superilla keeps its own 0.6 and 0.35.
 */
const EIXAMPLE_PASSATGES = 0.14;
const EIXAMPLE_DEAD_ENDS = 0.15;

/** The superilla's context for the Eixample: its defaults, streets not calmed, the grid's shared
 * sliders mapped onto its own (within its ranges). */
function eixample(ctx: Context): Context {
  const p = ctx.params;
  const clamp = (key: string, v: number) => {
    const spec = superblock.params.find((x) => x.key === key)!;
    return Math.min(spec.max, Math.max(spec.min, v));
  };
  const shared = ['chamfer', 'frontageMin', 'frontageMax', 'plotDepth', 'buildingDepth'];
  return {
    ...ctx,
    params: {
      ...superblock.defaults,
      ...p,
      ...Object.fromEntries(shared.map((k) => [k, clamp(k, p[k]!)])),
      variant: 0,
      calmed: 0,
      passatgeShare: EIXAMPLE_PASSATGES,
      deadEndShare: EIXAMPLE_DEAD_ENDS,
      blockPitch: clamp('blockPitch', p.blockLength!),
    },
  };
}

export const grid: Morphology = {
  id: 'grid',
  name: 'Grid',
  country: 'us',
  sizeM: 600,
  reference: {
    blockM:
      'Manhattan 80 × 274; Chicago 100 × 200, alleys; Portland 61 × 61; Eixample 113 × 113 with 45° chamfers',
    streetsM: 'Streets 18-20, avenues 30 (Manhattan) or 30-50 (Barcelona); alleys about 5',
    plotM:
      'US 7.6 × 30.5 (25 × 100 ft) or 7.6 × 38; Eixample about 15-20 frontage, 25-28 built depth',
    setbackM: '0 (build-to) for rows and shops; 3-6 for houses',
    coverage: '60-100 %; FAR 2-6 (US), 4-5 (Eixample)',
    storeys: '2-6 (US rows and walk-ups), 6-8 (Eixample)',
    roofs: 'Flat; brick, brownstone; Eixample stone and render',
    parking: 'On-street; rear garages on alleys (Chicago); underground (Eixample)',
    greenery: 'Street trees 8-10 apart; rear yards; inner courtyards (Eixample)',
  },
  params: [
    { key: 'blockLength', label: 'Block length', min: 60, max: 280, step: 1, unit: ' m' },
    { key: 'blockWidth', label: 'Block width', min: 50, max: 200, step: 1, unit: ' m' },
    { key: 'avenueEvery', label: 'Avenue every n streets (0 none)', min: 0, max: 6, step: 1 },
    { key: 'alleys', label: 'Alleys', min: 0, max: 1, step: 1, toggle: true },
    { key: 'chamfer', label: 'Corner chamfer', min: 0, max: 20, step: 0.5, unit: ' m' },
    { key: 'frontageMin', label: 'Plot frontage from', min: 4, max: 40, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 4, max: 60, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 10, max: 70, step: 1, unit: ' m' },
    { key: 'attachedShare', label: 'Blocks of rows', min: 0, max: 1, step: 0.05 },
    { key: 'setback', label: 'Front setback', min: 0, max: 10, step: 0.5, unit: ' m' },
    { key: 'buildingDepth', label: 'Building depth', min: 6, max: 40, step: 0.5, unit: ' m' },
    { key: 'wingShare', label: 'Rear wings', min: 0, max: 1, step: 0.05 },
    { key: 'coverage', label: 'Coverage (detached)', min: 0.1, max: 0.9, step: 0.05 },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 20, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 30, step: 1 },
    { key: 'parkShare', label: 'Park share', min: 0, max: 0.4, step: 0.01 },
    { key: 'treeSpacing', label: 'Street tree spacing', min: 6, max: 60, step: 1, unit: ' m' },
    {
      key: 'eixample',
      label: "Eixample (the superilla's blocks and passatges)",
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
  ],
  // TASK-564: calibrated on Portland's Pearl District, Manhattan's Upper West Side and
  // Philadelphia's Point Breeze (fixtures/reference): faces of 6,100-11,600 m² (here 140 by 70),
  // plots 20-38 m deep, attached rows on four blocks in five with a rear wing on most, ground
  // coverage 0.38-0.45, street trees where mapped 47-740 a km². No alleys by default: none of the
  // three maps one, and a block without one is built round its ends too (the judge, TASK-563,
  // saw the alleys and the open block ends in 13 and 8 of 18 runs); the Alleys switch adds them back (Chicago's).
  defaults: {
    blockLength: 140,
    blockWidth: 70,
    avenueEvery: 3,
    alleys: 0,
    chamfer: 0,
    frontageMin: 6,
    frontageMax: 12,
    plotDepth: 24,
    attachedShare: 0.8,
    setback: 0,
    buildingDepth: 18,
    wingShare: 0.6,
    coverage: 0.45,
    minLevels: 2,
    maxLevels: 5,
    parkShare: 0.05,
    // TASK-561's street spacing (8-12 m where the references map street trees).
    treeSpacing: 10,
    eixample: 0,
  },
  presets: {
    'US grid': {},
    // TASK-567: the superilla's rules, streets not calmed (Sant Antoni, Poblenou).
    Eixample: {
      eixample: 1,
      blockLength: 133,
      chamfer: 15,
      frontageMin: 8,
      frontageMax: 19,
      plotDepth: 28,
      buildingDepth: 24,
      minLevels: 3,
      maxLevels: 9,
      treeSpacing: 9,
    },
  },
  styles: {
    apartments: {
      tags: {
        building: { apartments: 6, residential: 2, terrace: 2 },
        'roof:shape': { flat: 9, '-': 1 },
        'roof:material': { '-': 5, asphalt: 2, gravel: 2 },
        'roof:colour': { '-': 6, '#5b5b5b': 2, '#7a6a5a': 1 },
        'building:material': { brick: 6, plaster: 2, stone: 2 },
        'building:colour': { '-': 4, '#8c4a3a': 2, '#a35d43': 2, '#6e5244': 1, '#d8c7a8': 1 },
      },
      levels: [3, 6],
      built: [1885, 1935],
    },
    shop: {
      tags: {
        building: { yes: 4, retail: 3, commercial: 2 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 3, asphalt: 1 },
        'roof:colour': { '-': 1 },
        'building:material': { brick: 5, concrete: 2, stone: 2 },
        'building:colour': { '-': 4, '#b0a089': 2, '#8c4a3a': 2 },
      },
      levels: [2, 5],
      built: [1895, 1960],
    },
    house: {
      tags: {
        building: { house: 8, detached: 2 },
        'roof:shape': { gabled: 6, hipped: 3, flat: 1 },
        'roof:material': { '-': 4, roof_tiles: 1, asphalt: 4 },
        'roof:colour': { '-': 4, '#4a4a4a': 3, '#6b4f3a': 2 },
        'building:material': { wood: 5, brick: 4, plaster: 1 },
        'building:colour': { '-': 3, '#e8e2d0': 3, '#9bb0c4': 2, '#c9b38f': 2 },
      },
      levels: [1, 2],
      built: [1900, 1950],
    },
    // The Eixample's built-over block interiors (TASK-567).
    workshop: superblock.styles.workshop!,
  },
  build: {
    streets(ctx) {
      if (ctx.params.eixample === 1) return superblock.build!.streets(eixample(ctx));
      const p = ctx.params;
      const name = namer(ctx.random('names'));
      // Whole blocks only, centred: at least two each way.
      const nx = Math.max(2, Math.floor(ctx.sizeM / p.blockLength!));
      const ny = Math.max(2, Math.floor(ctx.sizeM / p.blockWidth!));
      const xs = Array.from({ length: nx + 1 }, (_, i) => (i - nx / 2) * p.blockLength!);
      const ys = Array.from({ length: ny + 1 }, (_, j) => (j - ny / 2) * p.blockWidth!);
      const alleys = p.alleys === 1 && p.blockWidth! >= 50;
      const alleyY = alleys ? ys.slice(1).map((y, j) => (y + ys[j]!) / 2) : [];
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
      const every = p.avenueEvery!;
      const mid = Math.round(nx / 2);
      for (const [i, x] of xs.entries()) {
        const avenue = every > 0 && i > 0 && i < nx && (i - mid) % every === 0;
        const stops = [...ys, ...alleyY].sort((a, b) => a - b);
        streets.push({
          role: avenue ? 'arterial' : 'local',
          nodes: stops.map((y) => at(x, y)),
          name: name(avenue ? ' Avenue' : ' Street'),
        });
      }
      for (const y of ys)
        streets.push({ role: 'local', nodes: xs.map((x) => at(x, y)), name: name(' Street') });
      for (const y of alleyY)
        streets.push({ role: 'alley', nodes: xs.map((x) => at(x, y)), name: '' });
      return { points, streets } satisfies Network;
    },
    zone(ctx, blocks, network) {
      if (ctx.params.eixample === 1) return superblock.build!.zone(eixample(ctx), blocks, network);
      const p = ctx.params;
      const random = ctx.random('zone');
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      const usable = blocks.filter((b) => b.lot).map((b) => b.id);
      const parks = new Set<number>();
      for (let k = Math.round(p.parkShare! * usable.length); k > 0 && usable.length > 1; k--)
        parks.add(usable.splice(Math.floor(random.next() * usable.length), 1)[0]!);
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (parks.has(b.id)) return { use: 'park', subdivision: { kind: 'none' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth: p.plotDepth!,
            frontage: [lo, hi],
            fronting: FRONTING,
          },
        };
      });
    },
    footprints(ctx, plot, block) {
      if (ctx.params.eixample === 1)
        return superblock.build!.footprints(eixample(ctx), plot, block);
      const p = ctx.params;
      const random = ctx.random(`footprint:${plot.id}`);
      const shop = plot.frontRole === 'arterial';
      // A block is all rows or all houses, as a subdivision was built.
      const rows = ctx.random(`block:${plot.block}`).next() < p.attachedShare!;
      if (shop || rows) {
        const depth = Math.min(p.buildingDepth!, plot.depth - p.setback! - (shop ? 2 : 4));
        const role = shop ? 'shop' : 'apartments';
        // A rear wing (a row house's back building) over part of the width, into the yard.
        const behind = plot.depth - p.setback! - depth;
        const b =
          !shop && behind > 5 && random.next() < p.wingShare!
            ? attachedWing(
                plot,
                p.setback!,
                depth,
                {
                  depth: Math.min(random.uniform(4, 9), behind - 1.5),
                  share: random.uniform(0.4, 0.6),
                  side: random.next() < 0.5 ? 0 : 1,
                },
                role,
              )
            : attached(plot, shop ? 0 : p.setback!, depth, role);
        return b ? [b] : [];
      }
      return detached(
        plot,
        {
          front: Math.max(3, p.setback!),
          side: 1.2,
          rear: 6,
          width: [6, 12],
          depth: [9, Math.max(10, p.buildingDepth!)],
          coverage: p.coverage!,
          garage: 0,
        },
        random,
      );
    },
    ...PARKING_PRESETS.grid,
    greenery: GREEN_FORMS.grid,
  },
};

// TASK-571/572: the Eixample preset (chamfered corners) draws Barcelona's theme, the US grid its own.
themed(
  grid.styles,
  (role, p) =>
    p.chamfer
      ? ['apartments', 'shop', 'townhouse'].includes(role)
        ? 'eixample'
        : undefined
      : 'us-grid',
  // TASK-572: the Eixample's walls and roofs are the theme's. TASK-574: so are the US grid's
  // apartments and shops (brick, flat roofs); its houses keep their clapboard and brick mix.
  (role, p) =>
    p.chamfer
      ? ['apartments', 'shop', 'townhouse'].includes(role)
      : ['apartments', 'shop'].includes(role),
);
