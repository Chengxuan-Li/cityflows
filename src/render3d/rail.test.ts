import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { Ray, Vector3, type Mesh } from 'three';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import { cityHeights, railEnvelope, railPortalGroups, terrainCutting } from './heights';
import { buildTunnels, tunnel } from './tunnels';
import { groundMesh, openGround } from './terrain';
import { pointInPolygon } from '../geo/polyline';
import { buildRail, pickRail3D } from './rail';
import { railGrade, railHeightAt, railHeights, type RailGraph } from '../network/rail';
import { headingAtDistance, nearestOnPolyline, pointAtDistance } from '../geo/polyline';
import type { RailNode, RailTrack } from '../schema/rail';
import { cityGrades } from '../render/grades';

type Track = RailGraph['tracks'][number];

function bridge() {
  const { city, node, road } = buildCity('Bridge rail', 1);
  road(node(-100, 30), node(100, 30));
  city.rail = {
    nodes: {
      'rn:1': { id: 'rn:1', pos: { x: -200, y: 0 }, kind: 'plain', layer: 0 },
      'rn:2': { id: 'rn:2', pos: { x: 200, y: 0 }, kind: 'plain', layer: 0 },
    },
    tracks: {
      'rt:1': {
        id: 'rt:1',
        from: 'rn:1',
        to: 'rn:2',
        // TASK-132: long enough for 4% ramps from both ground ends to reach the 5 m deck.
        line: [
          { x: -200, y: 0 },
          { x: 200, y: 0 },
        ],
        kind: 'rail',
        layer: 1,
        bridge: true,
      },
    },
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  return { city, compiled: result.compiled };
}
test('T62 a two-vertex bridge has a raised deck and ground endpoints', () => {
  const { city, compiled } = bridge();
  const rail = buildRail(compiled, city, cityHeights(compiled, city));
  const p = (rail.group.children[0] as Mesh).geometry.getAttribute('position');
  const heights = Array.from({ length: p.count }, (_, i) => p.getY(i));
  expect(Math.max(...heights)).toBeGreaterThan(5);
  expect(Math.min(...heights)).toBeCloseTo(0.06, 3);
});
test('T62 bridge approach picking uses the same endpoint height as its mesh', () => {
  const { compiled } = bridge();
  const { roadGrades, nodeGrades } = cityGrades(compiled);
  expect(
    pickRail3D(
      compiled,
      railHeights(compiled, roadGrades, nodeGrades),
      { x: -200, y: 0 },
      (p, heightM) => ({
        x: p.x,
        y: heightM * 100,
      }),
    ),
  ).toEqual({ kind: 'track', track: 0 });
});

// TASK-260: two parallel tracks, 4.5 m apart, over a road at x = 0: a bridge from x = -30 to 30,
// raised ground track on either side, the east side ending 30 m on (a map edge) while still up.
function parallelBridge(layers: [number, number]) {
  const { city, node, road } = buildCity('Parallel bridge', 1);
  road(node(0, -60), node(0, 60));
  const nodes: Record<string, RailNode> = {},
    tracks: Record<string, RailTrack> = {};
  for (const [k, y] of [0, 4.5].entries()) {
    const xs = [-250, -30, 30, 60];
    xs.forEach((x, i) => {
      const id = `rn:${k * 4 + i + 1}`;
      nodes[id] = { id, pos: { x, y }, kind: 'plain', layer: 0 };
    });
    for (let i = 0; i < 3; i++) {
      const id = `rt:${k * 3 + i + 1}`;
      tracks[id] = {
        id,
        from: `rn:${k * 4 + i + 1}`,
        to: `rn:${k * 4 + i + 2}`,
        line: [
          { x: xs[i]!, y },
          { x: xs[i + 1]!, y },
        ],
        kind: 'rail',
        layer: i === 1 ? layers[k]! : 0,
        ...(i === 1 ? { bridge: true } : {}),
      };
    }
  }
  city.rail = { nodes, tracks, platforms: {} };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const rail = buildRail(compiled, city, cityHeights(compiled, city));
  const solid = rail.group.getObjectByName('rail-structures') as Mesh;
  const p = solid.geometry.getAttribute('position');
  const triangles = Array.from({ length: p.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(p, t * 3 + k)),
  );
  const at = (track: string, x: number) => {
    const t = compiled.rail!.tracks.find((t) => t.id === track)!;
    return railHeightAt(rail.heights!, t, Math.abs(x - t.line[0]!.x));
  };
  return { triangles, at, rail };
}
/** The highest solid surface over (x, y): its height, or -Infinity. */
function solidTop(triangles: Vector3[][], x: number, y: number) {
  const ray = new Ray(new Vector3(x, 100, y), new Vector3(0, -1, 0)),
    hit = new Vector3();
  let top = -Infinity;
  for (const [a, b, c] of triangles)
    if (ray.intersectTriangle(a!, b!, c!, false, hit)) top = Math.max(top, hit.y);
  return top;
}

test('TASK-260 a bridge over tracks at different heights is one deck that covers no bed', () => {
  // The western track crosses the road at layer 1 (5.7 m), its neighbour at layer 2 (10 m).
  const { triangles, at } = parallelBridge([1, 2]);
  for (let x = -26; x <= 26; x += 1.3)
    for (const [track, y] of [
      ['rt:2', 0],
      ['rt:5', 4.5],
    ] as const)
      for (const dy of [-1, 0, 1]) {
        // The deck meets each bed at that track's rail top, under the paint 6 cm above it.
        const top = solidTop(triangles, x, y + dy);
        expect(top).toBeLessThanOrEqual(at(track, x) + 0.001);
        expect(top).toBeGreaterThan(at(track, x) - 0.05);
      }
  // One deck: no parapet stands between the two tracks.
  expect(solidTop(triangles, 10, 2.25)).toBeLessThan(at('rt:5', 10));
});

/** Rail sections between nodes, `extra` per section, over a road across x = 0. */
function railway(
  nodes: Record<string, [number, number, RailNode['kind']?]>,
  sections: [string, string, Partial<RailTrack>?][],
  underpass: 'road' | 'walk' | 'shared' = 'road',
) {
  const { city, node, road } = buildCity('Rail', 1);
  if (underpass === 'road') road(node(0, -60), node(0, 60));
  else {
    if (underpass === 'shared') road(node(-35, 0, 1), node(35, 0, 1));
    const provenance = { source: 'authored' } as const;
    const a = { x: 0, y: -60 },
      b = { x: 0, y: 60 };
    city.walk = {
      nodes: {
        'wn:1': { id: 'wn:1', pos: a, layer: 0, provenance },
        'wn:2': { id: 'wn:2', pos: b, layer: 0, provenance },
      },
      links: {
        'wl:1': {
          id: 'wl:1',
          from: 'wn:1',
          to: 'wn:2',
          kind: 'footway',
          widthM: 2,
          line: [a, b],
          provenance,
        },
      },
    };
  }
  city.rail = {
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([id, [x, y, kind]]) => [
        id,
        { id, pos: { x, y }, kind: kind ?? 'plain', layer: 0 },
      ]),
    ),
    tracks: Object.fromEntries(
      sections.map(([from, to, extra], i) => {
        const id = `rt:${i + 1}`;
        const line = [from, to].map((n) => ({ x: nodes[n]![0], y: nodes[n]![1] }));
        return [id, { id, from, to, line, kind: 'rail', layer: 0, ...extra } satisfies RailTrack];
      }),
    ),
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const rail = buildRail(compiled, city, cityHeights(compiled, city));
  const p = (rail.group.getObjectByName('rail-structures') as Mesh).geometry.getAttribute(
    'position',
  );
  const triangles = Array.from({ length: p.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(p, t * 3 + k)),
  );
  const track = (id: string) => compiled.rail!.tracks.find((t) => t.id === id)!;
  const at = (id: string, x: number) =>
    railHeightAt(rail.heights!, track(id), nearestOnPolyline(track(id).line, { x, y: 0 }).along);
  return {
    triangles,
    track,
    at,
    heightOf: (t: Track, s: number) => railHeightAt(rail.heights!, t, s),
  };
}

test.each([
  ['road', 4.5],
  ['walk', 2.64],
] as const)('TASK-291 a low bridge leaves headroom across the %s surface', (underpass, min) => {
  const { triangles } = railway(
    { 'rn:1': [-35, 0], 'rn:2': [35, 0] },
    [['rn:1', 'rn:2', { bridge: true, layer: 1 }]],
    underpass,
  );
  // The deck is 1 m thick. Sample through the passage, including near the edges of the
  // pavement, under the bed and under the overhang (inside the parapets).
  for (const x of underpass === 'road' ? [-1.45, 0, 1.45] : [-0.95, 0, 0.95])
    for (const y of [-2, 0, 2]) expect(solidTop(triangles, x, y) - 1).toBeGreaterThanOrEqual(min);
});

/** Two parallel tracks `spacing` apart at 35 degrees to the cells, over the road at x = 0 on
 * bridges 80 m long, the north one a layer higher, raised ground track either side; the solid top
 * across the gap between their beds, sampled every 5 cm at stations `along` the tracks. */
function gapProfiles(spacing: number, along: number[]) {
  const u = { x: Math.cos(0.61), y: Math.sin(0.61) },
    v = { x: -u.y, y: u.x };
  const at = (s: number, d: number): [number, number] => [u.x * s + v.x * d, u.y * s + v.y * d];
  const { triangles, track, heightOf } = railway(
    {
      'rn:1': at(-250, 0),
      'rn:2': at(-40, 0),
      'rn:3': at(40, 0),
      'rn:4': at(250, 0),
      'rn:5': at(-250, spacing),
      'rn:6': at(-40, spacing),
      'rn:7': at(40, spacing),
      'rn:8': at(250, spacing),
    },
    [
      ['rn:1', 'rn:2'],
      ['rn:2', 'rn:3', { bridge: true, layer: 1 }],
      ['rn:3', 'rn:4'],
      ['rn:5', 'rn:6'],
      ['rn:6', 'rn:7', { bridge: true, layer: 2 }],
      ['rn:7', 'rn:8'],
    ],
  );
  const height = (id: string, s: number) => {
    const t = track(id);
    return heightOf(t, nearestOnPolyline(t.line, { x: at(s, 0)[0], y: at(s, 0)[1] }).along);
  };
  const half = 1.35,
    gap = spacing - 2 * half;
  return along.map((s) => {
    const low = height(s < -40 ? 'rt:1' : s > 40 ? 'rt:3' : 'rt:2', s),
      high = height(s < -40 ? 'rt:4' : s > 40 ? 'rt:6' : 'rt:5', s);
    const tops: number[] = [];
    for (let d = half + 0.05; d < half + gap - 0.01; d += 0.05)
      tops.push(solidTop(triangles, ...at(s, d)));
    return { low, high, gap, tops };
  });
}

test('the sheet between beds at different heights is a plane across the gap, not a sawtooth', () => {
  // Munich's viaduct over Landsberger Straße: two pairs of tracks side by side on one deck and
  // embankment, one pair 2 to 3 m above the other, at an angle to the 2 m and 4 m cells. An
  // inverse-square blend across the gap was flat at each bed and steep between, and stepped where
  // the far bed came into the sheet's 5 m reach; the cells sampled it as tilted triangles
  // alternating along the gap, dark in the sun.
  const stations = Array.from({ length: 50 }, (_, i) => -30 + i * 1.23);
  for (const { low, high, gap, tops } of gapProfiles(4.5, stations)) {
    expect(high - low).toBeGreaterThan(1);
    tops.forEach((top, i) =>
      expect(Math.abs(top - (low + ((i + 1) * 0.05 * (high - low)) / gap))).toBeLessThan(0.05),
    );
  }
  // A wider gap, on the decks and the embankments beyond them: across it the top may curve, but
  // it is the same curve at every station, not tilted triangles alternating along the tracks.
  for (const along of [stations, stations.map((s) => s + 80)]) {
    const residuals = gapProfiles(7, along).map(({ low, high, gap, tops }) =>
      tops.map((top, i) => top - (low + ((i + 1) * 0.05 * (high - low)) / gap)),
    );
    let worst = 0;
    for (let i = 0; i < residuals[0]!.length; i++) {
      const across = residuals.map((r) => r[i]!);
      worst = Math.max(worst, Math.max(...across) - Math.min(...across));
    }
    expect(worst).toBeLessThan(0.1);
  }
});

test('TASK-291 a tram keeps the height of the street sharing its deck', () => {
  const { at } = railway(
    { 'rn:1': [-35, 0], 'rn:2': [35, 0] },
    [['rn:1', 'rn:2', { bridge: true, layer: 1, kind: 'tram', form: 'embedded' }]],
    'shared',
  );
  // The original 6% approaches reach 2.04 m at the two stations beside the midpoint.
  expect(at('rt:1', 0)).toBeCloseTo(2.04, 3);
});

test('TASK-291 a pier footing stays out of the lower road', () => {
  const { triangles } = railway({ 'rn:1': [-30, 0], 'rn:2': [30, 0] }, [
    ['rn:1', 'rn:2', { bridge: true, layer: 1 }],
  ]);
  // The regular 20 m pier spacing would place a pier at (0, 0).
  const alongRoad = new Ray(new Vector3(0, 1, -8), new Vector3(0, 0, 1));
  expect(
    triangles.some(([a, b, c]) => alongRoad.intersectTriangle(a!, b!, c!, false, new Vector3())),
  ).toBe(false);
});

test('TASK-291 the approach to a fixed tunnel keeps its gradient', () => {
  const { track, heightOf } = railway(
    { 'rn:1': [-35, 0], 'rn:2': [35, 0], 'rn:3': [50, 0], 'rn:4': [150, 0] },
    [
      ['rn:1', 'rn:2', { bridge: true, layer: 1 }],
      ['rn:2', 'rn:3'],
      ['rn:3', 'rn:4', { tunnel: true, layer: -1 }],
    ],
  );
  const approach = track('rt:2');
  for (let s = 0; s < approach.lengthM; s++)
    expect(Math.abs(heightOf(approach, s + 1) - heightOf(approach, s))).toBeLessThan(0.040001);
});

test('TASK-280 a deck over a switch carries both tracks while they share a bed', () => {
  // A switch at x = -40 onto a bridge over the road: `rt:2` straight on, `rt:3` off at 3 degrees to
  // a ground switch at x = 60 that holds it low. On main the deck took the lower bed and the
  // straight track floated above it.
  const { triangles, track, heightOf } = railway(
    {
      'rn:1': [-300, 0],
      'rn:2': [-40, 0, 'switch'],
      'rn:3': [60, 0],
      'rn:4': [400, 0],
      'rn:5': [40, 4.2],
      'rn:6': [60, 5.25, 'switch'],
      'rn:7': [200, 12],
      'rn:8': [200, 22],
    },
    [
      ['rn:1', 'rn:2'],
      ['rn:2', 'rn:3', { bridge: true, layer: 1 }],
      ['rn:2', 'rn:5', { bridge: true, layer: 1 }],
      ['rn:3', 'rn:4'],
      ['rn:5', 'rn:6'],
      ['rn:6', 'rn:7'],
      ['rn:6', 'rn:8'],
    ],
  );
  let checked = 0;
  for (const id of ['rt:2', 'rt:3']) {
    const t = track(id);
    for (let s = 2; s < 58; s += 1.5) {
      const p = pointAtDistance(t.line, t.cumulative, s),
        heading = headingAtDistance(t.line, t.cumulative, s),
        h = heightOf(t, s);
      for (const off of [-1, 0, 1]) {
        // Under the 6 cm paint, and no more than its depth below the rail top.
        const top = solidTop(
          triangles,
          p.x - Math.sin(heading) * off,
          p.y + Math.cos(heading) * off,
        );
        expect(top).toBeLessThan(h + 0.06);
        expect(top).toBeGreaterThan(h - 0.06);
        checked++;
      }
    }
  }
  expect(checked).toBeGreaterThan(200);
});

test('TASK-280 an embankment beside track at grade ends in a retaining wall, not a slope over it', () => {
  // The ramp onto the bridge (y = 0) rises beside a ground track 4.5 m off (y = 4.5) that stays at
  // grade where it crosses the road; on main the ramp's slope lay over its bed.
  const { triangles, at } = railway(
    {
      'rn:1': [-250, 0],
      'rn:2': [-30, 0],
      'rn:3': [30, 0],
      'rn:4': [60, 0],
      'rn:5': [-250, 4.5],
      'rn:6': [60, 4.5],
    },
    [
      ['rn:1', 'rn:2'],
      ['rn:2', 'rn:3', { bridge: true, layer: 1 }],
      ['rn:3', 'rn:4'],
      ['rn:5', 'rn:6'],
    ],
  );
  expect(at('rt:1', -40)).toBeGreaterThan(5);
  for (let x = -200; x <= 55; x += 2.5) {
    // The deck and the embankment stand beside it: over the bed, nothing above the paint.
    for (const dy of [-1, 0, 1]) expect(solidTop(triangles, x, 4.5 + dy)).toBeLessThan(0.06);
  }
});

test('TASK-260 raised track side by side is one embankment, closed by a wall where it ends', () => {
  const { triangles, at, rail } = parallelBridge([1, 1]);
  // Between the tracks the embankment's top, not two slopes meeting below it.
  for (const x of [35, 45, 55, -60, -120])
    expect(solidTop(triangles, x, 2.25)).toBeCloseTo(at(x > 0 ? 'rt:3' : 'rt:1', x), 2);
  // Seen from beyond the east end (x = 60, 4.5 m up), the end is a wall at the end, on each track
  // and between them, not the open ends of each track's slopes.
  const end = at('rt:3', 60);
  expect(end).toBeGreaterThan(4);
  for (const y of [0, 2.25, 4.5]) {
    const ray = new Ray(new Vector3(80, end / 2, y), new Vector3(-1, 0, 0)),
      hit = new Vector3();
    let first = -Infinity;
    for (const [a, b, c] of triangles)
      if (ray.intersectTriangle(a!, b!, c!, false, hit)) first = Math.max(first, hit.x);
    expect(first).toBeGreaterThan(59);
  }
  expect(rail.structures).toMatchObject({ decks: 1, embankments: 2 });
});

test('TASK-509 a shallow cutting slopes as the ground where it has room, a deep one and one beside a building stand on retaining walls', () => {
  // Track descends west to east into a tunnel at x = 0; a building stands north of the cutting
  // (y > 0), open ground lies south of it.
  const { city } = buildCity('Cutting', 1);
  const building = [
    { x: -90, y: 6 },
    { x: -20, y: 6 },
    { x: -20, y: 30 },
    { x: -90, y: 30 },
    { x: -90, y: 6 },
  ];
  city.context = { features: [{ kind: 'area', class: 'building', rings: [building] }] };
  city.rail = {
    nodes: {
      'rn:1': { id: 'rn:1', pos: { x: -300, y: 0 }, kind: 'plain', layer: 0 },
      'rn:2': { id: 'rn:2', pos: { x: 0, y: 0 }, kind: 'plain', layer: 0 },
      'rn:3': { id: 'rn:3', pos: { x: 150, y: 0 }, kind: 'plain', layer: 0 },
    },
    tracks: {
      'rt:1': {
        id: 'rt:1',
        from: 'rn:1',
        to: 'rn:2',
        line: [
          { x: -300, y: 0 },
          { x: 0, y: 0 },
        ],
        kind: 'rail',
        layer: 0,
      },
      'rt:2': {
        id: 'rt:2',
        from: 'rn:2',
        to: 'rn:3',
        line: [
          { x: 0, y: 0 },
          { x: 150, y: 0 },
        ],
        kind: 'rail',
        layer: -1,
        tunnel: true,
      },
    },
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const rail = buildRail(compiled, city, cityHeights(compiled, city));
  const p = (rail.group.getObjectByName('rail-structures') as Mesh).geometry.getAttribute(
    'position',
  );
  const triangles = Array.from({ length: p.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(p, t * 3 + k)),
  );
  const e = rail.earthworks!.getAttribute('position');
  const earth = Array.from({ length: e.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(e, t * 3 + k)),
  );
  const t = compiled.rail!.tracks.find((t) => t.id === 'rt:1')!;
  // The cutting's side stands 1.5 m beyond the 2.7 m bed.
  const edge = 1.35 + 1.5;
  for (const x of [-70, -50, -30]) {
    const depth = -railHeightAt(rail.heights!, t, x + 300);
    expect(depth).toBeGreaterThan(2);
    // Deeper than 2 m: a wall either side, and nothing beyond it.
    expect(solidTop(triangles, x, edge - 0.5)).toBeCloseTo(-depth, 1);
    for (const y of [-edge - 1, edge + 1]) {
      expect(solidTop(triangles, x, y)).toBe(-Infinity);
      expect(solidTop(earth, x, y)).toBe(-Infinity);
    }
  }
  for (const x of [-135, -125, -115]) {
    const depth = -railHeightAt(rail.heights!, t, x + 300);
    expect(depth).toBeGreaterThan(0.3);
    expect(depth).toBeLessThan(2);
    // Shallow, with room either side: a slope at 1:1.5 from the floor to the ground, in the
    // earthworks (the ground's cover colours them), not the structures.
    const out = 1.5 * depth;
    for (const y of [-edge - out / 2, edge + out / 2]) {
      expect(solidTop(earth, x, y)).toBeCloseTo(-depth / 2, 0);
      expect(solidTop(triangles, x, y)).toBe(-Infinity);
    }
  }
  expect(rail.structures).toMatchObject({
    cuttingSlopes: expect.any(Number),
    cuttingWalls: expect.any(Number),
  });
  expect(rail.structures!.cuttingSlopes).toBeGreaterThan(0);
  expect(rail.structures!.cuttingWalls).toBeGreaterThan(0);
  // The flat ground leaves the cutting and its slope open, so no tree stands in them.
  expect(rail.opensGround).toBe(true);
  expect([0, -2, 2].map((y) => rail.inCutting({ x: -50, y }))).toEqual([true, true, true]);
  expect([-4, 4].map((y) => rail.inCutting({ x: -50, y }))).toEqual([false, false]);
  expect([-4, 4].map((y) => rail.inCutting({ x: -125, y }))).toEqual([true, true]);
  expect(rail.inCutting({ x: -50, y: -40 })).toBe(false);
});

/** Ground track from x = -400 descending east to a tunnel's portal at x = 0, the tunnel on to
 * x = 300, on terrain `ground` (metres over a 10 m grid) or on flat ground. */
function portalCity(ground?: (x: number, y: number) => number, offsets = [0]) {
  const { city } = buildCity('Portal', 1);
  if (ground) {
    const cols = 101,
      rows = 41,
      bytes = Buffer.alloc(cols * rows * 2);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        bytes.writeInt16LE(
          Math.round(ground(-500 + c * 10, -200 + r * 10) * 10),
          (r * cols + c) * 2,
        );
    city.terrain = {
      source: 'Test elevations',
      originM: { x: -500, y: -200 },
      cellM: 10,
      cols,
      rows,
      baseM: 100,
      heights: bytes.toString('base64'),
    };
  }
  const node = (id: string, x: number, y = 0): RailNode => ({
    id,
    pos: { x, y },
    kind: 'plain',
    layer: 0,
  });
  const track = (id: string, from: RailNode, to: RailNode, tunnel = false): RailTrack => ({
    id,
    from: from.id,
    to: to.id,
    line: [from.pos, to.pos],
    kind: 'rail',
    layer: tunnel ? -1 : 0,
    ...(tunnel && { tunnel }),
  });
  city.rail = { nodes: {}, tracks: {}, platforms: {} };
  offsets.forEach((y, i) => {
    const [a, b, c] = [1, 2, 3].map((k, j) => node(`rn:${3 * i + k}`, [-400, 0, 300][j]!, y)) as [
      RailNode,
      RailNode,
      RailNode,
    ];
    for (const n of [a, b, c]) city.rail!.nodes[n.id] = n;
    city.rail!.tracks[`rt:${2 * i + 1}`] = track(`rt:${2 * i + 1}`, a, b);
    city.rail!.tracks[`rt:${2 * i + 2}`] = track(`rt:${2 * i + 2}`, b, c, true);
  });
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const heights = cityHeights(compiled, city);
  const { roadGrades, nodeGrades } = cityGrades(compiled);
  return {
    compiled,
    heights,
    rail: buildRail(compiled, city, heights),
    network: railHeights(compiled, roadGrades, nodeGrades),
    approach: compiled.rail!.tracks.find((t) => t.id === 'rt:1')!,
  };
}

/** A hillside rising 6% east to a portal at x = 0, 12 m up, and 50% over the tunnel; `cut`, the
 * terrain model holds the railway's cutting (floor 0 m, 10 m wide, sides 1:1) up to 10 m short. */
const hill = (cut: boolean) => (x: number, y: number) => {
  const natural = x > 0 ? Math.min(40, 12 + 0.5 * x) : Math.max(0, (x + 200) * 0.06);
  return cut && x <= -10 ? Math.min(natural, Math.max(0, Math.abs(y) - 5)) : natural;
};

test('TASK-509 on terrain holding the cutting, the bed lies on its floor and the ground is open', () => {
  const { heights, rail, network, approach } = portalCity(hill(true));
  // Heights over the grid's base, 100 m.
  const g = (x: number) => heights.terrain.groundAt(x, 0) - 100;
  const z = (x: number) => g(x) + railHeightAt(rail.heights!, approach, x + 400);
  // The network's ramp, 7 m under the model at the portal, would bury the bed under the model's
  // floor 3 m deep at x = -100; it lies bedM under it.
  expect(g(-100) + railHeightAt(network, approach, 300)).toBeLessThan(-2.5);
  for (const x of [-150, -100, -50, -20]) expect(z(x)).toBeCloseTo(-terrainCutting.bedM, 1);
  // The portal stands in the hillside 12 m up; the bed runs on into it at no more than 4%, with
  // the mouth's full height under the hillside.
  expect(z(0)).toBeLessThan(z(-20) + 0.04 * 20 + 0.01);
  expect(g(0) - z(0)).toBeGreaterThan(7);
  // On to where the ramp ends, the ground is cut open over the cutting, and the cutting's floor,
  // slopes and walls fill it; the ground made after (terrain.ts `openGround`) leaves it out.
  const inside = (p: { x: number; y: number }) =>
    rail.openedGround.some((ring) => pointInPolygon(p, [...ring, ring[0]!]));
  expect([-150, -50, -2].map((x) => inside({ x, y: 0 }))).toEqual([true, true, true]);
  expect(inside({ x: -250, y: 0 })).toBe(false);
  expect(rail.inCutting({ x: -50, y: 0 })).toBe(true);
  // Each opened outline cuts the ground, wherever it comes in the list (this one across the
  // hillside's grade break).
  const far = [
    { x: -20, y: 90 },
    { x: 25, y: 90 },
    { x: 25, y: 130 },
  ];
  openGround(heights.terrain, [far, ...rail.openedGround]);
  const p = groundMesh(heights.terrain, { minX: -500, minY: -200, maxX: 500, maxY: 200 })
    .toNonIndexed()
    .getAttribute('position');
  const covered = (x: number, y: number) =>
    Array.from({ length: p.count / 3 }, (_, t) =>
      [0, 1, 2].map((k) => ({ x: p.getX(t * 3 + k), y: p.getZ(t * 3 + k) })),
    ).some((triangle) => pointInPolygon({ x, y }, [...triangle, triangle[0]!]));
  expect([
    covered(-50, 0),
    covered(-2, 0),
    covered(15, 100),
    covered(-250, 0),
    covered(-50, 30),
  ]).toEqual([false, false, false, true, true]);
});

test('TASK-509 on terrain without the cutting, and on flat ground, the network depth stands', () => {
  // A coarse model (GLO-30) holds no cutting: the ramp's depth is the network's, but where the
  // bore's mouth needs the ground over the trains and the overhead line (`railEnvelope`).
  const coarse = portalCity(hill(false));
  const fitted = coarse.rail.heights!.profiles[coarse.approach.idx]!,
    network = coarse.network.profiles[coarse.approach.idx]!;
  const bore = -railEnvelope.topM - railEnvelope.coverM;
  const clearM = (network.at(-1)! - bore) / railGrade.maxGrade('rail');
  fitted.forEach((h, k) => {
    const s = (k * coarse.approach.lengthM) / (fitted.length - 1);
    if (s < coarse.approach.lengthM - clearM - 2) expect(h).toBeCloseTo(network[k]!, 9);
    else expect(h).toBeLessThanOrEqual(network[k]! + 1e-9);
  });
  expect(fitted.at(-1)).toBeCloseTo(bore, 6);
  expect(coarse.rail.openedGround.length).toBeGreaterThan(0);
  // Without terrain the heights are the network's and the flat ground's stencil opens the cutting.
  const flat = portalCity();
  expect(flat.rail.heights!.profiles).toEqual(flat.network.profiles);
  expect(flat.rail.openedGround).toEqual([]);
  expect(flat.rail.opensGround).toBe(true);
});

test("a double track's portals are one mouth, clear of the trains and the overhead line", () => {
  const { compiled, heights, rail } = portalCity(undefined, [0, 4.5]);
  const groups = railPortalGroups(compiled.rail!, rail.heights!, tunnel.mouthM);
  // One at either end of the bore, each across both tracks and their envelope beside them.
  expect(groups.map((g) => g.members.length)).toEqual([2, 2]);
  for (const g of groups) expect(g.half).toBeGreaterThanOrEqual(4.5 / 2 + railEnvelope.halfM);
  const tunnels = buildTunnels(compiled, heights, rail.heights);
  // One mouth, at x = 0: the bore's far end, with no track beyond it, has none.
  expect(tunnels.counts.railMouths).toBe(1);
  const p = (tunnels.group.getObjectByName('tunnel-mouths') as Mesh).geometry.getAttribute(
    'position',
  );
  const near = Array.from({ length: p.count }, (_, i) =>
    new Vector3().fromBufferAttribute(p, i),
  ).filter((v) => v.x > 0 && v.x < 3);
  // Across both tracks' envelope, and up to the ground's cover over the 7 m deep bore.
  expect(Math.min(...near.map((v) => v.z))).toBeLessThanOrEqual(-railEnvelope.halfM);
  expect(Math.max(...near.map((v) => v.z))).toBeGreaterThanOrEqual(4.5 + railEnvelope.halfM);
  const rail0 =
    heights.terrain.groundAt(1, 0) + railHeightAt(rail.heights!, compiled.rail!.tracks[1]!, 1);
  expect(Math.max(...near.map((v) => v.y))).toBeCloseTo(
    Math.min(rail0 + railEnvelope.topM, heights.terrain.groundAt(1, 0) - railEnvelope.coverM),
    0,
  );
});

/** Two ground tracks `gap` m apart (centre to centre), north one's portal `shift` m further
 * west, each descending east into its tunnel, on flat ground; `building`, a building between
 * them from x = -100 to -60. */
function besideCuttings(gap: number, shift: number, building = false) {
  const { city } = buildCity('Beside', 1);
  if (building) {
    const ring = [
      { x: -100, y: gap / 2 - 2 },
      { x: -60, y: gap / 2 - 2 },
      { x: -60, y: gap / 2 + 2 },
      { x: -100, y: gap / 2 + 2 },
      { x: -100, y: gap / 2 - 2 },
    ];
    city.context = { features: [{ kind: 'area', class: 'building', rings: [ring] }] };
  }
  const node = (id: string, x: number, y: number): RailNode => ({
    id,
    pos: { x, y },
    kind: 'plain',
    layer: 0,
  });
  const track = (id: string, from: RailNode, to: RailNode, tunnel = false): RailTrack => ({
    id,
    from: from.id,
    to: to.id,
    line: [from.pos, to.pos],
    kind: 'rail',
    layer: tunnel ? -1 : 0,
    ...(tunnel && { tunnel }),
  });
  const nodes = [
    node('rn:1', -400, 0),
    node('rn:2', 0, 0),
    node('rn:3', 300, 0),
    node('rn:4', -400, gap),
    node('rn:5', -shift, gap),
    node('rn:6', 300, gap),
  ];
  const [a, b, c, d, e, f] = nodes as [RailNode, RailNode, RailNode, RailNode, RailNode, RailNode];
  city.rail = {
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    tracks: Object.fromEntries(
      [
        track('rt:1', a, b),
        track('rt:2', b, c, true),
        track('rt:3', d, e),
        track('rt:4', e, f, true),
      ].map((t) => [t.id, t]),
    ),
    platforms: {},
  };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const rail = buildRail(compiled, city, cityHeights(compiled, city));
  const p = (rail.group.getObjectByName('rail-structures') as Mesh).geometry.getAttribute(
    'position',
  );
  const triangles = Array.from({ length: p.count / 3 }, (_, t) =>
    [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(p, t * 3 + k)),
  );
  const at = (id: string, x: number) => {
    const t = compiled.rail!.tracks.find((t) => t.id === id)!;
    return railHeightAt(rail.heights!, t, x + 400);
  };
  return { rail, triangles, at };
}

test('close, nearly parallel cuttings at different depths share one floor, straight across the gap', () => {
  // 14 m apart, 8.3 m between the cuttings' outlines: past the 8 m their closing joins, within
  // the pair rule's 25 m between beds. The northern track runs 1.2 m deeper (30 m further at 4%).
  const { rail, triangles, at } = besideCuttings(14, 30);
  for (const x of [-120, -80, -60]) {
    const south = at('rt:1', x),
      north = at('rt:3', x);
    expect(south - north).toBeGreaterThan(1);
    // No ridge of ground between them: the floor at the middle lies midway between the beds.
    expect(solidTop(triangles, x, 7)).toBeCloseTo((south + north) / 2 - 0.02, 1);
    expect(solidTop(triangles, x, 3.5)).toBeCloseTo(south + (north - south) * 0.25, 0);
    expect(rail.inCutting({ x, y: 7 })).toBe(true);
  }
  // 24 m apart (21.3 m between beds) one floor still; 30 m apart, the ground between stays.
  const wide = besideCuttings(24, 30);
  expect(wide.rail.inCutting({ x: -80, y: 12 })).toBe(true);
  const apart = besideCuttings(30, 30);
  for (const x of [-120, -80, -60]) {
    expect(solidTop(apart.triangles, x, 15)).toBe(-Infinity);
    expect(apart.rail.inCutting({ x, y: 15 })).toBe(false);
  }
  // 20 m apart (17.3 m between beds) at very different depths, steeper than 1:5 across, the
  // ground stays.
  const deep = besideCuttings(20, 100);
  expect(deep.at('rt:1', -150) - deep.at('rt:3', -150)).toBeGreaterThan(17.3 / 5);
  expect(deep.rail.inCutting({ x: -150, y: 10 })).toBe(false);
  // And at a building between them, while beyond it the floor is shared.
  const built = besideCuttings(20, 30, true);
  expect(built.rail.inCutting({ x: -80, y: 10 })).toBe(false);
  expect(built.rail.inCutting({ x: -140, y: 10 })).toBe(true);
});

/** A hash of every number the structures' meshes and the earthworks hold, and how many there are. */
const railArrays = ({ group, earthworks }: ReturnType<typeof buildRail>) => {
  const geometryOf = (name: string) => (group.getObjectByName(name) as Mesh).geometry;
  const hash = createHash('sha256');
  const counts = [geometryOf('rail-structures'), geometryOf('rail-tubes'), earthworks].map(
    (geometry) => {
      for (const name of ['position', 'color', 'normal']) {
        const values = geometry?.getAttribute(name)?.array as Float32Array | undefined;
        if (values)
          hash
            .update(name)
            .update(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
      }
      return geometry?.getAttribute('position').count ?? 0;
    },
  );
  return { counts, hash: hash.digest('hex').slice(0, 16) };
};

test('the triangles of structures and earthworks are the same to the last bit however they are collected', () => {
  // A bridge between two embankments, one of them closed by a wall; then a cutting, its slopes, and a
  // tunnel's mouth and tube, in a hillside and on flat ground.
  expect([
    railArrays(parallelBridge([1, 1]).rail),
    railArrays(portalCity(hill(false)).rail),
    railArrays(portalCity().rail),
  ]).toEqual([
    { counts: [9354, 0, 240], hash: 'c8dd9fd9c7fec432' },
    { counts: [3090, 2736, 330], hash: '0abc89a8df0338e3' },
    { counts: [3042, 2736, 228], hash: 'e4baab7025dedc1e' },
  ]);
});
