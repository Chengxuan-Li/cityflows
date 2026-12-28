import { InstancedMesh, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import './globe-town';
import { buildDetail, type DetailOptions } from '../../dev/globe/detail';
import { tileOsm, type TileFacts } from '../../dev/globe/osm';
import {
  EXTENT,
  lonLatToUnit,
  tileFrame,
  type RawFeature,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import {
  boundsRound,
  boxOfUnit,
  factsOfUnit,
  factsRound,
  holds,
  joinLines,
  joinStreets,
  middleOfStreet,
  ownsStreet,
  settled,
} from '../../dev/globe/seams';
import { unpack } from '../../dev/globe/unpack';
import type { Vec2 } from '../../src/geo/vec2';
import { importOsmData } from '../../src/importers/osm/index';
import { compile } from '../../src/network/compile';
import { drawnRings } from '../../src/render/layers/nodes';

const here = { z: 14, x: 8549, y: 5695 };
/** The tile and those east, south and south-east of it, which meet in one point. */
const FOUR = [0, 1].flatMap((dy) => [0, 1].map((dx) => ({ z: 14, x: 8549 + dx, y: 5695 + dy })));
const CORNER: Unit = [8550 * EXTENT, 5696 * EXTENT];
const MIDDLE: Unit = [8549.5 * EXTENT, 5695.5 * EXTENT];
/** Past its edge a tile holds a line to here, units. */
const BUFFER = 64;

/** Streets round a point, as mapped: a grid of them, one of which runs along the line through the
 * point, two that lie so close that their junctions are one, one at a slant and one that bends. */
function streetsRound([cx, cy]: Unit) {
  const columns = [-700, -330, 230, 250, 690],
    rows = [-560, -210, 0, 410];
  const lines: { id: string; points: Unit[]; oneway?: boolean }[] = [];
  const nodes = new Map<string, Unit>();
  const node = (x: number, y: number): Unit => {
    const p: Unit = [cx + x, cy + y];
    nodes.set(String(p), p);
    return p;
  };
  rows.forEach((y, i) =>
    lines.push({
      id: `w${10 + i}`,
      points: [node(-1000, y), ...columns.map((x) => node(x, y)), node(1000, y)],
    }),
  );
  columns.forEach((x, i) =>
    lines.push({
      id: `w${20 + i}`,
      points: [node(x, -900), ...rows.map((y) => node(x, y)), node(x, 900)],
      oneway: x === 230 || x === 250,
    }),
  );
  lines.push({ id: 'w30', points: [node(-1000, 0), node(-700, 410)] });
  const bend = [
    [-700, -560],
    [-660, -400],
    [-560, -300],
    [-430, -250],
  ].map(([x, y]): Unit => [cx + x!, cy + y!]);
  lines.push({ id: 'w31', points: [...bend, node(-330, -210)] });
  return { lines, nodes: [...nodes.values()] };
}
type Town = ReturnType<typeof streetsRound>;

/** A line's pieces in a box, as a tile holds them: cut there, on whole units. */
function pieces(points: readonly Unit[], [west, north, east, south]: readonly number[]) {
  const out: Unit[][] = [];
  points.slice(1).forEach((b, i) => {
    const a = points[i]!;
    let [t0, t1] = [0, 1];
    for (const [from, by, low, high] of [
      [a[0], b[0] - a[0], west!, east!],
      [a[1], b[1] - a[1], north!, south!],
    ] as const) {
      if (!by) {
        if (from < low || from > high) t1 = -1;
        continue;
      }
      const ts = [(low - from) / by, (high - from) / by].sort((p, q) => p - q);
      [t0, t1] = [Math.max(t0, ts[0]!), Math.min(t1, ts[1]!)];
    }
    if (t0 >= t1) return;
    const at = (t: number): Unit => [
      Math.round(a[0] + t * (b[0] - a[0])),
      Math.round(a[1] + t * (b[1] - a[1])),
    ];
    const last = out.at(-1);
    if (last && t0 === 0 && String(last.at(-1)) === String(a)) last.push(at(t1));
    else out.push([at(t0), at(t1)]);
  });
  return out;
}

const source = (id: string) =>
  JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${id}@1` }]);
/** What the transportation tile of a town holds. */
function streetsOf({ lines, nodes }: Town, tile: TileId) {
  const [west, north, east, south] = boxOfUnit(tile);
  const box = [west - BUFFER, north - BUFFER, east + BUFFER, south + BUFFER];
  const segments = lines.flatMap(({ id, points, oneway }): RawFeature[] => {
    const geometry = pieces(points, box);
    if (!geometry.length) return [];
    const length = (to: number) =>
      points
        .slice(1, to + 1)
        .reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i]![0], p[1] - points[i]![1]), 0);
    const connectors = points.flatMap((p, i) =>
      nodes.some((node) => String(node) === String(p))
        ? [{ connector_id: `n${String(p)}`, at: length(i) / length(points.length - 1) }]
        : [],
    );
    const props = {
      subtype: 'road',
      class: 'residential',
      connectors: JSON.stringify(connectors),
      sources: source(id),
      ...(oneway && {
        access_restrictions: '[{"access_type":"denied","when":{"heading":"backward"}}]',
      }),
    };
    return [{ id: `gers-${id}`, type: 2, geometry, crosses: false, props }];
  });
  const connectors = nodes
    .filter((p) => p[0] >= box[0]! && p[0] <= box[2]! && p[1] >= box[1]! && p[1] <= box[3]!)
    .map((p): RawFeature => ({
      id: `n${String(p)}`,
      type: 1,
      geometry: [[p]],
      crosses: false,
      props: {},
    }));
  return { segments, connectors };
}
const nothing = { land: [], landUse: [], water: [], infrastructure: [], landCover: [] };

interface Block {
  tile: TileId;
  quarter?: number;
}
/** What a unit is given, by the tiles round it. */
function factsFor(town: Town, tile: TileId): TileFacts {
  const round = [0, -1, 1].flatMap((dy) =>
    [0, -1, 1].map((dx) => ({ z: 14, x: tile.x + dx, y: tile.y + dy })),
  );
  return factsRound(
    tileFrame(tile),
    round.map((at) => ({ tile: at, ...streetsOf(town, at) })),
    [{ tile: { z: 13, x: tile.x >> 1, y: tile.y >> 1 }, ...nothing }],
  );
}

// --- The network ----------------------------------------------------------------------------------

/** The roads and junctions a unit imports, each with its middle and outlines in units. */
function cityOf(town: Town, { tile, quarter }: Block) {
  const frame = tileFrame(tile);
  const { facts, read } = factsOfUnit(frame, factsFor(town, tile), quarter);
  const made = importOsmData(tileOsm(frame, facts, { box: read }).data, {
    importerVersion: 'test',
    bbox: boundsRound(frame, read),
    terrain: false,
    busStops: false,
    finalCompile: false,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.diagnostics));
  const compiled = compile(made.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  const city = compiled.compiled;
  const { origin, scale } = made.city.geo!;
  const [ox, oy] = lonLatToUnit(origin.lon, origin.lat);
  const perM = frame.scale / scale / frame.mPerUnit;
  const toWorld = (p: Vec2) => ({ x: ox + p.x * perM, y: oy + p.y * perM });
  const inUnit = (p: Vec2) => holds(boxOfUnit(tile, quarter), p);
  const item = (which: { road: number } | { node: number }, rings: readonly Vec2[][]) => {
    const middle = toWorld(middleOfStreet(city, which));
    // The two directions of a street have one middle.
    const from = 'road' in which ? toWorld(city.roads[which.road]!.reference[0]!) : middle;
    return {
      kind: 'road' in which ? 'road' : 'junction',
      middle,
      key: [Object.keys(which)[0], ...[middle.x, middle.y, from.x, from.y].map(Math.round)].join(
        ' ',
      ),
      own: ownsStreet(city, which, toWorld, inUnit),
      rings: rings.map((ring) => ring.map(toWorld)),
    };
  };
  return [
    ...city.roads.map((road) => item({ road: road.idx }, [road.surface])),
    ...city.nodes.flatMap((node) => {
      const rings = drawnRings(city, node);
      return rings.length ? [item({ node: node.idx }, rings)] : [];
    }),
  ];
}
type Item = ReturnType<typeof cityOf>[number];

const { mPerUnit } = tileFrame(here);
/** The furthest a point of one item's outlines lies from the other's, metres. */
function apart(a: Item, b: Item) {
  const away = (p: Vec2, rings: Vec2[][]) =>
    Math.min(
      ...rings.flatMap((ring) =>
        ring.map((from, i) => {
          const to = ring[(i + 1) % ring.length]!;
          const [dx, dy] = [to.x - from.x, to.y - from.y];
          const t = ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy || 1);
          const k = Math.min(1, Math.max(0, t));
          return Math.hypot(from.x + k * dx - p.x, from.y + k * dy - p.y);
        }),
      ),
    );
  const most = (from: Item, to: Item) =>
    Math.max(...from.rings.flat().map((p) => away(p, to.rings)));
  return Math.max(most(a, b), most(b, a)) * mPerUnit;
}

// --- What is drawn --------------------------------------------------------------------------------

const options: DetailOptions = {
  layers: ['streets'],
  cells: 160,
  landCover: false,
  crowns: 'kit',
};
const slope = (ux: number, uy: number) => 280 + (ux - CORNER[0]) / 200 + 6 * Math.sin(uy / 700);

type Triangle = [Vec2, Vec2, Vec2];
/** The triangles a unit draws, by colour, on the ground in units; and how many things stand there. */
function drawnBy(town: Town, tile: TileId, quarters?: number[]) {
  const frame = tileFrame(tile);
  const { parts, stats } = buildDetail(frame, factsFor(town, tile), [], slope, {
    ...options,
    quarters,
  });
  expect(stats.errors).toEqual([]);
  const triangles = new Map<string, Triangle[]>();
  let things = 0;
  for (const { layer, place } of parts)
    for (const group of unpack(structuredClone(layer)).layers.values())
      group.traverse((object) => {
        if (object instanceof InstancedMesh) things += object.count;
        else if (object instanceof Mesh) {
          const { position } = object.geometry.attributes;
          const { index } = object.geometry;
          const { color } = object.material as { color?: { getHexString(): string } };
          const name = color?.getHexString() ?? 'none';
          const list = triangles.get(name) ?? [];
          triangles.set(name, list);
          const at = (i: number) => {
            const v = index ? index.getX(i) : i;
            const x = position!.getX(v) * place.scale + place.x,
              y = position!.getZ(v) * place.scale + place.y;
            return { x: frame.cx + x / frame.mPerUnit, y: frame.cy + y / frame.mPerUnit };
          };
          for (let i = 0; i < (index?.count ?? position?.count ?? 0); i += 3)
            list.push([at(i), at(i + 1), at(i + 2)]);
        }
      });
  return { triangles, things };
}
type Drawn = ReturnType<typeof drawnBy>;

const turn = (a: Vec2, b: Vec2, c: Vec2) => (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);

const areaOf = (triangles: readonly Triangle[] = []) =>
  (triangles.reduce(
    (sum, [a, b, c]) => sum + Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)),
    0,
  ) /
    2) *
  mPerUnit ** 2;

/** How often each point of a lattice round a place is covered by a unit's triangles. */
function covered(triangles: readonly Triangle[], [cx, cy]: Unit, reach: number, step: number) {
  const n = Math.round((2 * reach) / step);
  const count = new Uint16Array(n * n);
  // Off the whole units, on which the streets lie.
  const [west, north] = [cx - reach + 0.137, cy - reach + 0.291];
  for (const [a, b, c] of triangles) {
    const all = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    if (Math.abs(all) < 1e-9) continue;
    const span = (of: (p: Vec2) => number, from: number) => [
      Math.max(0, Math.ceil((Math.min(of(a), of(b), of(c)) - from) / step)),
      Math.min(n - 1, Math.floor((Math.max(of(a), of(b), of(c)) - from) / step)),
    ];
    const [x0, x1] = span((p) => p.x, west),
      [y0, y1] = span((p) => p.y, north);
    for (let j = y0!; j <= y1!; j++)
      for (let i = x0!; i <= x1!; i++) {
        const [px, py] = [west + i * step - a.x, north + j * step - a.y];
        const u = (px * (c.y - a.y) - (c.x - a.x) * py) / all,
          v = ((b.x - a.x) * py - px * (b.y - a.y)) / all;
        if (u >= 0 && v >= 0 && u + v <= 1) count[j * n + i]!++;
      }
  }
  return count;
}

describe('a grid of streets over four units', () => {
  const kinds = {
    tiles: { town: streetsRound(CORNER), blocks: FOUR.map((tile): Block => ({ tile })) },
    quarters: {
      town: streetsRound(MIDDLE),
      blocks: [0, 1, 2, 3].map((quarter): Block => ({ tile: here, quarter })),
    },
  };
  for (const [kind, { town, blocks }] of Object.entries(kinds)) {
    const cities = blocks.map((block) => cityOf(town, block));
    const whole = cityOf(streetsRound(MIDDLE), { tile: here });

    it(`${kind}: each road and each junction is one unit's`, () => {
      const owned = cities.flatMap((items) => items.filter(({ own }) => own));
      const count = (items: readonly Item[], of: string) =>
        items.filter((item) => item.kind === of).length;
      for (const of of ['road', 'junction']) {
        expect(count(owned, of)).toBeGreaterThan(20);
        expect(count(owned, of)).toBe(count(whole, of));
      }
      for (const items of cities) expect(items.some(({ own }) => own)).toBe(true);
    });

    it(`${kind}: what two units see of a street that crosses the line is the same`, () => {
      let shared = 0;
      const far = { row: 0, column: 0 };
      blocks.forEach((a, i) =>
        blocks.slice(i + 1).forEach((b, k) => {
          const boxes = [a, b].map(({ tile, quarter }) => boxOfUnit(tile, quarter));
          const crosses = ({ rings }: Item) =>
            boxes.every((box) => rings.flat().some(({ x, y }) => holds(box, { x, y })));
          const others = new Map(cities[i + 1 + k]!.map((item) => [item.key, item]));
          for (const item of cities[i]!.filter(crosses)) {
            const other = others.get(item.key);
            expect(other, item.key).toBeDefined();
            shared++;
            const along = boxes[0]![1] === boxes[1]![1] ? 'row' : 'column';
            far[along] = Math.max(far[along], apart(item, other!));
          }
        }),
      );
      expect(shared).toBeGreaterThan(10);
      expect(far.row).toBeLessThan(0.001);
      // Tiles of two rows are each in true metres at a latitude of their own (`tileFrame`), here 0.03 %
      // apart: 3 mm at the rim of a junction, more where two are one and its curves have other
      // points. Quarters of a tile have one scale.
      expect(far.column).toBeLessThan(kind === 'tiles' ? 0.02 : 0.001);
    });

    it(`${kind}: a road along the line belongs to one side of it`, () => {
      const along = town.lines.find(({ id }) => id === 'w12')!.points[0]![1];
      const on = cities.map(
        (items) =>
          items.filter(
            ({ kind: of, own, middle }) =>
              of === 'road' && own && Math.abs(middle.y - along) < 1 / 32,
          ).length,
      );
      // The line is the north edge of the units south of it.
      expect(on.slice(0, 2)).toEqual([0, 0]);
      expect(on[2]! + on[3]!).toBeGreaterThan(5);
      expect(Math.min(on[2]!, on[3]!)).toBeGreaterThan(0);
    });
  }

  it('together the units draw what one draws of the same streets', () => {
    const one = drawnBy(kinds.quarters.town, here);
    const sets: Record<string, Drawn[]> = {
      tiles: FOUR.map((tile) => drawnBy(kinds.tiles.town, tile)),
      quarters: [drawnBy(kinds.quarters.town, here, [0, 1, 2, 3])],
    };
    expect(one.triangles.size).toBeGreaterThan(3);
    for (const [kind, units] of Object.entries(sets)) {
      expect(
        units.reduce((sum, { things }) => sum + things, 0),
        kind,
      ).toBe(one.things);
      for (const [colour, triangles] of one.triangles) {
        const area = units.reduce((sum, unit) => sum + areaOf(unit.triangles.get(colour)), 0);
        expect(area / areaOf(triangles), `${kind} ${colour}`).toBeCloseTo(1, 2);
      }
    }
  });

  it('no place on a street is drawn twice, and none is left out', () => {
    // The asphalt, at every 20 cm round the point where the units meet.
    const ASPHALT = 'acb0b3';
    const [reach, step] = [740, 0.5];
    const one = covered(
      drawnBy(kinds.quarters.town, here).triangles.get(ASPHALT)!,
      MIDDLE,
      reach,
      step,
    );
    const asphalt = one.reduce((sum, n) => sum + Number(n > 0), 0);
    expect(asphalt).toBeGreaterThan(50_000);
    const sets = {
      tiles: {
        at: CORNER,
        units: FOUR.map((tile) => drawnBy(kinds.tiles.town, tile).triangles.get(ASPHALT)!),
      },
      quarters: {
        at: MIDDLE,
        units: [drawnBy(kinds.quarters.town, here, [0, 1, 2, 3]).triangles.get(ASPHALT)!],
      },
    };
    for (const [kind, { at, units }] of Object.entries(sets)) {
      // They face the sky: x east and z south, so seen from above they turn the other way.
      const facing = units.flat().map(([a, b, c]) => turn(a, b, c) * mPerUnit ** 2);
      expect(Math.max(...facing), `${kind} upside down`).toBeLessThan(1e-3);
      const all = covered(units.flat(), at, reach, step);
      const wrong = { twice: 0, missing: 0 };
      all.forEach((n, i) => {
        if (n > 1 && one[i]! < n) wrong.twice++;
        if (!n && one[i]!) wrong.missing++;
      });
      // A point here and there lies on an outline, to a millimetre or two.
      expect(wrong.twice / asphalt, `${kind} twice`).toBeLessThan(2e-4);
      expect(wrong.missing / asphalt, `${kind} missing`).toBeLessThan(2e-4);
    }
  });
});

describe('the facts of tiles side by side', () => {
  const [west, east] = [here, { ...here, x: here.x + 1 }];
  const X = east.x * EXTENT,
    Y = here.y * EXTENT;
  const line = (points: readonly (readonly [number, number])[]) =>
    points.map(([x, y]): Unit => [X + x, Y + y]);
  const inTile = (points: Unit[], tile: TileId) => {
    const [w, n, e, s] = boxOfUnit(tile);
    return {
      tile,
      geometry: pieces(points, [w - BUFFER, n - BUFFER, e + BUFFER, s + BUFFER]),
    };
  };
  const roundTrip = (points: Unit[], tiles: TileId[]) =>
    joinLines(tiles.map((tile) => inTile(points, tile)));

  it('a line cut at the edge is the mapped line again, whichever tile comes first', () => {
    const points = line([
      [-900, 500],
      [-20, 530],
      [30, 610],
      [700, 640],
    ]);
    expect(roundTrip(points, [west, east])).toEqual([points]);
    expect(roundTrip(points, [east, west])).toEqual([points]);
  });

  it('one without a point near the edge has none there afterwards', () => {
    const points = line([
      [-900, 500],
      [800, 917],
    ]);
    expect(roundTrip(points, [west, east])).toEqual([points]);
  });

  it('a line that leaves a tile and comes back stays one line', () => {
    const points = line([
      [-500, 200],
      [400, 300],
      [420, 700],
      [-600, 800],
    ]);
    expect(roundTrip(points, [west, east])).toEqual([points]);
  });

  it('two lines that only meet at the edge stay two', () => {
    const one = line([
      [-900, 500],
      [0, 500],
    ]);
    const two = line([
      [0, 500],
      [800, 500],
    ]);
    const joined = joinLines(
      [
        { tile: west, geometry: [one] },
        { tile: east, geometry: [two] },
      ],
      (p) => String(p) === String(one[1]),
    );
    expect(joined).toHaveLength(2);
  });

  it('a street both tiles hold is one, and the order of the tiles does not matter', () => {
    const town = streetsRound(CORNER);
    const tiles = FOUR.map((tile) => ({ tile, ...streetsOf(town, tile) }));
    const joined = joinStreets(tiles);
    expect(joined.segments.map(({ id }) => id).sort()).toEqual(
      town.lines.map(({ id }) => `gers-${id}`).sort(),
    );
    expect(joined.connectors).toHaveLength(town.nodes.length);
    for (const { id, geometry } of joined.segments)
      expect(geometry, id).toEqual([town.lines.find((of) => `gers-${of.id}` === id)!.points]);
    expect(joinStreets([...tiles].reverse())).toEqual(joined);
  });

  it('a place belongs to one tile and one quarter, one on a line to that east or south of it', () => {
    for (const p of [settled({ x: X, y: Y + 10 }), settled({ x: X - 0.01, y: Y + 2048 })]) {
      const tiles = [west, east].filter((tile) => holds(boxOfUnit(tile), p));
      expect(tiles).toEqual([east]);
      expect([0, 1, 2, 3].filter((q) => holds(boxOfUnit(east, q), p))).toHaveLength(1);
    }
  });
});
