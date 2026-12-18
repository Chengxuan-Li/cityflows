import { PARKING_PRESETS } from './parking-presets';
import type { Draft } from './footprints';
import { add, boxOf, contains, dist, inside, orientedBox, type Point } from './geometry';
import {
  articulated,
  bandsAlong,
  box,
  clearOf,
  cross4,
  fillRun,
  framed,
  onPlot,
  plan,
  planOnce,
  type Estate,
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
import { themed } from './style';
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
    // TASK-567: the HDB precincts differ in size and in their access roads.
    ...(p.ring === 1 && { vary: p.vary!, access: HDB_ACCESS }),
  };
};

/** TASK-567: the HDB precinct's access road, by weight: a loop with two entrances, a spur to the
 * car park, a U in and out of one street, a road through (Punggol, Sengkang: no two precincts
 * alike, most served from the minor street). */
const HDB_ACCESS = [0.2, 0.35, 0.25, 0.2] as const;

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
  const estate = estateOf(estates(ctx, specOf(ctx)), block);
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

/**
 * TASK-567: an HDB precinct drawn whole, once (`planOnce`), each building then given to the plot
 * it lies in. Read from Punggol and Sengkang (fixtures/reference): blocks along the streets 9 m
 * behind the lot line (URA's road buffer), articulated, some linked by a shared lift core; side by
 * side some precincts line a street with point blocks or leave it open; the multi-storey car park
 * by the access road's end; point blocks or slab blocks inside, as each precinct draws; a precinct
 * pavilion and a playground lawn; in one precinct of each neighbourhood (the precincts between
 * two corridors) the neighbourhood centre: a hawker centre, a row of shops and a community club,
 * low and broad beside the towers.
 */
function precinctPlan(ctx: Context, e: Estate): Draft[] {
  const key = `${e.centre.x},${e.centre.y}`;
  return planOnce(ctx, `hdb:${key}`, () => {
    const p = ctx.params;
    const own = ctx.random(`precinct:${key}`);
    const random = ctx.random(`precinct-plan:${key}`);
    const towerSize = Math.round(p.tower! * own.uniform(0.85, 1.15));
    const towerGap = Math.round(p.towerGap! * random.uniform(0.85, 1.1));
    const r = ROLES[ROAD].clearance;
    const S = p.roadSetback!;
    const { lot } = e;
    const DD = Math.round(random.uniform(p.slabDepth!, p.slabDepth! + 4));
    const fire = p.blockGap!;
    const lotRing = box(lot.x0, lot.y0, lot.x1, lot.y1);
    const out: Draft[] = [];
    const keep: Point[][] = [];
    // What each kept outline asks of its neighbours: the fire spacing between homes, 10 m from the
    // low buildings and the playground.
    const keepGap: number[] = [];
    // The access roads' ground: each piece's clearance.
    const roads = e.roads.flatMap((road) =>
      road.slice(1).map((q, k) => {
        const a = road[k]!;
        const m = r;
        return box(
          Math.min(a.x, q.x) - m,
          Math.min(a.y, q.y) - m,
          Math.max(a.x, q.x) + m,
          Math.max(a.y, q.y) + m,
        );
      }),
    );
    const clear = (ring: Point[], gap: number) =>
      contains(lotRing, ring) &&
      roads.every((b) => clearOf(ring, b, 0)) &&
      keep.every((k, i) => clearOf(ring, k, Math.min(gap, keepGap[i]!)));
    const put = (d: Omit<Draft, 'plot'>) => {
      out.push({ ...d, plot: -1 });
      keep.push(d.ring);
      keepGap.push(d.role === 'apartments' ? fire : 10);
    };
    /** A box of `a` × `b` (either way round) as near a point as is clear. */
    const near = (at: Point, a: number, b: number, gap: number) => {
      const spots: { c: Point; d: number }[] = [];
      for (let dx = -96; dx <= 96; dx += 8)
        for (let dy = -96; dy <= 96; dy += 8)
          spots.push({ c: { x: at.x + dx, y: at.y + dy }, d: dx * dx + dy * dy });
      spots.sort((x, y) => x.d - y.d);
      for (const { c } of spots)
        for (const [w, h] of [
          [a, b],
          [b, a],
        ] as const) {
          const ring = box(c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2);
          if (clear(ring, gap)) return ring;
        }
      return null;
    };

    // The blocks along the streets, side by side: counter-clockwise from the south-west corner.
    const E = { x: 1, y: 0 },
      W = { x: -1, y: 0 },
      N = { x: 0, y: 1 },
      Sd = { x: 0, y: -1 };
    // The multi-storey car park by the access road's end (by a gate, on a loop).
    if (p.carPark === 1) {
      const parkSouth = e.access === 'loop' && own.next() < 0.5;
      const hub = parkSouth ? { x: e.southGate, y: e.loop.y0 } : e.hub;
      // Full size where there is room (about 400 lots on five decks), smaller where not.
      const ring = near(hub, 60, 32, 10) ?? near(hub, 48, 30, 10) ?? near(hub, 36, 30, 8);
      if (ring)
        put({
          ring,
          role: 'garage',
          attached: false,
          rules: ["Multi-storey car park by the access road's end", '60 m × 32 m'],
        });
    }

    // The neighbourhood centre: in one precinct of the precincts between two corridors.
    const every = Math.max(1, Math.round(p.every!));
    const [i, j] = e.index;
    const hood = ctx.random(`centre:${Math.floor(i / every)},${Math.floor(j / every)}`);
    const pick = [Math.floor(hood.next() * every), Math.floor(hood.next() * every)];
    const mid = { x: (lot.x0 + lot.x1) / 2, y: (lot.y0 + lot.y1) / 2 };
    if (p.centres === 1 && i % every === pick[0] && j % every === pick[1])
      for (const [a, b, role, what] of [
        [44, 34, 'mall', 'Hawker centre'],
        [56, 16, 'mall', 'Row of neighbourhood shops'],
        [46, 30, 'clubhouse', 'Community club'],
      ] as const) {
        const ring = near(mid, a, b, 12);
        if (ring)
          put({
            ring,
            role,
            attached: false,
            rules: [`${what}, the neighbourhood centre`, `${fmt(a)} × ${fmt(b)}, low and broad`],
          });
      }

    // Each side's room: up to a loop's road where the loop runs close to the street.
    const loop = e.access === 'loop';
    const sides = [
      { o: { x: lot.x0, y: lot.y0 }, u: E, v: N, len: lot.x1 - lot.x0, room: e.loop.y0 - lot.y0 },
      { o: { x: lot.x1, y: lot.y0 }, u: N, v: W, len: lot.y1 - lot.y0, room: lot.x1 - e.loop.x1 },
      { o: { x: lot.x1, y: lot.y1 }, u: W, v: Sd, len: lot.x1 - lot.x0, room: lot.y1 - e.loop.y1 },
      { o: { x: lot.x0, y: lot.y1 }, u: Sd, v: E, len: lot.y1 - lot.y0, room: e.loop.x0 - lot.x0 },
    ]
      .map((side) => ({ ...side, room: loop ? side.room - r - S - 2 : Infinity }))
      .map((side) => ({ ...side, D: Math.min(DD, side.room) }));
    sides.forEach((side, k) => Object.assign(side, { next: sides[(k + 1) % 4]!.D }));
    for (const side of sides) {
      const kind = random.next();
      const at = (s: number, t: number) => add(add(side.o, side.u, s), side.v, t);
      const D = side.D;
      // The run stops short of the next side's band (counter-clockwise).
      const end = side.len - S - Math.max(10, (side as { next?: number }).next ?? D);
      if (D < 12) continue;
      if (kind < 0.2 && towerSize <= side.room) {
        // Point blocks along the street.
        for (let s = S + 4; s + towerSize <= end - fire; s += towerSize + towerGap) {
          const ring = framed(
            at(0, 0),
            side.u,
            side.v,
            plan('rect', towerSize, towerSize, 0).map(([a, b]) => [a + s, b + S]),
          );
          if (clear(ring, towerGap))
            put({
              ring: cross4(ring, 0.6 * towerSize),
              role: 'apartments',
              attached: false,
              rules: [
                'Point block along the street, a cross of four wings',
                `${fmt(S)} behind the lot line (URA road buffer)`,
              ],
            });
        }
        continue;
      }
      // The band's free runs: its length less what the access roads and the buildings already
      // drawn take of it, a fire gap either side.
      let free: [number, number][] = [[S, end - fire]];
      for (const [k, gap] of [
        ...roads.map((k) => [k, 0] as const),
        ...keep.map((k, i) => [k, keepGap[i]!] as const),
      ]) {
        const ss = k.map((q) => (q.x - side.o.x) * side.u.x + (q.y - side.o.y) * side.u.y);
        const tt = k.map((q) => (q.x - side.o.x) * side.v.x + (q.y - side.o.y) * side.v.y);
        if (Math.min(...tt) >= S + D + gap || Math.max(...tt) <= S - gap) continue;
        const lo = Math.min(...ss) - gap,
          hi = Math.max(...ss) + gap;
        free = free.flatMap(([a, b]): [number, number][] =>
          [
            [a, Math.min(b, lo)] as [number, number],
            [Math.max(a, hi), b] as [number, number],
          ].filter(([x, y]) => y - x > 0),
        );
      }
      const target = random.uniform(p.slabMin!, p.slabMax!);
      const drafts: Draft[] = [];
      // Runs either side of an access road keep the fire spacing across it too.
      let last = -Infinity;
      for (const [a0, b] of free) {
        const a = Math.max(a0, last + fire);
        let s = a;
        for (const l of fillRun(b - a, target, lengthOf(ctx), fire)) {
          last = s + l;
          const ring = framed(
            at(0, 0),
            side.u,
            side.v,
            plan('rect', l, D, 0).map(([x, y]) => [x + s, y + S]),
          );
          s += l + fire;
          if (!clear(ring, fire - 1e-6)) continue;
          drafts.push({
            plot: -1,
            ring,
            role: 'apartments',
            attached: false,
            rules: [
              `Block along the street, ${fmt(S)} behind the lot line (URA road buffer)`,
              `${fmt(fire)} from the next block`,
            ],
          });
        }
      }
      for (const d of link(drafts, fire, p.linked!, () => random.next()))
        put({ ...d, ring: articulated(d.ring, 6, 2.5, 12) });
    }

    // Inside: a playground lawn (40 m × 30 m) and the pavilion beside it, then point blocks or
    // slab blocks where room is left.
    const points = random.next() < 0.65;
    const rule = points
      ? {
          length: [towerSize, towerSize] as const,
          depth: towerSize,
          rowGap: towerGap,
          endGap: towerGap,
        }
      : { length: lengthOf(ctx), depth: DD, rowGap: Math.max(towerGap, 18), endGap: fire };
    const inner = inset(
      lotRing,
      lotRing.map(() => S + DD + Math.max(rule.rowGap, rule.endGap)),
    );
    if (inner) {
      const b = boxOf(inner);
      const lawn = near(
        {
          x: b.minX + (b.maxX - b.minX) * random.uniform(0.3, 0.7),
          y: b.minY + (b.maxY - b.minY) * random.uniform(0.3, 0.7),
        },
        40,
        30,
        8,
      );
      if (lawn) {
        keep.push(lawn);
        keepGap.push(10);
      }
      const pavilion =
        lawn && near({ x: boxOf(lawn).maxX + 12, y: boxOf(lawn).minY + 6 }, 14, 10, 6);
      if (pavilion)
        put({
          ring: pavilion,
          role: 'clubhouse',
          attached: false,
          rules: ['Precinct pavilion beside the playground', '14 m × 10 m, open-sided, one storey'],
        });
      // Row by row, each building slid along its row to the first place clear of the roads and
      // of what is already drawn (the car park, the centre), the gaps kept.
      const rows = Math.floor((b.maxY - b.minY + rule.rowGap) / (rule.depth + rule.rowGap));
      const used = rows * rule.depth + (rows - 1) * rule.rowGap;
      const placed: Point[][] = [];
      for (let k = 0; k < rows; k++) {
        const y0 = b.minY + (b.maxY - b.minY - used) / 2 + k * (rule.depth + rule.rowGap);
        let x = b.minX + (k % 2) * random.uniform(0, rule.endGap);
        while (x < b.maxX) {
          const l = Math.round(random.uniform(rule.length[0], rule.length[1]));
          const ring = box(x, y0, x + l, y0 + rule.depth);
          const ok =
            x + l <= b.maxX &&
            contains(inner, ring) &&
            clear(ring, rule.endGap) &&
            placed.every((q) => clearOf(ring, q, Math.min(rule.endGap, rule.rowGap)));
          if (!ok) {
            x += 4;
            continue;
          }
          placed.push(ring);
          x += l + rule.endGap;
        }
      }
      for (const ring of placed) {
        put({
          ring: points ? cross4(ring, 0.6 * towerSize) : articulated(ring, 6, 2.5, 12),
          role: 'apartments',
          attached: false,
          rules: points
            ? [
                'Point block inside the precinct, a cross of four wings',
                `${fmt(towerGap)} from the next point block`,
              ]
            : ['Slab block inside the precinct', `${fmt(rule.rowGap)} from the next row`],
        });
      }
    }
    return out;
  });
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
  country: 'sg',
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
    { key: 'vary', label: 'HDB: precinct sizes vary by', min: 0, max: 0.3, step: 0.01 },
    {
      key: 'centres',
      label: 'HDB: neighbourhood centres',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
  ],
  defaults: {
    pitch: 200,
    every: 2,
    median: 10,
    slip: 25,
    openings: 80,
    strip: 32,
    ring: 1,
    linked: 0.6,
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
    blockGap: 18,
    sunRatio: 0,
    roadSetback: 14,
    minLevels: 12,
    maxLevels: 18,
    treeSpacing: 10,
    vary: 0.15,
    centres: 1,
  },
  presets: {
    'HDB precinct (Singapore)': {},
    'Singapore condominium': {
      pitch: 240,
      median: 16,
      slip: 40,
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
        if (p.ring === 1) return { use: 'perimeter', subdivision: { kind: 'whole' } };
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
      if (ctx.params.ring === 1) {
        const e = estateOf(estates(ctx, specOf(ctx)), block);
        return e ? onPlot(precinctPlan(ctx, e), plot) : [];
      }
      return isInner(block, ROAD)
        ? innerFootprints(ctx, plot, block)
        : stripFootprints(ctx, plot, block);
    },
    ...PARKING_PRESETS.gated,
    greenery: ['courtyard', 'street-trees', 'yard-trees'],
  },
};

// TASK-572: the HDB precinct (a ring of blocks), the xiaoqu (street-front shops or an enclosed
// estate) and the condominium (neither) each draw their own theme on their apartment blocks.
themed(gated.styles, (role, p) =>
  role !== 'apartments'
    ? undefined
    : p.ring === 1
      ? 'hdb'
      : p.shops === 1 || p.enclosed === 1
        ? 'xiaoqu'
        : 'condo',
);
