import type { Random } from '../../geo/random';
import type { Tags } from '../streets';
import {
  add,
  contains,
  dist,
  dot,
  left,
  scale,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { kerbBands } from './parking-kerb';
import { BAY_L, BAY_W, bayEstimate, lotDepth, planLot, type LotPlan } from './parking-lot';
import {
  boxRing,
  clearOf,
  driveFrom,
  freeBoxes,
  junctionPoints,
  local,
  openMouth,
  plotFrame,
  quiet,
  type Box,
  type Drive,
  type Frame,
} from './parking-site';
import { morphologies } from './registry';
import type {
  Context,
  Layout,
  ParkingArea,
  ParkingForm,
  ParkingRules,
  Plot,
  SiteForm,
} from './types';

/**
 * TASK-556/560: parking, one generator per form (`ParkingForm`); a morphology lists the forms it
 * uses (`MorphologyBuild.parking`, in the order they run) and tunes them (`parkingRules`). Each
 * places what fits and adds it to `Layout.parking`, so that a later form keeps clear of it; drives
 * open a mouth in their street (`parking-site.ts`). The OSM each writes is `parking-osm.ts`'s.
 *
 *  - `surface-lot`: a shop's lot on its plot, clear of the building (the strip mall's in front of
 *    it), and lots on sites; aisles and bays by `parking-lot.ts`.
 *  - `on-street`: kerb bands by street role (`parking-kerb.ts`); list it last, so that its bands
 *    leave the drives' mouths open.
 *  - `driveway`: a house's pad between its garage and the street; a one-car pad beside a house
 *    without one (a share of them).
 *  - `garage`: a garage court on a site: a forecourt drive from the street between two rows of
 *    lock-ups facing it, or one row where only one fits.
 *  - `multistorey`: a car park building on a site, entered from its street side.
 *  - `underground`: a basement car park under a block of flats, its ramp in the street facade.
 *  - `coin`: a small pay lot on a site, its bays straight off the street.
 *
 * Sites: the plots of blocks zoned `parking`, and a share (`vacant`) of the plots a morphology
 * left without a building. Each takes the first site form that fits, drawn by `sites` weights.
 */
export const PARKING: Record<ParkingForm, (ctx: Context, layout: Layout) => ParkingArea[]> = {
  'surface-lot': (ctx, layout) => [...shopLots(ctx, layout), ...sites(ctx, layout)],
  'on-street': (ctx, layout) => record(layout, kerbBands(layout, rulesOf(ctx), bounds(ctx))),
  driveway: driveways,
  garage: sites,
  multistorey: sites,
  underground: basements,
  coin: sites,
};

/** The rules every morphology starts from. */
export const PARKING_DEFAULTS: Required<
  Pick<ParkingRules, 'vacant' | 'driveways' | 'underground' | 'treeEvery' | 'storeys'>
> = {
  vacant: 0,
  driveways: 0.5,
  underground: 0.6,
  treeEvery: 0,
  storeys: [3, 5],
};

const SITE_FORMS: SiteForm[] = ['surface-lot', 'garage', 'multistorey', 'coin'];

function rulesOf(ctx: Context): ParkingRules & typeof PARKING_DEFAULTS {
  const m = morphologies.find((x) => x.id === ctx.options.morphology);
  return { ...PARKING_DEFAULTS, ...m?.build?.parkingRules };
}
const formsOf = (ctx: Context) =>
  morphologies.find((x) => x.id === ctx.options.morphology)?.build?.parking ?? [];
const bounds = (ctx: Context) => ctx.sizeM / 2;

function record(layout: Layout, areas: ParkingArea[]): ParkingArea[] {
  (layout.parking ??= []).push(...areas);
  return areas;
}

const fmt = (v: number) => (Math.round(v * 10) / 10).toString();
const buildingsOn = (layout: Layout, plot: number) =>
  layout.buildings.filter((b) => b.plot === plot);
/** Everything a new car park keeps clear of: buildings, car parks, their buildings. */
const obstacles = (layout: Layout) => [
  ...layout.buildings.map((b) => b.ring),
  ...(layout.parking ?? []).filter((p) => p.form !== 'on-street').map((p) => p.ring),
  ...(layout.parking ?? []).flatMap((p) => (p.structures ?? []).map((s) => s.ring)),
];

/** The best lot in the plot's free boxes, rows either way; the drive's mouth opened. */
function bestLot(
  layout: Layout,
  plot: Plot,
  boxes: Box[],
  f: Frame,
  junctions: Map<number, Point[]>,
  half: number,
  treeEvery: number,
): LotPlan | null {
  let best: LotPlan | null = null;
  for (const box of boxes)
    for (const alongU of [true, false]) {
      const plan = planLot(layout, plot, f, box, alongU, junctions, half, treeEvery);
      if (
        plan &&
        (!best ||
          plan.bays.length > best.bays.length ||
          (plan.bays.length === best.bays.length &&
            quiet(plan.drive.role) < quiet(best.drive.role)))
      )
        best = plan;
    }
  return best;
}

function lotArea(
  layout: Layout,
  plot: Plot,
  plan: LotPlan,
  form: ParkingForm,
  extra: Tags,
  rules: string[],
): ParkingArea {
  const mouth = openMouth(layout, plan.drive);
  return {
    form,
    ring: plan.ring,
    plot: plot.id,
    rules: [...rules, ...plan.rules],
    tags: [
      ['amenity', 'parking'],
      ['parking', 'surface'],
      ...extra,
      ['capacity', String(plan.bays.length)],
    ],
    bays: plan.bays,
    spaces: plan.bays.length,
    drive: { street: plan.drive.street, mouth, line: plan.line },
    aisles: plan.aisles,
    trees: plan.trees,
  };
}

/** A shop's lot: the largest free box on its plot, 3 m clear of the building. */
function shopLots(ctx: Context, layout: Layout): ParkingArea[] {
  const rules = rulesOf(ctx);
  const junctions = junctionPoints(layout);
  const out: ParkingArea[] = [];
  for (const plot of layout.plots) {
    if (layout.blocks[plot.block]!.use !== 'commercial') continue;
    if (!buildingsOn(layout, plot.id).length) continue;
    const f = plotFrame(plot);
    const boxes = freeBoxes(plot.ring, obstacles(layout), f, 0.5, 3, bayEstimate);
    const plan = bestLot(layout, plot, boxes, f, junctions, bounds(ctx), rules.treeEvery);
    if (!plan) continue;
    out.push(
      record(layout, [
        lotArea(
          layout,
          plot,
          plan,
          'surface-lot',
          [['access', 'customers']],
          ["Customers' surface lot on the shop's plot, 3 m clear of the building"],
        ),
      ])[0]!,
    );
  }
  return out;
}

const siteDone = new WeakSet<Layout>();

/** The sites, once per layout: each takes the first listed site form that fits, by weight. */
function sites(ctx: Context, layout: Layout): ParkingArea[] {
  if (siteDone.has(layout)) return [];
  siteDone.add(layout);
  const rules = rulesOf(ctx);
  const listed = SITE_FORMS.filter((form) => formsOf(ctx).includes(form));
  if (!listed.length) return [];
  const random = ctx.random('parking:sites');
  const weights = listed.map((form) => Math.max(0, rules.sites?.[form] ?? 1));
  const built = new Set(layout.buildings.map((b) => b.plot));
  const candidates = layout.plots.filter((plot) => {
    if (built.has(plot.id)) return false;
    const use = layout.blocks[plot.block]!.use;
    if (use === 'parking') return true;
    // Vacant plots of built-up blocks, a share of them (one draw each, so the share is stable).
    const draw = random.next();
    return ['perimeter', 'commercial', 'open'].includes(use) && draw < rules.vacant;
  });
  const junctions = junctionPoints(layout);
  const out: ParkingArea[] = [];
  for (const plot of candidates) {
    for (const form of drawOrder(listed, weights, random)) {
      const area =
        form === 'surface-lot'
          ? siteLot(ctx, layout, plot, junctions)
          : form === 'garage'
            ? garageCourt(ctx, layout, plot, junctions)
            : form === 'multistorey'
              ? carPark(ctx, layout, plot, junctions, random)
              : coinLot(ctx, layout, plot, junctions);
      if (!area) continue;
      out.push(...record(layout, [area]));
      break;
    }
  }
  return out;
}

/** The forms in a random order weighted by `weights` (each drawn without replacement). */
function drawOrder<T>(items: T[], weights: number[], random: Random): T[] {
  const left = items.map((item, i) => ({ item, w: weights[i]! })).filter((x) => x.w > 0);
  const out: T[] = [];
  while (left.length) {
    const total = left.reduce((s, x) => s + x.w, 0);
    let r = random.next() * total;
    let k = 0;
    while (k < left.length - 1 && r >= left[k]!.w) r -= left[k++]!.w;
    out.push(left.splice(k, 1)[0]!.item);
  }
  return out;
}

function siteLot(ctx: Context, layout: Layout, plot: Plot, junctions: Map<number, Point[]>) {
  const f = plotFrame(plot);
  const boxes = freeBoxes(plot.ring, obstacles(layout), f, 1, 2, bayEstimate);
  const plan = bestLot(layout, plot, boxes, f, junctions, bounds(ctx), rulesOf(ctx).treeEvery);
  return plan
    ? lotArea(
        layout,
        plot,
        plan,
        'surface-lot',
        [['access', 'yes']],
        ['Public surface lot on its own site, a metre in from the plot line'],
      )
    : null;
}

/** Lock-ups: 3 m wide, 6 m deep; forecourt 7 m; the first 6 m of the site left open. */
const UNIT_W = 3,
  UNIT_D = 6,
  FORECOURT = 7,
  COURT_SETBACK = 6;

function garageCourt(
  ctx: Context,
  layout: Layout,
  plot: Plot,
  junctions: Map<number, Point[]>,
): ParkingArea | null {
  const f = plotFrame(plot);
  const units = (lu: number, ln: number) =>
    (lu >= 2 * UNIT_D + FORECOURT ? 2 : lu >= UNIT_D + FORECOURT ? 1 : 0) *
    Math.floor((ln - COURT_SETBACK) / UNIT_W);
  const boxes = freeBoxes(plot.ring, obstacles(layout), f, 1, 2, (lu, ln) =>
    units(lu, ln) >= 3 ? units(lu, ln) : 0,
  );
  for (const box of boxes) {
    const rows = box.a1 - box.a0 >= 2 * UNIT_D + FORECOURT ? 2 : 1;
    const width = rows * UNIT_D + FORECOURT;
    const n = Math.floor((box.b1 - box.b0 - COURT_SETBACK) / UNIT_W);
    const b1 = box.b1,
      b0 = b1 - n * UNIT_W;
    // Centred across the box, then the drive tried there and a step either way.
    const mid = (box.a0 + box.a1) / 2;
    for (const shift of [0, 2, -2, 4, -4]) {
      const a0 = mid - width / 2 + shift;
      if (a0 < box.a0 - 1e-9 || a0 + width > box.a1 + 1e-9) continue;
      const road = rows === 2 ? a0 + UNIT_D + FORECOURT / 2 : a0 + FORECOURT / 2;
      const gate = add(scale(f.u, road), f.n, box.b0);
      const drive = driveFrom(layout, plot, gate, scale(f.n, -1), junctions, bounds(ctx));
      if (!drive) continue;
      const rowBoxes: Box[] =
        rows === 2
          ? [
              { a0, a1: a0 + UNIT_D, b0, b1 },
              { a0: a0 + UNIT_D + FORECOURT, a1: a0 + width, b0, b1 },
            ]
          : [{ a0: a0 + FORECOURT, a1: a0 + width, b0, b1 }];
      const end = add(scale(f.u, road), f.n, b1 - 1.5);
      const mouth = openMouth(layout, drive);
      const bays = rowBoxes.flatMap((r) =>
        Array.from({ length: n }, (_, i) =>
          boxRing(f, { a0: r.a0, a1: r.a1, b0: r.b0 + i * UNIT_W, b1: r.b0 + (i + 1) * UNIT_W }),
        ),
      );
      return {
        form: 'garage',
        ring: boxRing(f, { a0, a1: a0 + width, b0: box.b0, b1 }),
        plot: plot.id,
        rules: [
          `Garage court: ${rows === 2 ? 'two rows' : 'a row'} of ${n} lock-ups (3 × 6 m) facing a 7 m forecourt`,
          `The first ${fmt(b0 - box.b0)} m of the site left open; the forecourt drive from the ${drive.role}`,
        ],
        tags: [['landuse', 'garages']],
        bays,
        spaces: rows * n,
        drive: { street: drive.street, mouth, line: [drive.mouth, end] },
        structures: rowBoxes.map((r) => ({
          ring: boxRing(f, r),
          tags: [
            ['building', 'garages'],
            ['building:levels', '1'],
            ['roof:shape', 'flat'],
            ['capacity', String(n)],
          ],
        })),
      };
    }
  }
  return null;
}

/** A multistorey car park: one or two modules deep, up to 80 m long, against the site's front. */
function carPark(
  ctx: Context,
  layout: Layout,
  plot: Plot,
  junctions: Map<number, Point[]>,
  random: Random,
): ParkingArea | null {
  const f = plotFrame(plot);
  const boxes = freeBoxes(plot.ring, obstacles(layout), f, 2, 3, (lu, ln) =>
    Math.max(lu, ln) >= 30 && Math.min(lu, ln) >= lotDepth(1)
      ? Math.min(lu, 80) * Math.min(ln, 80)
      : 0,
  );
  const [lo, hi] = rulesOf(ctx).storeys;
  const levels = Math.round(lo + random.next() * (hi - lo));
  for (const box of boxes) {
    const lu = box.a1 - box.a0,
      ln = box.b1 - box.b0;
    // The modules run along the longer side; the depth is whole modules.
    const alongU = lu >= ln;
    const across = alongU ? ln : lu;
    const depth = across >= lotDepth(2) ? lotDepth(2) : lotDepth(1);
    const length = Math.min(80, alongU ? lu : ln);
    const a = alongU ? length : depth,
      b = alongU ? depth : length;
    const fit: Box = {
      a0: (box.a0 + box.a1) / 2 - a / 2,
      a1: (box.a0 + box.a1) / 2 + a / 2,
      b0: box.b0,
      b1: box.b0 + b,
    };
    const ring = boxRing(f, fit);
    // The entrance on the front, then the sides: a gate every 2 m, at least 6 m from a corner.
    const faces: { from: Point; to: Point; out: Point }[] = [
      { from: ring[0]!, to: ring[1]!, out: scale(f.n, -1) },
      { from: ring[3]!, to: ring[0]!, out: scale(f.u, -1) },
      { from: ring[1]!, to: ring[2]!, out: f.u },
    ];
    for (const face of faces) {
      const gate = gateOn(face, (g) =>
        driveFrom(layout, plot, g, face.out, junctions, bounds(ctx)),
      );
      if (!gate) continue;
      const mouth = openMouth(layout, gate.drive);
      const spaces = Math.floor(bayEstimate(Math.max(a, b), Math.min(a, b)) * 0.85) * levels;
      return {
        form: 'multistorey',
        ring,
        plot: plot.id,
        rules: [
          `Multistorey car park, ${levels} levels, ${fmt(a)} × ${fmt(b)} m (${depth > lotDepth(1) ? 'two modules' : 'one module'} of 90-degree bays)`,
          `About ${spaces} spaces; its entrance from the ${gate.drive.role}`,
        ],
        spaces,
        drive: { street: gate.drive.street, mouth, line: [gate.drive.mouth, gate.at] },
        entrance: gate.at,
        structures: [
          {
            ring,
            tags: [
              ['building', 'parking'],
              ['amenity', 'parking'],
              ['parking', 'multi-storey'],
              ['building:levels', String(levels)],
              ['roof:shape', 'flat'],
              ['building:material', 'concrete'],
              ['access', 'yes'],
              ['fee', 'yes'],
              ['capacity', String(spaces)],
            ],
          },
        ],
      };
    }
  }
  return null;
}

/** A gate on a face, from its middle outwards every 2 m, 6 m from its corners, with its drive. */
function gateOn(
  face: { from: Point; to: Point },
  drive: (g: Point) => Drive | null,
  corner = 6,
): { at: Point; drive: Drive } | null {
  const l = dist(face.from, face.to);
  const u = unit(sub(face.to, face.from));
  for (let d = 0; l / 2 + d <= l - corner || l / 2 - d >= corner; d += 2)
    for (const s of d ? [l / 2 + d, l / 2 - d] : [l / 2]) {
      if (s < corner || s > l - corner) continue;
      const at = add(face.from, u, s);
      const found = drive(at);
      if (found) return { at, drive: found };
    }
  return null;
}

/** A coin lot: bays straight off the street along the site's front (a lot with aisles where the
 * site is deep enough for one). */
function coinLot(ctx: Context, layout: Layout, plot: Plot, junctions: Map<number, Point[]>) {
  const f = plotFrame(plot);
  const deep = freeBoxes(plot.ring, obstacles(layout), f, 0.5, 1, bayEstimate);
  const plan = bestLot(layout, plot, deep, f, junctions, bounds(ctx), 0);
  if (plan)
    return lotArea(
      layout,
      plot,
      plan,
      'coin',
      [
        ['access', 'yes'],
        ['fee', 'yes'],
      ],
      ['Coin lot on a vacant plot, with an aisle'],
    );
  // A row along the front: the box must start at the plot's front line.
  const front = Math.min(...plot.ring.map((p) => dot(p, f.n)));
  const boxes = freeBoxes(plot.ring, obstacles(layout), f, 0.3, 1, (lu, ln) =>
    ln >= BAY_L + 0.4 && lu >= 2 * BAY_W ? Math.floor(lu / BAY_W) : 0,
  );
  for (const box of boxes) {
    if (box.b0 - front > 1.5 + 1e-9) continue;
    const n = Math.floor((box.a1 - box.a0) / BAY_W);
    const a0 = (box.a0 + box.a1) / 2 - (n * BAY_W) / 2;
    const ring = boxRing(f, { a0, a1: a0 + n * BAY_W, b0: box.b0, b1: box.b0 + BAY_L + 0.4 });
    if (!nearStreet(layout, ring)) continue;
    const bays = Array.from({ length: n }, (_, i) =>
      boxRing(f, {
        a0: a0 + i * BAY_W,
        a1: a0 + (i + 1) * BAY_W,
        b0: box.b0 + 0.2,
        b1: box.b0 + 0.2 + BAY_L,
      }),
    );
    return {
      form: 'coin',
      ring,
      plot: plot.id,
      rules: [`Coin lot on a vacant plot: ${n} bays straight off the street`],
      tags: [
        ['amenity', 'parking'],
        ['parking', 'surface'],
        ['access', 'yes'],
        ['fee', 'yes'],
        ['capacity', String(n)],
      ],
      bays,
      spaces: n,
    } satisfies ParkingArea;
  }
  return null;
}

/** Whether a ring lies within 20 m of a street's centreline (the importer's lots reach a lane
 * within 30 m). */
function nearStreet(layout: Layout, ring: Point[]): boolean {
  const { points, streets } = layout.network;
  for (const s of streets)
    for (let i = 1; i < s.nodes.length; i++) {
      const a = points[s.nodes[i - 1]!]!,
        b = points[s.nodes[i]!]!;
      for (const p of ring) {
        const d = sub(b, a);
        const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d)));
        if (dist(p, add(a, d, t)) <= 20) return true;
      }
    }
  return false;
}

/** Pads: in front of every house's garage; a one-car pad beside a share of the houses without. */
function driveways(ctx: Context, layout: Layout): ParkingArea[] {
  const rules = rulesOf(ctx);
  const random = ctx.random('parking:driveways');
  const out: ParkingArea[] = [];
  for (const plot of layout.plots) {
    const own = buildingsOn(layout, plot.id);
    const house = own.find((b) => b.role === 'house' || b.role === 'townhouse');
    if (!house) continue;
    const garage = own.find((b) => b.role === 'garage');
    const draw = random.next();
    if (!garage && draw >= rules.driveways) continue;
    const f = plotFrame(plot);
    const others = obstacles(layout).filter((r) => r !== garage?.ring);
    const pad = garage
      ? padBefore(plot, f, garage.ring, others)
      : padBeside(plot, f, house.ring, others);
    if (!pad) continue;
    const n = Math.max(1, Math.floor((pad.a1 - pad.a0 + 0.3) / BAY_W));
    const ring = boxRing(f, pad);
    const w = (pad.a1 - pad.a0) / n;
    const bays = Array.from({ length: n }, (_, i) =>
      boxRing(f, { a0: pad.a0 + i * w, a1: pad.a0 + (i + 1) * w, b0: pad.b1 - BAY_L, b1: pad.b1 }),
    );
    out.push({
      form: 'driveway',
      ring,
      plot: plot.id,
      rules: [
        garage
          ? `Driveway ${fmt(pad.a1 - pad.a0)} × ${fmt(pad.b1 - pad.b0)} m from the garage to the street`
          : `One-car pad ${fmt(pad.a1 - pad.a0)} × ${fmt(pad.b1 - pad.b0)} m beside the house`,
      ],
      tags: [
        ['amenity', 'parking'],
        ['parking', 'surface'],
        ['access', 'private'],
        ['capacity', String(n)],
      ],
      bays,
      spaces: n,
    });
  }
  return record(layout, out);
}

/** The deepest point of the plot's front under the a-range: the pad starts there. */
function padFrom(
  plot: Plot,
  f: Frame,
  a0: number,
  a1: number,
  b1: number,
  others: Point[][],
  maxLen: number,
): Box | null {
  for (let b0 = b1 - maxLen; b0 <= b1 - BAY_L + 1e-9; b0 += 0.25) {
    const box = { a0, a1, b0, b1 };
    const ring = boxRing(f, box);
    if (contains(plot.ring, ring) && clearOf(ring, others, 0.3)) return box;
  }
  return null;
}

function padBefore(plot: Plot, f: Frame, garage: Point[], others: Point[][]): Box | null {
  const g = garage.map((p) => local(f, p));
  const a0 = Math.min(...g.map((p) => p.a)) + 0.25,
    a1 = Math.max(...g.map((p) => p.a)) - 0.25;
  return padFrom(plot, f, a0, a1, Math.min(...g.map((p) => p.b)), others, 12);
}

/** A 3 m pad, 5.5 m or more deep, from the front: the place along it nearest the house. */
function padBeside(plot: Plot, f: Frame, house: Point[], others: Point[][]): Box | null {
  const as = plot.ring.map((p) => dot(p, f.u));
  const front = Math.min(...plot.ring.map((p) => dot(p, f.n)));
  const centre = house.reduce((s, p) => add(s, p, 1 / house.length), { x: 0, y: 0 });
  let best: { box: Box; d: number } | null = null;
  for (let a = Math.min(...as) + 0.3; a + 3 <= Math.max(...as) - 0.3; a += 0.5) {
    const box = padFrom(plot, f, a, a + 3, front + 6.3, others, 6.3);
    if (!box || box.b1 - box.b0 < 5.5) continue;
    const d = Math.abs(a + 1.5 - dot(centre, f.u));
    if (!best || d < best.d - 1e-9) best = { box, d };
  }
  return best?.box ?? null;
}

/** Underground car parks: under a share of the blocks of flats (300 m² or more), the ramp in a
 * facade that faces a street. */
function basements(ctx: Context, layout: Layout): ParkingArea[] {
  const rules = rulesOf(ctx);
  const random = ctx.random('parking:underground');
  const junctions = junctionPoints(layout);
  const out: ParkingArea[] = [];
  for (const b of layout.buildings) {
    if (b.role !== 'apartments' && b.role !== 'mall') continue;
    const draw = random.next();
    const area = signedArea(b.ring);
    if (area < 300 || draw >= rules.underground) continue;
    const plot = layout.plots[b.plot]!;
    let found: { at: Point; drive: Drive } | null = null;
    for (let i = 0; i < b.ring.length && !found; i++) {
      const from = b.ring[i]!,
        to = b.ring[(i + 1) % b.ring.length]!;
      if (dist(from, to) < 12) continue;
      const out = scale(left(unit(sub(to, from))), -1);
      // A little off the facade, so the drive starts outside the building.
      found = gateOn({ from, to }, (g) =>
        driveFrom(layout, plot, add(g, out, 0.05), out, junctions, bounds(ctx), [b.ring]),
      );
      if (found) found.at = add(found.at, out, 0.05);
    }
    if (!found) continue;
    const levels = area >= 1500 ? 2 : 1;
    const spaces = Math.floor((area * levels) / 30);
    const mouth = openMouth(layout, found.drive);
    out.push(
      ...record(layout, [
        {
          form: 'underground',
          ring: b.ring.map((p) => ({ ...p })),
          plot: b.plot,
          rules: [
            `Underground car park under the ${b.role === 'mall' ? 'mall' : 'block'}, ${levels} level${levels > 1 ? 's' : ''}, about ${spaces} spaces`,
            `Its ramp in the facade, from the ${found.drive.role}`,
          ],
          tags: [
            ['amenity', 'parking'],
            ['parking', 'underground'],
            ['layer', '-1'],
            ['access', b.role === 'mall' ? 'customers' : 'private'],
            ['parking:levels', String(levels)],
            ['capacity', String(spaces)],
          ],
          spaces,
          drive: { street: found.drive.street, mouth, line: [found.drive.mouth, found.at] },
          entrance: found.at,
        },
      ]),
    );
  }
  return out;
}
