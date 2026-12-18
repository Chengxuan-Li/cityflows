import { describe, expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import {
  boxOf,
  contains,
  isSimple,
  minWidth,
  overlapArea,
  pointSegment,
  segmentDistance,
  signedArea,
  type Point,
} from '../../src/citygen/morphology/geometry';
import { ROLES } from '../../src/citygen/morphology/network';
import { MIN_PLOT_WIDTH_M } from '../../src/citygen/morphology/parcels';
import { MIN_BUILDING_WIDTH_M } from '../../src/citygen/morphology/footprints';
import type { Generated, MorphologyId, Params } from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';

// TASK-557: the superblock (the Barcelona superilla and the microdistrict) and the Asian gated
// estate (the xiaoqu, the Singapore condominium, the HDB-like estate), each preset over many
// seeds: plots and footprints clean as TASK-556 asks, and each morphology's own rules held: the
// superilla's facades on the 20 m street's building line and its inner streets calmed; slabs
// facing south, rows the sun spacing apart and ends the fire spacing apart; gates with guard
// houses. T557-import.city.test.ts imports every preset.

const SEEDS = [1, 2, 3, 4, 5, 6];
const TOLERANCE_M2 = 0.05;

function problems(g: Generated): string[] {
  const out: string[] = [];
  const lots = new Map(g.blocks.map((b) => [b.id, b.lot]));
  const plots = new Map(g.plots.map((p) => [p.id, p]));
  for (const p of g.plots) {
    if (!isSimple(p.ring) || signedArea(p.ring) <= 0) out.push(`plot ${p.id} not simple`);
    const lot = lots.get(p.block);
    if (!lot || !contains(lot, p.ring, TOLERANCE_M2)) out.push(`plot ${p.id} outside its lot`);
    if (minWidth(p.ring) < MIN_PLOT_WIDTH_M - 0.01) out.push(`plot ${p.id} a sliver`);
  }
  for (let i = 0; i < g.plots.length; i++)
    for (let j = i + 1; j < g.plots.length; j++)
      if (overlapArea(g.plots[i]!.ring, g.plots[j]!.ring) > TOLERANCE_M2)
        out.push(`plots ${g.plots[i]!.id} and ${g.plots[j]!.id} overlap`);
  const segments = g.network.streets.flatMap((s) =>
    s.nodes.slice(1).map((b, k) => ({
      a: g.network.points[s.nodes[k]!]!,
      b: g.network.points[b]!,
      clearance: ROLES[s.role].clearance,
    })),
  );
  for (const [i, b] of g.buildings.entries()) {
    if (!isSimple(b.ring) || signedArea(b.ring) <= 0) out.push(`building ${b.id} not simple`);
    const plot = plots.get(b.plot);
    if (!plot || !contains(plot.ring, b.ring, TOLERANCE_M2))
      out.push(`building ${b.id} outside its plot`);
    if (minWidth(b.ring) < MIN_BUILDING_WIDTH_M - 0.01) out.push(`building ${b.id} too narrow`);
    for (const other of g.buildings.slice(i + 1))
      if (overlapArea(b.ring, other.ring) > TOLERANCE_M2)
        out.push(`buildings ${b.id} and ${other.id} overlap`);
    for (const s of segments)
      if (
        b.ring.some(
          (p, e) =>
            segmentDistance(s.a, s.b, p, b.ring[(e + 1) % b.ring.length]!) < s.clearance - 0.5,
        )
      ) {
        out.push(`building ${b.id} within a street's clearance`);
        break;
      }
  }
  return out;
}

const run = (morphology: MorphologyId, seed: number, params: Params = {}, sizeM?: number) =>
  generate({
    morphology,
    seed,
    styleSeed: 1,
    sizeM: sizeM ?? morphologyOf(morphology).sizeM,
    params,
  });

const CASES: [MorphologyId, string][] = [
  ['superblock', 'Superilla (Barcelona)'],
  ['superblock', 'Eixample, not calmed'],
  ['superblock', 'Microdistrict'],
  ['superblock', 'Work-unit superblock (China)'],
  ['gated', 'HDB precinct (Singapore)'],
  ['gated', 'Singapore condominium'],
  ['gated', 'Chinese xiaoqu'],
  ['gated', 'Xiaoqu in rows'],
  // TASK-567: the grid's Eixample, the superilla's blocks without its calmed streets.
  ['grid', 'Eixample'],
];

describe.each(CASES)('%s: %s', (id, preset) => {
  const params = morphologyOf(id).presets![preset]!;
  test(
    'clean geometry over many seeds and sizes, the same plan twice',
    () => {
      for (const seed of SEEDS) {
        const sizeM = [400, 600, morphologyOf(id).sizeM][seed % 3]!;
        const g = run(id, seed, params, sizeM);
        expect(g.buildings.length, `seed ${seed}`).toBeGreaterThan(5);
        expect(problems(g), `seed ${seed} at ${sizeM} m`).toEqual([]);
      }
      expect(generatedXml(run(id, 9, params))).toBe(generatedXml(run(id, 9, params)));
    },
    limit(120_000),
  );
});

/** The nearest street centreline to a point, and its role. */
function nearestStreet(g: Generated, p: Point) {
  let best = { d: Infinity, role: '' };
  for (const s of g.network.streets)
    for (let k = 1; k < s.nodes.length; k++) {
      const d = pointSegment(p, g.network.points[s.nodes[k - 1]!]!, g.network.points[s.nodes[k]!]!);
      if (d < best.d) best = { d, role: s.role };
    }
  return best;
}

describe('the superilla', () => {
  test('inner streets are living streets, the ring keeps the traffic, passatges cut blocks', () => {
    const g = run('superblock', 1);
    const roles = new Set(g.network.streets.map((s) => s.role));
    expect([...roles].toSorted()).toEqual(['collector', 'lane', 'street']);
    const xml = generatedXml(g);
    expect(xml).toContain('<tag k="highway" v="living_street"/>');
    // Some passatges end inside their block: a node only one street reaches, inside the area.
    const ends = new Map<number, number>();
    for (const s of g.network.streets)
      for (const [k, id] of s.nodes.entries())
        ends.set(id, (ends.get(id) ?? 0) + (k === 0 || k === s.nodes.length - 1 ? 1 : 2));
    const deadEnds = [...ends].filter(([, d]) => d === 1).map(([id]) => g.network.points[id]!);
    expect(
      deadEnds.filter((p) => Math.abs(p.x) < 390 && Math.abs(p.y) < 390).length,
    ).toBeGreaterThan(0);
  });

  test("every facade stands on its street's building line", () => {
    const g = run('superblock', 2, {}, 400);
    // A house's street side: its nearest corner to a street, 10.5 m from the centreline of a
    // 20 m street (calmed or not), 6.5 m from a passatge's.
    const houses = g.buildings.filter((b) => b.role === 'apartments');
    expect(houses.length).toBeGreaterThan(50);
    for (const b of houses) {
      const near = b.ring.map((p) => nearestStreet(g, p)).reduce((x, y) => (y.d < x.d ? y : x));
      // Round a dead end's cap the lot line is a polygon inside the circle: 0.25 m of slack.
      const line = near.role === 'street' ? 6.5 - 0.2 : 10.5;
      expect(near.d).toBeGreaterThan(line - 0.05);
    }
    const onLine = houses.filter((b) => {
      const near = b.ring.map((p) => nearestStreet(g, p)).reduce((x, y) => (y.d < x.d ? y : x));
      return near.d < (near.role === 'street' ? 6.5 : 10.5) + 0.05;
    });
    expect(onLine.length).toBe(houses.length);
  });

  test.each([1, 2, 3, 4, 5, 6])(
    'seed %i: dead-end passatges are straight; no building wraps round a street end',
    (seed) => {
      const g = run('superblock', seed);
      // No footprint bends like a U: its hull hardly larger than itself, its inward turns at most
      // an L's (corner houses).
      for (const b of g.buildings) {
        expect(hullArea(b.ring) / Math.abs(signedArea(b.ring))).toBeLessThan(1.3);
        expect(reflexTurn(b.ring)).toBeLessThanOrEqual(120);
      }
      // Each dead end: the passatge's last piece is straight, and no building stands beyond its end
      // line within the reach of the houses on either side.
      const degree = new Map<number, number>();
      for (const s of g.network.streets)
        for (const [k, id] of s.nodes.entries())
          degree.set(id, (degree.get(id) ?? 0) + (k === 0 || k === s.nodes.length - 1 ? 1 : 2));
      let ends = 0;
      for (const s of g.network.streets.filter((x) => x.role === 'street')) {
        const first = s.nodes[0]!,
          last = s.nodes[s.nodes.length - 1]!;
        if (degree.get(first) !== 1 && degree.get(last) !== 1) continue;
        const [from, end] = (degree.get(last) === 1 ? [first, last] : [last, first]).map(
          (id) => g.network.points[id]!,
        );
        // Straight: every node on the line from its mouth to its end.
        for (const id of s.nodes) {
          const q = g.network.points[id]!;
          expect(pointSegment(q, from!, end!)).toBeLessThan(0.01);
        }
        ends++;
        const L = Math.hypot(end!.x - from!.x, end!.y - from!.y);
        const u = { x: (end!.x - from!.x) / L, y: (end!.y - from!.y) / L };
        // The houses fronting it (on its building line, 6.5 m from the centreline) stop at its end
        // line: none turns round the end.
        const fronting = g.buildings.filter((b) =>
          b.ring.some((q) => pointSegment(q, from!, end!) < 6.5 + 0.5),
        );
        expect(fronting.length).toBeGreaterThan(0);
        for (const b of fronting)
          for (const q of b.ring)
            expect((q.x - end!.x) * u.x + (q.y - end!.y) * u.y).toBeLessThan(0.01);
      }
      expect(ends).toBeGreaterThan(0);
    },
  );

  test('corners are chamfered; open blocks keep a courtyard, built-over ones a light well', () => {
    const g = run('superblock', 3);
    expect(g.buildings.some((b) => b.rules.some((r) => r.includes('chamfer')))).toBe(true);
    expect(g.greenery.filter((x) => x.form === 'courtyard').length).toBeGreaterThan(3);
    const workshops = g.buildings.filter((b) => b.role === 'workshop');
    expect(workshops.length).toBeGreaterThan(0);
    for (const b of workshops) expect(b.attached).toBe(true);
  });
});

/** The area of a ring's convex hull. */
function hullArea(ring: Point[]): number {
  const pts = [...ring].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const h: Point[] = [];
    for (const p of list) {
      while (h.length >= 2 && turn(h[h.length - 2]!, h[h.length - 1]!, p) <= 0) h.pop();
      h.push(p);
    }
    return h.slice(0, -1);
  };
  return Math.abs(signedArea([...half(pts), ...half([...pts].reverse())]));
}

/** The turning a ring makes at its reflex corners, degrees. */
function reflexTurn(ring: Point[]): number {
  const sign = Math.sign(signedArea(ring));
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[(i - 1 + ring.length) % ring.length]!,
      q = ring[i]!,
      r = ring[(i + 1) % ring.length]!;
    const v = { x: q.x - p.x, y: q.y - p.y },
      w = { x: r.x - q.x, y: r.y - q.y };
    const angle = (Math.atan2(v.x * w.y - v.y * w.x, v.x * w.x + v.y * w.y) * 180) / Math.PI;
    if (angle * sign < 0) total += Math.abs(angle);
  }
  return total;
}

/** Pairs of residential buildings one north of the other (overlapping east-west), and their gap. */
function northSouthGaps(rings: Point[][]): number[] {
  const gaps: number[] = [];
  const boxes = rings.map(boxOf);
  for (let i = 0; i < boxes.length; i++)
    for (let j = 0; j < boxes.length; j++) {
      const a = boxes[i]!,
        b = boxes[j]!;
      if (i === j || a.maxX <= b.minX + 0.01 || b.maxX <= a.minX + 0.01) continue;
      if (b.minY >= a.maxY - 0.01) gaps.push(b.minY - a.maxY);
    }
  return gaps;
}

/** The least distance between two outlines (0 where they meet or overlap). */
function gap(a: Point[], b: Point[]): number {
  let d = Infinity;
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++)
      d = Math.min(
        d,
        segmentDistance(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!),
      );
  return d;
}

function eastWestGaps(rings: Point[][]): number[] {
  const gaps: number[] = [];
  const boxes = rings.map(boxOf);
  for (let i = 0; i < boxes.length; i++)
    for (let j = 0; j < boxes.length; j++) {
      const a = boxes[i]!,
        b = boxes[j]!;
      if (i === j || a.maxY <= b.minY + 0.01 || b.maxY <= a.minY + 0.01) continue;
      if (b.minX >= a.maxX - 0.01) gaps.push(b.minX - a.maxX);
    }
  return gaps;
}

describe('slabs, rows and spacings', () => {
  test.each([1, 2, 3, 4])(
    'the microdistrict, seed %i: drawn whole, rows the gaps apart',
    (seed) => {
      // TASK-567: corner L blocks, U blocks and slabs along the avenues; groups of five-storey rows
      // turned with their court; a school and kindergartens as H or Pi plans in their own grounds.
      const g = run('superblock', seed, { variant: 1 });
      const slabs = g.buildings.filter((b) => b.role === 'slab');
      expect(slabs.length).toBeGreaterThan(20);
      expect(g.buildings.some((b) => b.rules[0]!.startsWith('L-shaped block'))).toBe(true);
      const schools = g.buildings.filter((b) => b.rules[0]!.startsWith('The school'));
      const kindergartens = g.buildings.filter((b) => b.rules[0]!.startsWith('Kindergarten'));
      expect(schools.length).toBeGreaterThanOrEqual(2);
      expect(kindergartens.length).toBeGreaterThanOrEqual(schools.length);
      // H plans have twelve corners, Pi plans eight.
      for (const b of [...schools, ...kindergartens]) expect([8, 12]).toContain(b.ring.length);
      // Rows: 18 m apart at least (fire, end to end), some of them turned off the grid.
      const rows = g.buildings.filter((b) => b.rules[0]!.startsWith('Row of'));
      expect(rows.length).toBeGreaterThan(10);
      for (let i = 0; i < rows.length; i++)
        for (const other of rows.slice(i + 1))
          expect(gap(rows[i]!.ring, other.ring)).toBeGreaterThan(18 - 0.01);
      const turned = rows.filter((b) => {
        const box = boxOf(b.ring);
        return (box.maxX - box.minX) * (box.maxY - box.minY) > 1.05 * signedArea(b.ring);
      });
      expect(turned.length).toBeGreaterThan(0);
      // At most one tall slab a housing court, in its last row.
      const tall = g.buildings.filter((b) => b.rules[1]?.startsWith('The tall slab'));
      expect(tall.length).toBeLessThanOrEqual(8);
      // The avenues: two carriageways each, their median left open.
      expect(g.network.streets.filter((s) => s.role === 'collector').length).toBeGreaterThan(8);
      expect(g.blocks.some((b) => b.use === 'none' && b.lot)).toBe(true);
    },
  );

  test.each([1, 2, 3, 4, 5])('the xiaoqu, seed %i: slabs face south, the spacings held', (seed) => {
    for (const enclosed of [1, 0]) {
      const g = run('gated', seed, {
        ...morphologyOf('gated').presets!['Chinese xiaoqu'],
        enclosed,
      });
      const homes = g.buildings.filter((b) => b.role === 'apartments').map((b) => b.ring);
      expect(homes.length).toBeGreaterThan(20);
      for (const ring of homes) {
        const box = boxOf(ring);
        expect(box.maxX - box.minX).toBeGreaterThan(box.maxY - box.minY);
      }
      // Sun: 1.0 × 18 storeys × 3 m north to south; fire: 13 m east to west.
      for (const d of northSouthGaps(homes)) expect(d).toBeGreaterThan(54 - 0.01);
      for (const d of eastWestGaps(homes)) expect(d).toBeGreaterThan(13 - 0.01);
      // Two gates an estate, a guard house at each; a clubhouse at most one an estate.
      const estates = (600 / 280) | 0;
      expect(g.buildings.filter((b) => b.role === 'gatehouse').length).toBe(2 * estates ** 2);
      expect(g.buildings.filter((b) => b.role === 'clubhouse').length).toBeLessThanOrEqual(
        estates ** 2,
      );
    }
  });

  test('the enclosed xiaoqu plants the ground of each estate', () => {
    const g = run('gated', 1, morphologyOf('gated').presets!['Chinese xiaoqu']);
    // TASK-561's courtyard form: the yards inside the ring planted, each estate's among them.
    const planted = new Set(
      g.greenery.filter((x) => x.form === 'courtyard' && x.ring).map((x) => x.block),
    );
    expect(planted.size).toBeGreaterThanOrEqual(4);
  });

  test('the estate road loops inside the arterials and leaves by two gates', () => {
    const g = run('gated', 4, morphologyOf('gated').presets!['Chinese xiaoqu'], 400);
    expect(g.network.streets.filter((s) => s.role === 'alley').length).toBe(4);
    expect(g.network.streets.filter((s) => s.role === 'arterial').length).toBe(4);
  });

  test('condominium towers stand 30 m apart', () => {
    const condo = run('gated', 2, morphologyOf('gated').presets!['Singapore condominium']);
    const towers = condo.buildings.filter((b) => b.role === 'apartments').map((b) => b.ring);
    expect(towers.length).toBeGreaterThan(8);
    for (const d of [...northSouthGaps(towers), ...eastWestGaps(towers)])
      expect(d).toBeGreaterThan(30 - 0.01);
  });

  test.each([1, 2])(
    'the HDB precinct, seed %i: blocks along the streets, a car park each, access roads differ',
    (seed) => {
      const g = run('gated', seed, {}, 800);
      expect(g.buildings.filter((b) => b.role === 'gatehouse')).toEqual([]);
      // 800 m at 200 m: sixteen precincts, a multi-storey car park each.
      expect(g.buildings.filter((b) => b.role === 'garage').length).toBe(16);
      const along = g.buildings.filter((b) => b.rules[0]!.includes('along the street'));
      expect(along.length).toBeGreaterThan(60);
      expect(along.filter((b) => b.attached).length).toBeGreaterThan(10);
      // Homes 18 m apart at least; the low buildings 10 m from everything.
      const homes = g.buildings.filter((b) => b.role === 'apartments');
      for (let i = 0; i < homes.length; i++)
        for (const other of homes.slice(i + 1))
          if (homes[i]!.plot === other.plot && !(homes[i]!.attached && other.attached))
            expect(gap(homes[i]!.ring, other.ring)).toBeGreaterThan(18 - 0.01);
      // The neighbourhood centres: a hawker centre and a community club, low and broad.
      expect(g.buildings.some((b) => b.rules[0]!.startsWith('Hawker centre'))).toBe(true);
      expect(g.buildings.some((b) => b.rules[0]!.startsWith('Community club'))).toBe(true);
      expect(g.buildings.some((b) => b.rules[0]!.startsWith('Precinct pavilion'))).toBe(true);
      // Access roads of more than one form: dead ends (a spur) as well as loops.
      const ends = new Map<number, number>();
      for (const st of g.network.streets.filter((x) => x.role === 'alley'))
        for (const n of [st.nodes[0]!, st.nodes.at(-1)!]) ends.set(n, (ends.get(n) ?? 0) + 1);
      const degree = new Map<number, number>();
      for (const st of g.network.streets)
        st.nodes.forEach((n, k) =>
          degree.set(n, (degree.get(n) ?? 0) + (k === 0 || k === st.nodes.length - 1 ? 1 : 2)),
        );
      expect([...ends.keys()].some((n) => degree.get(n) === 1)).toBe(true);
      // Corridors of two carriageways 10 m apart (Punggol's, Sengkang's), slip roads bowed into
      // the corners where they cross.
      expect(
        g.network.streets.filter((s) => s.role === 'collector' && s.nodes.length === 3).length,
      ).toBe(4);
      expect(g.network.streets.some((s) => s.role === 'local')).toBe(true);
    },
  );
});
