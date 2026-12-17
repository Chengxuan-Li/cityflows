import type { Random } from '../../geo/random';
import type { Tags } from '../streets';
import {
  add,
  boxOf,
  centroid,
  dist,
  inside,
  left,
  orientedBox,
  overlapArea,
  pointPolyline,
  ringSegment,
  scale,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import {
  Clearance,
  drives,
  ENTRANCE_CLEAR_M,
  fitRect,
  gardenBands,
  Index,
  JUNCTION_CLEAR_M,
  kerbM,
  less,
  openGround,
  PARKING_LANE_M,
  plotContents,
  TOLERANCE_M2,
  usable,
  type GardenBand,
} from './greenery-ground';
import {
  countBetween,
  pickSpecies,
  profileOf,
  treeSize,
  treeTags,
  type GreenProfile,
  type Mix,
} from './greenery-species';
import { faces, lotLine, ROLES } from './network';
import type { BuildingRole, Context, Green, GreeneryForm, Layout, Plot } from './types';

/**
 * TASK-561: greenery, one generator per form; a morphology lists the forms it plants
 * (`MorphologyBuild.greenery`) and its profile (`greenery-species.ts`) says with what.
 *
 * - `street-trees`: a row each side of every lined street, one species a street, `spacingM`
 *   apart, standing at the sidewalk edge of the parking lane, its crown held between the
 *   carriageway and the lot line; a second row where the sidewalk holds one (a boulevard), and a
 *   row down a median wide enough. None in a junction's sight triangle, before a drive or a
 *   garage, on a drive or a parking area.
 * - `garden`: house plots' front and rear gardens (`gardenBands`), and with `yards: 'garden'` the
 *   block's yard as the gardens running on.
 * - `yard-trees`: trees in those gardens, so many a plot by the profile.
 * - `courtyard`: a perimeter block's yard and its apartment plots' rear strips, green (a garden
 *   with trees and a playground in a large one) or paved (a tree in a few).
 * - `park`: a park block as `leisure=park`, a playground in a large one and a row of trees along
 *   its edges; the renderer fills its inside with trees of its own (one per 300 m²).
 * - `square`: paved, its middle left open; rows along its long sides when wide, else one tree.
 * - `communal`: the ground round apartment blocks on their own plot, less the buildings and
 *   parking, as grass or a garden, with trees, a playground and (gated estates) a pool.
 * - `lot-trees`: trees round surface car parks and in the gaps between two of them.
 *
 * Every tree keeps its crown clear of buildings, carriageways, parking and drives, playgrounds and
 * pools, a junction's node by `JUNCTION_CLEAR_M` (as the renderer does) and every other tree; a
 * tree off the street keeps its crown inside its block's lot line. Forms run in the morphology's
 * order and share what is placed (`site`), so a later form keeps clear of an earlier one's trees.
 * Every area is a simple ring inside its plot, block or yard, clear of the buildings.
 */
export const GREENERY: Record<GreeneryForm, (ctx: Context, layout: Layout) => Green[]> = {
  park: parks,
  garden: gardens,
  courtyard: courtyards,
  'street-trees': streetTrees,
  'yard-trees': yardTrees,
  square: squares,
  communal,
  'lot-trees': lotTrees,
};

const PLAYGROUND: Tags = [['leisure', 'playground']];
const POOL: Tags = [
  ['leisure', 'swimming_pool'],
  ['access', 'private'],
];
const HOUSES: BuildingRole[] = ['house', 'townhouse'];
const BUILDING_MARGIN_M = 0.5;

interface Site {
  profile: GreenProfile;
  clearance: Clearance;
  lots: Index<Point[]>;
  /** Garages and parking areas on plots: a drive runs from each to its street. */
  driven: Index<Point[]>;
  contents: ReturnType<typeof plotContents>;
  half: number;
  bands: Map<number, GardenBand[]>;
  /** TASK-560's kerb bands: the outer edge of each street side's bays from the centre line, by
   * `${street}|${side}` (1 left of the node order, -1 right). */
  kerbOuter: Map<
    string,
    number
  >; /** Where the importer will make an entrance (a drive's or a garage's way onto its street) and
   * how far round it the renderer keeps crowns off: the carriageway's width and
   * `ENTRANCE_CLEAR_M`, from the entrance on its lane, which may lie up to half the carriageway
   * off the centre line (TASK-564). */
  entrances: Index<{ at: Point; radius: number }>;
}

const sites = new WeakMap<Layout, Site>();

/** What every form shares for one layout: built on the first form's call. */
function site(ctx: Context, layout: Layout): Site {
  const known = sites.get(layout);
  if (known) return known;
  const clearance = new Clearance();
  const contents = plotContents(layout);
  const { points, streets } = layout.network;
  const parking = layout.parking ?? [];
  for (const b of layout.buildings) clearance.ring(b.ring, BUILDING_MARGIN_M);
  // TASK-560: bays, pads, courts and car park buildings keep crowns off; a kerb band keeps only
  // the trunk off (a street tree's crown overhangs the parked cars); the lot's island trees stand.
  const kerbOuter = new Map<string, number>();
  for (const p of parking) {
    if (p.kerb) {
      clearance.trunk(p.ring, 0.75);
      const line = streets[p.kerb.street]!.nodes.map((k) => points[k]!);
      const outer = Math.max(...p.ring.map((q) => pointPolyline(q, line)));
      const key = `${p.kerb.street}|${p.kerb.side === 'left' ? 1 : -1}`;
      kerbOuter.set(key, Math.max(kerbOuter.get(key) ?? 0, outer));
    } else clearance.ring(p.ring, 0.3);
    for (const st of p.structures ?? []) clearance.ring(st.ring, BUILDING_MARGIN_M);
    for (const t of p.trees ?? []) clearance.tree(t, 1.2);
  }
  for (const d of drives(layout)) clearance.segment(d.a, d.b, d.half);
  const uses = new Map<number, number>();
  for (const s of streets)
    for (const [k, id] of s.nodes.entries())
      uses.set(id, (uses.get(id) ?? 0) + (k === 0 || k === s.nodes.length - 1 ? 1 : 2));
  // A junction or a street's end: the importer makes a node of each, the renderer keeps trees off
  // it. A drive's mouth, its entry and its end are nodes too.
  const nodes: Point[] = [...uses].filter(([, n]) => n !== 2).map(([id]) => points[id]!);
  for (const s of streets) for (const id of [s.nodes[0]!, s.nodes.at(-1)!]) nodes.push(points[id]!);
  for (const p of parking) {
    if (p.access) nodes.push(p.access.mouth, p.access.entry, p.access.end);
    // TASK-560's drives, aisles and entrances are ways and nodes the importer compiles.
    if (p.drive) nodes.push(points[p.drive.mouth]!, ...p.drive.line);
    for (const aisle of p.aisles ?? []) nodes.push(aisle[0]!, aisle.at(-1)!);
    if (p.entrance) nodes.push(p.entrance);
  }
  // A street through a wall: the importer makes a gate's node where they cross; and where a street
  // leaves the plan's bounds (`generate`: the area and 40 m), it is cut, an end.
  const b = ctx.sizeM / 2 + 40;
  const edge = [
    { x: -b, y: -b },
    { x: b, y: -b },
    { x: b, y: b },
    { x: -b, y: b },
    { x: -b, y: -b },
  ];
  for (const wall of [...(layout.network.walls ?? []), edge])
    for (let i = 1; i < wall.length; i++)
      for (const st of streets)
        for (let k = 1; k < st.nodes.length; k++) {
          const at = crossing(
            wall[i - 1]!,
            wall[i]!,
            points[st.nodes[k - 1]!]!,
            points[st.nodes[k]!]!,
          );
          if (at) nodes.push(at);
        }
  for (const p of nodes) clearance.segment(p, p, JUNCTION_CLEAR_M + 0.5);
  for (const s of streets)
    for (let k = 1; k < s.nodes.length; k++)
      clearance.segment(points[s.nodes[k - 1]!]!, points[s.nodes[k]!]!, kerbM(s.role) + 0.25);
  const lots = new Index<Point[]>();
  for (const b of layout.blocks) if (b.lot) lots.add(b.lot, boxOf(b.lot));
  const driven = new Index<Point[]>();
  // Buildings driven into: a garage, and a works or depot through its yard gate (TASK-558).
  const drivenInto = layout.buildings.filter((b) => b.role === 'garage' || b.role === 'works');
  for (const b of drivenInto) driven.add(b.ring, boxOf(b.ring));
  for (const p of parking) {
    if (p.form !== 'underground' && !p.kerb) driven.add(p.ring, boxOf(p.ring));
    for (const st of p.structures ?? []) driven.add(st.ring, boxOf(st.ring));
  }
  const entrances = new Index<{ at: Point; radius: number }>();
  const entrance = (at: Point, street: number) => {
    const kerb = kerbM(streets[street]!.role);
    const radius = kerb + 2 * kerb + ENTRANCE_CLEAR_M;
    entrances.add({ at, radius }, { minX: at.x, minY: at.y, maxX: at.x, maxY: at.y });
  };
  // The street nearest a point, and the point on it.
  const onStreet = (q: Point, within = 40): [Point, number] | null => {
    let best: [Point, number] | null = null,
      bestD = within;
    for (const [i, st] of streets.entries())
      for (let k = 1; k < st.nodes.length; k++) {
        const a = points[st.nodes[k - 1]!]!,
          b = points[st.nodes[k]!]!;
        const ab = sub(b, a),
          l2 = ab.x * ab.x + ab.y * ab.y;
        if (l2 === 0) continue;
        const t = Math.max(0, Math.min(1, ((q.x - a.x) * ab.x + (q.y - a.y) * ab.y) / l2));
        const at = add(a, ab, t);
        const d = dist(q, at);
        if (d < bestD) [best, bestD] = [[at, i], d];
      }
    return best;
  };
  for (const p of parking) {
    if (p.kerb) continue;
    if (p.drive) entrance(points[p.drive.mouth]!, p.drive.street);
    if (p.access) entrance(p.access.mouth, p.access.street);
  }
  // One rule for every building driven into (`drivenInto`): besides the drive's strip before it
  // (`driven`, in `streetTrees`), the clearance round its way onto the nearest street, as the
  // importer joins a garage there (TASK-102) and the renderer clears round it.
  for (const b of drivenInto) {
    const hit = onStreet(centroid(b.ring));
    if (hit) entrance(hit[0], hit[1]);
  }
  // The homes and workplaces of a block: the importer gathers a block's buildings into one place
  // and joins it to the lane nearest their centre (importers/osm/buildings.ts, `buildingConnector`).
  const blockOf = new Map(layout.plots.map((p) => [p.id, p.block]));
  const centres = new Map<number, { x: number; y: number; n: number }>();
  for (const b of layout.buildings) {
    const block = blockOf.get(b.plot);
    if (block === undefined || b.role === 'garage') continue;
    const c = centroid(b.ring),
      acc = centres.get(block) ?? { x: 0, y: 0, n: 0 };
    centres.set(block, { x: acc.x + c.x, y: acc.y + c.y, n: acc.n + 1 });
  }
  for (const { x, y, n } of centres.values()) {
    const hit = onStreet({ x: x / n, y: y / n }, 400);
    if (hit) entrance(hit[0], hit[1]);
  }
  const s: Site = {
    profile: profileOf(ctx.options.morphology, ctx.params),
    clearance,
    lots,
    driven,
    contents,
    half: ctx.sizeM / 2 + 30,
    bands: new Map(),
    kerbOuter,
    entrances,
  };
  sites.set(layout, s);
  return s;
}

/** Where segments a–b and c–d cross; null if they do not. */
function crossing(a: Point, b: Point, c: Point, d: Point): Point | null {
  const r = sub(b, a),
    q = sub(d, c);
  const den = r.x * q.y - r.y * q.x;
  if (Math.abs(den) < 1e-9) return null;
  const w = sub(c, a);
  const t = (w.x * q.y - w.y * q.x) / den,
    u = (w.x * r.y - w.y * r.x) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? add(a, r, t) : null;
}

/** A tree off the street: in the area, its crown inside a lot and clear of everything placed. */
function offStreet(s: Site, p: Point, r: number) {
  if (Math.abs(p.x) > s.half || Math.abs(p.y) > s.half) return false;
  const lot = s.lots.near(p, 0).find((l) => inside(p, l));
  if (!lot || ringSegment(lot, p, p) < r) return false;
  return s.clearance.clear(p, r);
}

/** Trees gathered by their tags, one green each. */
class Planting {
  private groups = new Map<string, Green>();
  private form: GreeneryForm;
  constructor(form: GreeneryForm) {
    this.form = form;
  }
  add(p: Point, tags: Tags, block: number) {
    const key = `${block}|${JSON.stringify(tags)}`;
    let g = this.groups.get(key);
    if (!g) this.groups.set(key, (g = { form: this.form, points: [], block, tags }));
    g.points!.push(p);
  }
  get greens(): Green[] {
    return [...this.groups.values()];
  }
}

/** A tree of the mix, placed at the first of `spots` that is clear; true if one was. */
function plantOne(
  s: Site,
  planting: Planting,
  mix: Mix,
  random: Random,
  spots: () => Point | null,
  block: number,
  tries: number,
  maxCrownM = Infinity,
  ok: (p: Point, r: number) => boolean = (p, r) => offStreet(s, p, r),
): boolean {
  const id = pickSpecies(mix, random);
  const size = treeSize(id, random, maxCrownM);
  const r = size.crownM / 2;
  for (let t = 0; t < tries; t++) {
    const p = spots();
    if (!p || !ok(p, r)) continue;
    s.clearance.tree(p, r);
    planting.add(p, treeTags(id, size, 'urban'), block);
    return true;
  }
  return false;
}

/** A random point in one of the rings, weighted by area. */
function spotIn(rings: Point[][], random: Random): () => Point | null {
  const areas = rings.map((r) => signedArea(r));
  const total = areas.reduce((a, b) => a + b, 0);
  const boxes = rings.map((r) => boxOf(r));
  return () => {
    if (!rings.length || total <= 0) return null;
    let u = random.next() * total,
      k = 0;
    while (k < rings.length - 1 && (u -= areas[k]!) > 0) k++;
    const b = boxes[k]!;
    const p = { x: random.uniform(b.minX, b.maxX), y: random.uniform(b.minY, b.maxY) };
    return inside(p, rings[k]!) ? p : null;
  };
}

/** The least distance between two rings' outlines. */
function ringsApart(a: Point[], b: Point[]) {
  let best = Infinity;
  for (let i = 0; i < a.length; i++)
    best = Math.min(best, ringSegment(b, a[i]!, a[(i + 1) % a.length]!));
  return best;
}

// ---------------------------------------------------------------------------------------------
// Street trees

function streetTrees(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const { points, streets } = layout.network;
  const { mix, spacingM, roles } = s.profile.street;
  const out: Green[] = [];
  for (const [i, street] of streets.entries()) {
    if (!roles.includes(street.role) || !ROLES[street.role].sidewalk) continue;
    const kerb = kerbM(street.role),
      clearance = ROLES[street.role].clearance;
    // The crown fits between the carriageway and the lot line.
    const rMax = (clearance - kerb) / 2 - 0.25;
    if (rMax < 1.25) continue;
    const random = ctx.random(`street-trees:${i}`);
    if (random.next() >= s.profile.street.share) continue;
    const id = pickSpecies(mix, random);
    // TASK-558: beyond a kerb band's bays the crown is the size that still clears the lot line
    // (a boulevard's parking lane leaves less sidewalk); a side with no room for the smallest
    // crown has no row, as before.
    const rooms = [1, -1]
      .map((side) => s.kerbOuter.get(`${i}|${side}`))
      .filter((bays): bays is number => bays !== undefined)
      .map((bays) => clearance - (bays + 0.75) - 0.25)
      .filter((room) => room >= 1.25);
    const size = treeSize(id, random, 2 * Math.min(rMax, ...rooms));
    const r = size.crownM / 2;
    // At the sidewalk edge of the parking lane, or out as far as the crown needs.
    const d1 = Math.min(
      Math.max(kerb + PARKING_LANE_M + 0.5, kerb + r + 0.25),
      clearance - r - 0.25,
    );
    // Beyond the bays of a kerb band, the trunk in the sidewalk (TASK-560); none where the crown
    // would then pass the lot line.
    const rowsOf = (side: number) => {
      const bays = s.kerbOuter.get(`${i}|${side}`);
      const first = bays === undefined ? d1 : Math.max(d1, bays + 0.75);
      if (first > clearance - r - 0.25 + 1e-9) return [];
      const rows = [first];
      const d2 = first + Math.max(2 * r + 0.5, 4);
      if (d2 <= clearance - r - 0.25) rows.push(d2);
      return rows;
    };
    const rows = new Map([1, -1].map((side) => [side, rowsOf(side)]));
    const tags = treeTags(id, size, 'avenue');
    const green: Green = { form: 'street-trees', points: [], block: -1, tags };
    const line = street.nodes.map((k) => points[k]!);
    let carry = spacingM / 2;
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1]!,
        b = line[k]!;
      const l = dist(a, b);
      const u = unit(sub(b, a)),
        n = left(u);
      for (let t = carry; t < l; t += spacingM) {
        const p = add(a, u, t);
        for (const side of [1, -1])
          for (const d of rows.get(side)!) {
            const q = add(p, n, side * d);
            if (Math.abs(q.x) > s.half || Math.abs(q.y) > s.half) continue;
            // Outside every lot, the crown at most to the lot line.
            const lot = s.lots
              .near(q, r)
              .find((l) => inside(q, l) || ringSegment(l, q, q) < r - 0.05);
            if (lot) continue;
            // A drive crosses the sidewalk where a garage or a parking area lies behind it.
            const edge = add(p, n, side * clearance);
            const behind = add(edge, n, side * 15);
            if (s.driven.near(edge, 16).some((g) => ringSegment(g, edge, behind) < r + 1)) continue;
            // Nor where the renderer clears round an entrance (TASK-564).
            if (s.entrances.near(q, 40).some((e) => dist(q, e.at) < e.radius + r)) continue;
            if (!s.clearance.clear(q, r)) continue;
            s.clearance.tree(q, r);
            green.points!.push(q);
          }
      }
      carry = spacingM - ((l - carry) % spacingM);
      if (carry === spacingM) carry = 0;
    }
    if (green.points!.length) out.push(green);
  }
  out.push(...medianTrees(ctx, layout, s));
  return out;
}

/**
 * A row down each median: a face of the street graph too narrow for a lot (no block) whose ground
 * between its kerbs holds a crown, planted along the middle of that ground.
 */
function medianTrees(ctx: Context, layout: Layout, s: Site): Green[] {
  const out: Green[] = [];
  const { mix, spacingM, roles } = s.profile.street;
  for (const [i, f] of faces(layout.network).entries()) {
    if (!f.edges.some((e) => roles.includes(e.role))) continue;
    const lined = lotLine(
      f.ring,
      f.edges,
      0,
      f.edges.map((e) => ROLES[e.role].clearance),
    );
    if (lined && signedArea(lined.lot) >= 400) continue;
    const kerbs = lotLine(
      f.ring,
      f.edges,
      0,
      f.edges.map((e) => kerbM(e.role)),
    );
    const ground = usable(kerbs?.lot, 20, 2.5);
    if (!ground) continue;
    const box = orientedBox(ground);
    const rMax = box.width / 2 - 0.25;
    if (rMax < 1.25 || box.length < spacingM) continue;
    const random = ctx.random(`median:${i}`);
    const id = pickSpecies(mix, random);
    const size = treeSize(id, random, 2 * rMax);
    const r = size.crownM / 2;
    const green: Green = {
      form: 'street-trees',
      points: [],
      block: -1,
      tags: treeTags(id, size, 'avenue'),
    };
    for (let t = -box.length / 2 + spacingM / 2; t <= box.length / 2; t += spacingM) {
      const q = add(box.centre, box.u, t);
      if (Math.abs(q.x) > s.half || Math.abs(q.y) > s.half) continue;
      if (!inside(q, ground) || ringSegment(ground, q, q) < r) continue;
      // TASK-558: a face the morphology gave a lot of its own (a lot line where the plain offset
      // has none) is no median: no tree inside a lot, no crown into one.
      if (s.lots.near(q, r).some((l) => inside(q, l) || ringSegment(l, q, q) < r - 0.05)) continue;
      if (!s.clearance.clear(q, r)) continue;
      s.clearance.tree(q, r);
      green.points!.push(q);
    }
    if (green.points!.length) out.push(green);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Gardens

/** The plots whose gardens are private: a house or a townhouse on them, no apartments. */
function housePlots(layout: Layout): Plot[] {
  const roles = new Map<number, BuildingRole[]>();
  for (const b of layout.buildings) roles.set(b.plot, [...(roles.get(b.plot) ?? []), b.role]);
  return layout.plots.filter((p) => {
    const r = roles.get(p.id) ?? [];
    return r.some((x) => HOUSES.includes(x)) && !r.includes('apartments');
  });
}

/** A plot's gardens, computed once a layout. */
function bandsOf(s: Site, layout: Layout, plot: Plot): GardenBand[] {
  let b = s.bands.get(plot.id);
  if (!b) {
    b = gardenBands(
      plot,
      layout.blocks[plot.block]!,
      s.contents.buildings.get(plot.id) ?? [],
      s.contents.paved.get(plot.id) ?? [],
    );
    s.bands.set(plot.id, b);
  }
  return b;
}

/** A block's yard as clean ground: simple, of some size, less any sliver of a plot or a building
 * that reaches into it. */
function yardOf(layout: Layout, block: number): Point[][] {
  const yard = usable(layout.yards[block], 60, 4);
  if (!yard) return [];
  const cut = [
    ...layout.plots.filter((p) => p.block === block).map((p) => p.ring),
    ...layout.buildings.map((b) => b.ring),
  ];
  return less(yard, cut).filter((r) => signedArea(r) >= 60);
}

function gardens(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const { tags, front, rear, share } = s.profile.garden;
  const out: Green[] = [];
  // The share of gardens written as areas: the references map few (`greenery-species.ts`).
  const mapped = (key: string) => ctx.random(`garden:${key}`).next() < share;
  for (const plot of housePlots(layout))
    if (mapped(`plot:${plot.id}`))
      for (const b of bandsOf(s, layout, plot))
        if (b.side === 'front' ? front : rear)
          out.push({ form: 'garden', ring: b.ring, block: plot.block, tags });
  if (s.profile.yards === 'garden')
    for (const block of layout.blocks) {
      if (!mapped(`yard:${block.id}`)) continue;
      for (const yard of yardOf(layout, block.id))
        out.push({ form: 'garden', ring: yard, block: block.id, tags });
    }
  return out;
}

function yardTrees(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const { perPlot, mix } = s.profile.gardenTrees;
  const planting = new Planting('yard-trees');
  for (const plot of housePlots(layout)) {
    const random = ctx.random(`yard-trees:${plot.id}`);
    const want = countBetween(perPlot, random);
    if (!want) continue;
    const bands = bandsOf(s, layout, plot);
    // Rear gardens first, where most garden trees stand; the front one when there is no rear.
    const rear = bands.filter((b) => b.side !== 'front').map((b) => b.ring);
    const rings = rear.length ? rear : bands.map((b) => b.ring);
    const spots = spotIn(rings.length ? rings : [plot.ring], random);
    for (let k = 0; k < want; k++) plantOne(s, planting, mix, random, spots, plot.block, 25);
  }
  if (s.profile.yards === 'garden')
    for (const block of layout.blocks) {
      const yards = yardOf(layout, block.id);
      if (!yards.length) continue;
      const random = ctx.random(`yard-trees:yard:${block.id}`);
      const spots = spotIn(yards, random);
      const want = Math.floor(
        yards.reduce((sum, y) => sum + signedArea(y), 0) / s.profile.gardenTrees.yardM2PerTree,
      );
      for (let k = 0; k < want; k++) plantOne(s, planting, mix, random, spots, block.id, 15);
    }
  return planting.greens;
}

// ---------------------------------------------------------------------------------------------
// Courtyards, parks, squares

function courtyards(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  if (s.profile.yards === 'garden') return [];
  const c = s.profile.courtyard;
  const out: Green[] = [];
  const planting = new Planting('courtyard');
  const roles = new Map<number, BuildingRole[]>();
  for (const b of layout.buildings) roles.set(b.plot, [...(roles.get(b.plot) ?? []), b.role]);
  for (const block of layout.blocks) {
    const yards = yardOf(layout, block.id);
    const yard = yards.length
      ? yards.reduce((p, q) => (signedArea(q) > signedArea(p) ? q : p))
      : null;
    const random = ctx.random(`courtyard:${block.id}`);
    // Planted in the profile's share of blocks; paved in the rest.
    if (random.next() >= c.share) {
      // A light court: paved; a tree in a few, near the middle.
      if (!yard || random.next() >= c.pavedTreeShare) continue;
      const m = centroid(yard);
      const spots = () => ({ x: m.x + random.uniform(-4, 4), y: m.y + random.uniform(-4, 4) });
      plantOne(s, planting, c.mix, random, spots, block.id, 20, 6);
      continue;
    }
    // Green: the yard and the rear strips of the block's apartment and shop plots.
    const rings: Point[][] = [...yards];
    for (const plot of layout.plots) {
      if (plot.block !== block.id) continue;
      const r = roles.get(plot.id) ?? [];
      if (!r.length || r.some((x) => HOUSES.includes(x))) continue;
      for (const b of bandsOf(s, layout, plot)) if (b.side !== 'front') rings.push(b.ring);
    }
    if (!rings.length) continue;
    for (const ring of rings) out.push({ form: 'courtyard', ring, block: block.id, tags: c.tags });
    if (yard && signedArea(yard) >= c.playgroundM2) {
      const play = fitRect(
        yard,
        16,
        12,
        (r) => !layout.buildings.some((b) => overlapArea(r, b.ring) > 0),
      );
      if (play) {
        s.clearance.ring(play, 0.3);
        out.push({ form: 'courtyard', ring: play, block: block.id, tags: PLAYGROUND });
      }
    }
    const area = rings.reduce((sum, r) => sum + signedArea(r), 0);
    const spots = spotIn(rings, random);
    for (let k = 0; k < Math.floor(area / c.m2PerTree); k++)
      plantOne(s, planting, c.mix, random, spots, block.id, 15);
  }
  return [...out, ...planting.greens];
}

function parks(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const { mix, rowSpacingM, playgroundM2 } = s.profile.park;
  const out: Green[] = [];
  const planting = new Planting('park');
  for (const block of layout.blocks) {
    if (block.use !== 'park') continue;
    const lot = usable(block.lot, 100, 6);
    if (!lot) continue;
    out.push({ form: 'park', ring: lot, block: block.id, tags: [['leisure', 'park']] });
    const random = ctx.random(`park:${block.id}`);
    const area = signedArea(lot);
    if (area >= playgroundM2) {
      const w = Math.min(30, Math.sqrt(area) * 0.3);
      const play = fitRect(
        lot,
        w,
        w * 0.7,
        (r) => !layout.buildings.some((b) => overlapArea(r, b.ring) > 0),
      );
      if (play) {
        s.clearance.ring(play, 0.3);
        out.push({ form: 'park', ring: play, block: block.id, tags: PLAYGROUND });
      }
    }
    // A row along its edges, a crown and a metre in: the walk round a park under its trees.
    const id = pickSpecies(mix, random);
    const size = treeSize(id, random, 10);
    const r = size.crownM / 2,
      inset = r + 1;
    const tags = treeTags(id, size, 'urban');
    for (let i = 0; i < lot.length; i++) {
      const a = lot[i]!,
        b = lot[(i + 1) % lot.length]!;
      const l = dist(a, b);
      if (l < 2 * inset) continue;
      const u = unit(sub(b, a)),
        n = left(u);
      const count = Math.floor((l - 2 * inset) / rowSpacingM);
      const start = (l - count * rowSpacingM) / 2;
      for (let k = 0; k <= count; k++) {
        const q = add(add(a, u, start + k * rowSpacingM), n, inset);
        if (!inside(q, lot) || ringSegment(lot, q, q) < inset - 0.01) continue;
        if (!offStreet(s, q, r)) continue;
        s.clearance.tree(q, r);
        planting.add(q, tags, block.id);
      }
    }
  }
  return [...out, ...planting.greens];
}

function squares(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const planting = new Planting('square');
  for (const block of layout.blocks) {
    if (block.use !== 'square' || !block.lot) continue;
    const lot = block.lot;
    const random = ctx.random(`square:${block.id}`);
    const id = pickSpecies(s.profile.square.mix, random);
    const box = orientedBox(lot);
    if (box.width >= 28) {
      // Rows along the long sides; the middle stays open for the market.
      const size = treeSize(id, random, 8);
      const r = size.crownM / 2,
        tags = treeTags(id, size, 'urban');
      const spacing = Math.max(size.crownM + 1.5, 9);
      for (const side of [-1, 1])
        for (let t = -box.length / 2 + r + 2; t <= box.length / 2 - r - 2; t += spacing) {
          const q = add(add(box.centre, box.u, t), box.v, side * (box.width / 2 - r - 2));
          if (!offStreet(s, q, r)) continue;
          s.clearance.tree(q, r);
          planting.add(q, tags, block.id);
        }
    } else if (box.width >= 10) {
      // One tree, a landmark, as near the middle as it stands clear.
      const size = treeSize(id, random, box.width - 4);
      const r = size.crownM / 2;
      for (let t = 0; t < 30; t++) {
        const reach = t * 0.5;
        const q = add(box.centre, {
          x: random.uniform(-reach, reach),
          y: random.uniform(-reach, reach),
        });
        if (!offStreet(s, q, r)) continue;
        s.clearance.tree(q, r);
        planting.add(q, treeTags(id, size, 'landmark'), block.id);
        break;
      }
    }
  }
  return planting.greens;
}

// ---------------------------------------------------------------------------------------------
// Communal grounds and car parks

function communal(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const c = s.profile.communal;
  const out: Green[] = [];
  const planting = new Planting('communal');
  const apartments = new Set(
    layout.buildings.filter((b) => b.role === 'apartments').map((b) => b.plot),
  );
  const grounds: { block: number; key: string; pieces: Point[][] }[] = [];
  for (const plot of layout.plots) {
    if (!apartments.has(plot.id) || plot.kind === 'corner' || plot.kind === 'middle') continue;
    const holes = [
      ...(s.contents.buildings.get(plot.id) ?? []).map((ring) => ({ ring, apron: 2 })),
      ...(s.contents.paved.get(plot.id) ?? []).map((ring) => ({ ring, apron: 1 })),
    ];
    grounds.push({
      block: plot.block,
      key: `plot:${plot.id}`,
      pieces: openGround(plot.ring, holes),
    });
  }
  const planted = new Set(layout.plots.map((p) => p.block));
  for (const block of layout.blocks)
    if (block.use === 'open' && !planted.has(block.id)) {
      const lot = usable(block.lot, 100, 6);
      if (lot) grounds.push({ block: block.id, key: `block:${block.id}`, pieces: [lot] });
    }
  for (const g of grounds) {
    const pieces = g.pieces.filter(
      (p) => !layout.buildings.some((b) => overlapArea(p, b.ring) > TOLERANCE_M2),
    );
    if (!pieces.length) continue;
    for (const ring of pieces) out.push({ form: 'communal', ring, block: g.block, tags: c.tags });
    const random = ctx.random(`communal:${g.key}`);
    const largest = pieces.reduce((p, q) => (signedArea(q) > signedArea(p) ? q : p));
    const clearOfBuildings = (r: Point[]) =>
      !layout.buildings.some((b) => overlapArea(r, b.ring) > 0 || ringsApart(r, b.ring) < 3);
    for (const [want, w, h, tags] of [
      [c.pool, 25, 12, POOL],
      [c.playground, 20, 14, PLAYGROUND],
    ] as const) {
      if (!want) continue;
      const room = pieces
        .filter((p) => signedArea(p) >= w * h * 3)
        .sort((p, q) => signedArea(q) - signedArea(p));
      for (const ring of room.length ? room : [largest]) {
        const rect = fitRect(
          ring,
          w,
          h,
          (r) => clearOfBuildings(r) && s.clearance.clear(centroid(r), 0),
        );
        if (!rect) continue;
        s.clearance.ring(rect, 0.3);
        out.push({ form: 'communal', ring: rect, block: g.block, tags });
        break;
      }
    }
    const area = pieces.reduce((sum, r) => sum + signedArea(r), 0);
    const spots = spotIn(pieces, random);
    for (let k = 0; k < Math.floor(area / c.m2PerTree); k++)
      plantOne(s, planting, c.mix, random, spots, g.block, 15);
  }
  return [...out, ...planting.greens];
}

function lotTrees(ctx: Context, layout: Layout): Green[] {
  const s = site(ctx, layout);
  const { mix, spacingM } = s.profile.lot;
  const planting = new Planting('lot-trees');
  for (const [i, lot] of (layout.parking ?? []).entries()) {
    if (lot.form !== 'surface-lot') continue;
    const plot = layout.plots[lot.plot];
    if (!plot) continue;
    const random = ctx.random(`lot-trees:${i}`);
    const id = pickSpecies(mix, random);
    // Young trees in a car park's strips: their crowns over the strip, not the bays.
    const size = treeSize(id, random, 5);
    const r = size.crownM / 2;
    const tags = treeTags(id, size, 'urban');
    const ring = signedArea(lot.ring) > 0 ? lot.ring : [...lot.ring].reverse();
    // Along each side, a crown and a half metre out: the planted strip round the bays, and the
    // island between two lots that leave room for one.
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k]!,
        b = ring[(k + 1) % ring.length]!;
      const l = dist(a, b);
      const u = unit(sub(b, a)),
        out = scale(left(u), -1);
      const count = Math.floor(l / spacingM);
      const start = (l - count * spacingM) / 2;
      for (let j = 0; j <= count; j++) {
        const q = add(add(a, u, start + j * spacingM), out, r + 0.5);
        if (!inside(q, plot.ring)) continue;
        if (!offStreet(s, q, r)) continue;
        s.clearance.tree(q, r);
        planting.add(q, tags, plot.block);
      }
    }
  }
  return planting.greens;
}
