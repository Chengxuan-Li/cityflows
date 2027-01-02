import { InstancedMesh } from 'three';
import { expect, it } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import type { City } from '../schema';
import { walkGeometry } from '../render/walk-geometry';
import { buildFootbridges } from './footbridges';
import { cityHeights, heightAt, roadStation } from './heights';
import { buildRail, railElevation } from './rail';
import { walkHeight } from './walk';

// A bridge on terrain spans the line between its abutments, so over a gorge its deck stays at the
// rims instead of following the ground down into it.

type Walk = NonNullable<City['walk']>;

/** The rims rise 0.05 m per metre eastward; a gorge `depthM` deep runs north along x = 0, its
 * floor 40 m wide and its walls 20 m wide. */
const groundOf = (x: number, depthM: number) =>
  0.05 * x - depthM * Math.max(0, Math.min(1, (40 - Math.abs(x)) / 20));

function gorgeTerrain(depthM: number): NonNullable<City['terrain']> {
  const cols = 61,
    rows = 81,
    bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round(groundOf(-300 + c * 10, depthM) * 10), (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: -300, y: -300 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}

/** A street on layer 1 from x = -60 to 60 along y = 0 (raised at x = 0), at grade beyond; a footway
 * beside it on its north side and, if asked, a footbridge of its own at y = 150. The trams instead of the
 * track run so far south of the street's edge on a bridge of their layer, from x = -60 to 60 too. */
function gorgeCity(
  depthM: number | undefined,
  footbridge = false,
  byLayer?: boolean,
  trams?: { southM: number; layer: number; endM?: number }[],
) {
  const { city, node, road, street } = buildCity('Gorge bridge', 557);
  const west = node(-60, 0),
    middle = node(0, 0, 1),
    east = node(60, 0);
  street(node(-150, 0), west);
  road(west, middle).layer = 1;
  road(middle, east).layer = 1;
  street(east, node(150, 0));
  street(node(-150, 400), node(150, 400));
  const plain = compile(city);
  if (!plain.ok) throw new Error(JSON.stringify(plain.diagnostics.slice(0, 3)));
  const edge = Math.max(
    ...plain.compiled.roads.flatMap((r) => (r.grade >= 1 ? r.surface.map((p) => p.y) : [])),
  );
  const walk: Walk = { nodes: {}, links: {} };
  const way = (name: string, y: number, points: [number, number][]) =>
    points.forEach(([x, layer], i) => {
      const id = `wn:${name}${i}`;
      walk.nodes[id] = { id, pos: { x, y }, layer, provenance: { source: 'osm' } };
      if (i)
        walk.links[`wl:${name}${i}`] = {
          id: `wl:${name}${i}`,
          from: `wn:${name}${i - 1}`,
          to: id,
          line: [walk.nodes[`wn:${name}${i - 1}`]!.pos, walk.nodes[id]!.pos],
          kind: 'footway',
          layer: 1,
          widthM: 2,
          provenance: { source: 'osm' },
        };
    });
  way('beside', edge + 1.5, [
    [-60, 0],
    [0, 1],
    [60, 0],
  ]);
  if (footbridge)
    way('alone', 150, [
      [-60, 0],
      [0, 1],
      [60, 0],
    ]);
  // Over the street a footbridge from further out on the rims, and beside them a track's bridge.
  if (byLayer !== undefined) {
    way('over', 0, [
      [-100, 0],
      [0, 2],
      [100, 0],
    ]);
    // Beside the track a footway whose west end lies down in the gorge, and a path at grade across its end.
    way('rails', 83, [
      [-35, 0],
      [0, 2],
      [60, 0],
    ]);
    for (const l of Object.values(walk.links)) if (/^wl:(over|rails)/.test(l.id)) l.layer = 2;
    way('across', 60, [
      [-96, 0],
      [-95, 0],
    ]);
    walk.nodes['wn:across1']!.pos = { x: -96, y: 100 };
    Object.assign(walk.links['wl:across1']!, {
      layer: 0,
      line: [walk.nodes['wn:across0']!.pos, walk.nodes['wn:across1']!.pos],
    });
    const lines = trams
      ? trams.map(({ southM, layer, endM = 60 }) => ({ y: -edge - southM, layer, endM }))
      : [{ y: 80, layer: 2, endM: 100 }];
    const nodes = lines.flatMap(({ y, endM }, k) =>
      [-200, -endM, endM, 200].map((x, i) => ({
        ...{ id: `rn:${4 * k + i}`, pos: { x, y }, layer: 0, kind: 'plain' as const },
        provenance: { source: 'osm' as const },
      })),
    );
    const tracks = lines.flatMap(({ layer }, k) =>
      [0, 1, 2].map((i) => {
        const [from, to] = [nodes[4 * k + i]!, nodes[4 * k + i + 1]!];
        return {
          ...{ id: `rt:${3 * k + i}`, from: from.id, to: to.id, line: [from.pos, to.pos] },
          kind: trams ? ('tram' as const) : ('light_rail' as const),
          ...(i === 1 ? { bridge: true, layer } : { layer: 0 }),
          provenance: { source: 'osm' as const },
        };
      }),
    );
    city.rail = {
      nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
      tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
      platforms: {},
    };
  }
  city.walk = walk;
  if (depthM !== undefined) city.terrain = gorgeTerrain(depthM);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const source = { ...city, ...(byLayer && { spansByLayer: true }) };
  const heights = cityHeights(net, source);
  const deck = (x: number) => {
    const r = net.roads.find((r) => {
      const xs = r.reference.map((p) => p.x);
      return r.grade >= 1 && Math.min(...xs) <= x && x <= Math.max(...xs);
    })!;
    return heightAt(heights.roads[r.idx]!, roadStation(r, { x, y: 0 }));
  };
  const footway = (y: number) => (x: number) => {
    const l = net.walk.links.find((l) => {
      const xs = l.line.map((p) => p.x);
      return l.line[0]!.y === y && Math.min(...xs) <= x && x <= Math.max(...xs);
    })!;
    return walkHeight(net, heights, l)({ x, y }) - 0.14;
  };
  const rails = net.rail && buildRail(net, source, heights).heights!;
  const track = (x: number, k = 0) => {
    const t = net.rail!.tracks.find(
      ({ id, line: [a, b] }) => Math.floor(+id.slice(3) / 3) === k && a!.x <= x && x <= b!.x,
    )!;
    return railElevation(heights, rails!, t, x - t.line[0]!.x, { x, y: t.line[0]!.y });
  };
  return {
    ...{ deck, beside: footway(edge + 1.5), alone: footway(150), over: footway(0), track },
    ...{ byTrack: footway(83), net, source, heights },
  };
}

it('spans a road bridge over a gorge between its rims, its footway beside it at its height', () => {
  const { deck, beside } = gorgeCity(20);
  for (let x = -55; x <= 55; x += 5) {
    // On the line between the rims (100 + 0.05 x), the gorge open below it.
    expect(Math.abs(deck(x) - (100 + 0.05 * x))).toBeLessThan(0.5);
    expect(deck(x)).toBeGreaterThan(100 + groundOf(x, 20) - 1e-6);
    expect(Math.abs(beside(x) - deck(x))).toBeLessThan(0.5);
  }
  expect(deck(0) - (100 + groundOf(0, 20))).toBeGreaterThan(19);
});

it('spans a footbridge of its own over a gorge between its rims', () => {
  const { alone } = gorgeCity(20, true);
  for (let x = -55; x <= 55; x += 5)
    expect(Math.abs(alone(x) - (100 + 0.05 * x))).toBeLessThan(0.5);
});

it('keeps the share of the hump a shallow valley does not clear', () => {
  // Under a 2.5 m valley the deck still rises half its 5 m layer above the rims.
  const { deck } = gorgeCity(2.5);
  expect(deck(0) - 100).toBeGreaterThan(2);
  expect(deck(0) - 100).toBeLessThan(3.5);
  for (let x = -55; x <= 55; x += 5) expect(deck(x)).toBeGreaterThan(100 + groundOf(x, 2.5));
});

it('leaves a bridge over ground no lower than its abutments as it was without terrain', () => {
  const flat = gorgeCity(undefined),
    sloped = gorgeCity(0);
  for (let x = -55; x <= 55; x += 5) {
    expect(sloped.deck(x) - (100 + groundOf(x, 0))).toBeCloseTo(flat.deck(x), 1);
    expect(sloped.beside(x) - (100 + groundOf(x, 0))).toBeCloseTo(flat.beside(x), 1);
  }
});

it('spans a footbridge over a lower bridge and a track over the gorge where the source asks for it', () => {
  const line = (x: number) => 100 + 0.05 * x;
  const { deck, over, track } = gorgeCity(20, false, true);
  for (let x = -95; x <= 95; x += 5) {
    expect(Math.abs(over(x) - line(x))).toBeLessThan(5.5);
    expect(Math.abs(track(x) - line(x))).toBeLessThan(0.5);
    if (Math.abs(x) < 60) expect(Math.abs(deck(x) - line(x))).toBeLessThan(0.5);
  }
  // Its ramps are gone with the height that the gorge gives.
  expect(Math.abs(track(-105) - line(-105))).toBeLessThan(0.5);
  // As before without: the track goes down into the gorge.
  expect(gorgeCity(20, false, false).track(0)).toBeLessThan(95);
});

it('has a walk beside a track on one deck with it where the source asks for it', () => {
  const { byTrack, track, net, source, heights } = gorgeCity(20, false, true);
  for (let x = -30; x <= 55; x += 5) expect(byTrack(x)).toBeCloseTo(track(x), 2);
  // Beside the track's bed, 2.7 m wide, with no piers of its own and no railing towards the track.
  const paving = walkGeometry(net, source).filter(({ link }) => link.id.startsWith('wl:rails'));
  const across = paving.flatMap(({ polygons }) => polygons.flat().map(({ y }) => y));
  expect(Math.min(...across)).toBeCloseTo(82, 2);
  const [piers, posts] = buildFootbridges(net, source, heights)
    .group.children.filter((o) => o instanceof InstancedMesh)
    .map((mesh) =>
      Array.from({ length: mesh.count }, (_, i) => mesh.instanceMatrix.array[16 * i + 14]!).filter(
        (y) => Math.abs(y - 83) < 2,
      ),
    );
  expect(piers).toEqual([]);
  expect(posts!.length).toBeGreaterThan(0);
  expect(Math.min(...posts!)).toBeGreaterThan(83);
});

it('has trams beside a street on one deck with it where the source asks for it', () => {
  const trams = [
    { southM: 2, layer: 1 },
    { southM: 5.5, layer: 2 },
  ];
  // Over a gorge, and where the street rises over flat ground, as over a canal.
  for (const depthM of [20, 0]) {
    const { deck, track } = gorgeCity(depthM, false, true, trams);
    for (let x = -55; x <= 55; x += 5)
      for (const k of [0, 1]) expect(Math.abs(track(x, k) - deck(x))).toBeLessThan(0.15);
    // And they run down from it on their own ground.
    for (const k of [0, 1]) expect(Math.abs(track(-190, k) - (100 - 9.5))).toBeLessThan(0.2);
  }
});

it('keeps a tram over a street on its own deck', () => {
  const { deck, track } = gorgeCity(0, false, true, [{ southM: -6, layer: 2, endM: 150 }]);
  expect(track(0) - deck(0)).toBeGreaterThan(1);
});
