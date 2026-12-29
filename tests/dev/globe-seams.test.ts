// Prototype (not for main): the near details of tiles, or of quarters of one, side by side: they join
// without a step along the edge they share, and draw nothing twice (dev/globe/seams.ts).
import { Box3, InstancedMesh, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { town as townOf } from './globe-town';
import {
  buildDetail,
  detailLayers,
  dropDemandPlaces,
  type DetailOptions,
} from '../../dev/globe/detail';
import { tileOsm, type TileFacts } from '../../dev/globe/osm';
import {
  EXTENT,
  lonLatToUnit,
  parentsOf,
  tileFrame,
  tileOfUnit,
  unitToLonLat,
  type RawFeature,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import { assembleBuildings } from '../../dev/globe/assemble';
import { plantTrees, type HeightAt } from '../../dev/globe/ground';
import { joinLines, joinStreets } from '../../dev/globe/join';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import {
  boundsRound,
  boxOfUnit,
  buildingsBeside,
  factsOfUnit,
  factsRound,
  holds,
  settled,
  regionOf,
} from '../../dev/globe/seams';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';
import { unpack } from '../../dev/globe/unpack';
import type { Vec2 } from '../../src/geo/vec2';
import { importOsmData } from '../../src/importers/osm/index';
import { compile } from '../../src/network/compile';
import { gradeProfiles, profileHeightAt, roadStation } from '../../src/network/heights';
import { drawnRings } from '../../src/render/layers/nodes';
import { treeCap } from '../../src/render/vegetation';

const here = { z: 14, x: 8549, y: 5695 };
/** The tile and those east, south and south-east of it, which meet in one point. */
const FOUR = [0, 1].flatMap((dy) => [0, 1].map((dx) => ({ z: 14, x: 8549 + dx, y: 5695 + dy })));
const CORNER: Unit = [8550 * EXTENT, 5696 * EXTENT];
const MIDDLE: Unit = [8549.5 * EXTENT, 5695.5 * EXTENT];
/** Past its edge a tile holds a line to here, units. */
const BUFFER = 64;

/** Streets round a point, as mapped: a grid of them, one along the row's line through the point and one
 * along the column's, which meet in the point; twice two that lie so close that their junctions are
 * one, the western two just past the margin of the units east of the point; one at a slant, one that
 * bends, and a little one by itself, which crosses no line, but whose junction reaches over one. */
function streetsRound([cx, cy]: Unit) {
  const columns = [-700, -350, -330, 230, 250, 690],
    rows = [-560, -210, 0, 410];
  const lines: {
    id: string;
    points: Unit[];
    kind?: string;
    oneway?: boolean;
    tram?: boolean;
    levels?: string;
  }[] = [];
  const nodes = new Map<string, Unit>();
  const node = (x: number, y: number): Unit => {
    const p: Unit = [cx + x, cy + y];
    nodes.set(String(p), p);
    return p;
  };
  rows.forEach((y, i) =>
    lines.push({
      id: `w${10 + i}`,
      points: [-1000, ...columns, ...(y < 0 ? [] : [0]), 1000]
        .sort((a, b) => a - b)
        .map((x) => node(x, y)),
    }),
  );
  columns.forEach((x, i) =>
    lines.push({
      id: `w${20 + i}`,
      points: [node(x, -900), ...rows.map((y) => node(x, y)), node(x, 900)],
      oneway: Math.abs(x) < 400,
    }),
  );
  lines.push({ id: 'w29', points: [node(0, 0), node(0, 410), node(0, 900)] });
  lines.push({ id: 'w32', points: [node(5, -450), node(5, -385), node(5, -320)] });
  lines.push({ id: 'w33', points: [node(5, -385), node(150, -385)] });
  lines.push({ id: 'w30', points: [node(-1000, 0), node(-700, 410)] });
  const bend = [
    [-700, -560],
    [-660, -400],
    [-560, -300],
    [-450, -250],
  ].map(([x, y]): Unit => [cx + x!, cy + y!]);
  lines.push({ id: 'w31', points: [...bend, node(-350, -210)] });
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
  const segments = lines.flatMap(({ id, points, kind, oneway, tram, levels }): RawFeature[] => {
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
      subtype: tram ? 'rail' : 'road',
      class: tram ? 'tram' : (kind ?? 'residential'),
      connectors: JSON.stringify(connectors),
      sources: source(id),
      ...(levels && { level_rules: levels }),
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
type Base = Partial<Record<keyof typeof nothing, RawFeature[]>>;

interface Block {
  tile: TileId;
  quarter?: number;
}
/** What a unit is given, by the tiles round it. A feature of the base is in the one tile that holds its
 * first point: those here lie in one. */
function factsFor(town: Town, tile: TileId, base: Base = {}): TileFacts {
  const round = [0, -1, 1].flatMap((dy) =>
    [0, -1, 1].map((dx) => ({ z: 14, x: tile.x + dx, y: tile.y + dy })),
  );
  return factsRound(
    tileFrame(tile),
    round.map((at) => ({ tile: at, ...streetsOf(town, at) })),
    parentsOf(round).map((at) => {
      const inside = ({ geometry }: RawFeature) => {
        const [x, y] = geometry[0]![0]!;
        return Math.floor(x / EXTENT / 2) === at.x && Math.floor(y / EXTENT / 2) === at.y;
      };
      const lists = Object.entries(base).map(([name, list]) => [name, list.filter(inside)]);
      return { tile: at, ...nothing, ...(Object.fromEntries(lists) as Base) };
    }),
  );
}

// --- The network ----------------------------------------------------------------------------------

/** The city a unit imports, and where a place of it lies in units. */
function imported(town: Town, { tile, quarter }: Block, base?: Base) {
  const frame = tileFrame(tile);
  const { facts, read } = factsOfUnit(frame, factsFor(town, tile, base), quarter);
  const made = importOsmData(tileOsm(frame, facts, { box: read }).data, {
    importerVersion: 'test',
    bbox: boundsRound(frame, read),
    terrain: false,
    busStops: false,
    finalCompile: false,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.diagnostics));
  const { origin, scale } = made.city.geo!;
  const [ox, oy] = lonLatToUnit(origin.lon, origin.lat);
  const perM = frame.scale / scale / frame.mPerUnit;
  const toWorld = (p: Vec2) => ({ x: ox + p.x * perM, y: oy + p.y * perM });
  return { city: made.city, toWorld };
}

/** The middle lines of the roads a unit imports, and the outlines of roads and junctions, in units. */
function cityOf(town: Town, block: Block) {
  const { city: made, toWorld } = imported(town, block);
  const compiled = compile(made);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  const city = compiled.compiled;
  const outlines = [
    ...city.roads.map(({ surface }) => surface),
    ...city.nodes.flatMap((node) => drawnRings(city, node)),
  ];
  return {
    middles: city.roads.map(({ reference }) => reference.map(toWorld)),
    outlines: outlines.map((ring) => [...ring, ring[0]!].map(toWorld)),
  };
}

const { mPerUnit } = tileFrame(here);
/** Where lines cross one along an axis (`x`: from north to south, at x = `at`), in its order. */
const crossings = (lines: readonly Vec2[][], axis: 'x' | 'y', at: number) =>
  lines
    .flatMap((line) =>
      line.slice(1).flatMap((b, i) => {
        const a = line[i]!,
          along = axis === 'x' ? 'y' : 'x';
        if (a[axis] < at === b[axis] < at) return [];
        return [a[along] + ((at - a[axis]) / (b[axis] - a[axis])) * (b[along] - a[along])];
      }),
    )
    .sort((p, q) => p - q);

// --- What is drawn --------------------------------------------------------------------------------

const options: DetailOptions = {
  layers: ['streets'],
  cells: 160,
  landCover: false,
  crowns: 'kit',
};
const ASPHALT = 'acb0b3';
const slope = (ux: number, uy: number) => 280 + (ux - CORNER[0]) / 200 + 6 * Math.sin(uy / 700);

/** The highest asphalt a unit draws at a place, metres; nothing where it draws none. With `all`, the
 * highest of its streets, paths and bridges, whatever they are of. */
function highest(
  town: Town,
  { tile, quarter }: Block,
  ground: HeightAt,
  [px, py]: Unit,
  base?: Base,
  all = false,
) {
  const frame = tileFrame(tile);
  const { parts, stats } = buildDetail(frame, factsFor(town, tile, base), [], ground, {
    ...options,
    ...(all && { layers: ['streets', 'bridges'] as const }),
    ...(quarter !== undefined && { quarters: [quarter] }),
  });
  expect(stats.errors).toEqual([]);
  let top: number | undefined;
  for (const { layer, place } of parts)
    for (const group of unpack(structuredClone(layer)).layers.values())
      group.traverse((object) => {
        if (!(object instanceof Mesh) || object instanceof InstancedMesh) return;
        const { color } = object.material as { color?: { getHexString(): string } };
        if (!all && color?.getHexString() !== ASPHALT) return;
        const { position } = object.geometry.attributes;
        const { index } = object.geometry;
        const at = (i: number) => {
          const v = index ? index.getX(i) : i;
          return {
            x: frame.cx + (position!.getX(v) * place.scale + place.x) / frame.mPerUnit - px,
            y: frame.cy + (position!.getZ(v) * place.scale + place.y) / frame.mPerUnit - py,
            z: position!.getY(v),
          };
        };
        for (let i = 0; i < (index?.count ?? position?.count ?? 0); i += 3) {
          const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
          const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
          const [u, v, w] = [b.x * c.y - c.x * b.y, c.x * a.y - a.x * c.y, a.x * b.y - b.x * a.y];
          if (!area || Math.min(u / area, v / area, w / area) < 0) continue;
          top = Math.max(top ?? -Infinity, (u * a.z + v * b.z + w * c.z) / area);
        }
      });
  return top;
}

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

    it(`${kind}: the streets of two units meet where they lie side by side`, () => {
      const [x, y] = kind === 'tiles' ? CORNER : MIDDLE;
      // North-west and north-east, and so on. Past the outer ends a unit knows no more than its margin.
      const sides = [
        { of: [0, 1], axis: 'x', at: x, from: y - 800, to: y },
        { of: [2, 3], axis: 'x', at: x, from: y, to: y + 800 },
        { of: [0, 2], axis: 'y', at: y, from: x - 800, to: x },
        { of: [1, 3], axis: 'y', at: y, from: x, to: x + 800 },
      ] as const;
      for (const { of, axis, at, from, to } of sides) {
        // Streets run along the line itself: to either side of it, off their carriageways, there is a
        // place where both units must see the same.
        for (const by of [-25, -10, 10, 25])
          for (const what of ['middles', 'outlines'] as const) {
            const [one, other] = of.map((i) =>
              crossings(cities[i]![what], axis, at + by).filter((p) => p > from && p < to),
            );
            const where = `${what} ${of.join()} at ${by}`;
            expect(one!.length, where).toBeGreaterThan(1);
            expect(other!.length, where).toBe(one!.length);
            const jog = Math.max(...one!.map((p, i) => Math.abs(p - other![i]!))) * mPerUnit;
            // Tiles of two rows are each in true metres at a latitude of their own (`tileFrame`), here
            // 0.03 % apart: some millimetres at the rim of a junction. Quarters have one scale.
            expect(jog, where).toBeLessThan(kind === 'tiles' ? 0.02 : 0.005);
          }
      }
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

  const [reach, step] = [740, 0.5];
  /** Every half unit (20 cm) round the point where the units meet, whether one unit that holds the whole town
   * draws asphalt there. */
  const one = covered(
    drawnBy(kinds.quarters.town, here).triangles.get(ASPHALT)!,
    MIDDLE,
    reach,
    step,
  );
  const asphalt = one.reduce((sum, n) => sum + Number(n > 0), 0);
  const drawing = {
    tiles: { at: CORNER, units: FOUR.map((tile) => () => drawnBy(kinds.tiles.town, tile)) },
    quarters: {
      at: MIDDLE,
      units: [0, 1, 2, 3].map((quarter) => () => drawnBy(kinds.quarters.town, here, [quarter])),
    },
  };
  for (const [kind, { at, units }] of Object.entries(drawing)) {
    const drawn = units.map((unit) => unit());

    it(`${kind}: a unit alone draws all of the streets on its own ground, and none past its edge`, () => {
      expect(asphalt).toBeGreaterThan(50_000);
      drawn.forEach(({ triangles }, i) => {
        const [west, north, east, south] = boxOfUnit(
          kinds[kind as keyof typeof kinds].blocks[i]!.tile,
          kinds[kind as keyof typeof kinds].blocks[i]!.quarter,
        );
        // To the rounding of a vertex, a tenth of a millimetre.
        const by = 1e-4 / mPerUnit;
        for (const [colour, list] of triangles)
          expect(
            list
              .flat()
              .filter(
                ({ x, y }) => x < west - by || x > east + by || y < north - by || y > south + by,
              ),
            `${i} ${colour}`,
          ).toEqual([]);
        const all = covered(triangles.get(ASPHALT)!, at, reach, step);
        const n = Math.round((2 * reach) / step);
        let missing = 0;
        all.forEach((times, k) => {
          const p = {
            x: at[0] - reach + 0.137 + (k % n) * step,
            y: at[1] - reach + 0.291 + Math.floor(k / n) * step,
          };
          if (!times && one[k]! && holds([west, north, east, south], p)) missing++;
        });
        // A point here and there lies on an outline, to a millimetre or two.
        expect(missing / asphalt, `${i} missing`).toBeLessThan(1e-4);
      });
    });

    it(`${kind}: together they draw no place on a street twice, and leave none out`, () => {
      const triangles = drawn.flatMap((unit) => unit.triangles.get(ASPHALT)!);
      // They face the sky: x east and z south, so seen from above they turn the other way.
      const facing = triangles.map(([a, b, c]) => turn(a, b, c) * mPerUnit ** 2);
      expect(Math.max(...facing), 'upside down').toBeLessThan(1e-3);
      const wrong = { twice: 0, missing: 0 };
      covered(triangles, at, reach, step).forEach((n, i) => {
        if (n > 1 && one[i]! < n) wrong.twice++;
        if (!n && one[i]!) wrong.missing++;
      });
      expect(wrong.twice / asphalt, 'twice').toBeLessThan(2e-4);
      expect(wrong.missing / asphalt, 'missing').toBeLessThan(2e-4);
    });
  }
});

describe('a street that climbs over the line', () => {
  it('has one height there on both sides', () => {
    // From a raised street 400 m west of the line, which the margin of the unit in the east does not
    // reach, down to the ground 400 m east of it.
    const at = (x: number, y = -750): Unit => [CORNER[0] + x, CORNER[1] + y];
    const town = streetsRound(CORNER);
    const raised = [at(-1000, -850), at(-1000), at(-1000, -650)];
    town.lines.push({ id: 'w50', points: [at(-1000), at(1000)] });
    town.lines.push({ id: 'w51', points: raised, levels: '[{"value":1}]' });
    town.nodes.push(...raised, at(1000));
    const [west, east] = FOUR.slice(0, 2).map((tile) => {
      const { city: made, toWorld } = imported(town, { tile });
      const compiled = compile(made);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
      const { roads } = gradeProfiles(compiled.compiled);
      return compiled.compiled.roads.flatMap((road) => {
        const { reference } = road;
        const line = reference.map(toWorld);
        if (Math.abs(line[0]!.y - CORNER[1] + 750) > 5) return [];
        const next = line.findIndex(
          (p, k) => k > 0 && line[k - 1]!.x < CORNER[0] !== p.x < CORNER[0],
        );
        if (next < 0) return [];
        const [a, b] = [line[next - 1]!, line[next]!];
        const t = (CORNER[0] - a.x) / (b.x - a.x);
        const [p, q] = [reference[next - 1]!, reference[next]!];
        const crossing = { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
        return [profileHeightAt(roads[road.idx]!, roadStation(road, crossing))];
      });
    });
    expect(west!.length).toBeGreaterThan(0);
    expect(west![0]).toBeGreaterThan(0.5);
    expect(east!.length).toBe(west!.length);
    west!.forEach((z, i) => expect(east![i]).toBeCloseTo(z, 1));
  });
});

describe('a deck over the line with a junction on it', () => {
  const at = (x: number, y = -750, [cx, cy] = CORNER): Unit => [cx + x, cy + y];
  /** On the ground to 400 m west of the line, then raised to 240 m east of it. A second deck leaves it
   * 40 m west of the line, and there is a joint past the margin of the unit in the east. */
  const withDeck = (middle = CORNER) => {
    const at = (x: number, y = -750): Unit => [middle[0] + x, middle[1] + y];
    const town = streetsRound(middle);
    const levels = '[{"value":1}]';
    const joints = [-1300, -1000, -500, -100, 600, 950].map((x) => at(x));
    const side = [at(-100), at(-100, -900), at(-100, -1300)];
    joints.slice(1).forEach((to, i) => {
      const raised = i > 0 && i < 4;
      town.lines.push({
        id: `w6${i}`,
        points: [joints[i]!, to],
        ...(raised && { levels }),
      });
    });
    town.lines.push({ id: 'w66', points: side.slice(0, 2), levels });
    town.lines.push({ id: 'w67', points: side.slice(1) });
    town.nodes.push(...joints, ...side.slice(1));
    return town;
  };
  /** As high as `m` round a point 400 m west of the line, down to nothing 200 m from it. */
  const hill =
    (m: number, x = -1000) =>
    (ux: number, uy: number) =>
      m * Math.max(0, 1 - Math.hypot(ux - at(x)[0], uy - at(x)[1]) / 500);
  const grounds: Record<string, HeightAt> = {
    'flat ground': () => 280,
    'a hill of 5 m at its far end': (x, y) => 280 + hill(5)(x, y),
    'a hill of 10 m at its far end': (x, y) => 280 + hill(10)(x, y),
    'a hill, and a valley under it': (x, y) => 280 + hill(10)(x, y) - hill(4, 0)(x, y),
    'a valley of 8 m under it': (x, y) => 280 - hill(8, 0)(x, y),
  };
  it.each(Object.keys(grounds))('has one height there on both sides, over %s', (name) => {
    const town = withDeck();
    const [west, east] = FOUR.slice(0, 2).map((tile, i) =>
      highest(town, { tile }, grounds[name]!, at(i ? 0.02 : -0.02)),
    );
    expect(west!).toBeGreaterThan(grounds[name]!(...at(0)) + 2);
    expect(Math.abs(east! - west!)).toBeLessThan(0.02);
  });

  it('has one height on both sides of the line between two quarters', () => {
    const town = withDeck(MIDDLE);
    const shift = [CORNER[0] - MIDDLE[0], CORNER[1] - MIDDLE[1]] as const;
    const ground: HeightAt = (x, y) =>
      grounds['a hill, and a valley under it']!(x + shift[0], y + shift[1]);
    const [west, east] = [0, 1].map((quarter) =>
      highest(town, { tile: here, quarter }, ground, at(quarter ? 0.02 : -0.02, -750, MIDDLE)),
    );
    expect(west!).toBeGreaterThan(ground(...at(0, -750, MIDDLE)) + 2);
    expect(Math.abs(east! - west!)).toBeLessThan(0.02);
  });

  // Units from the line. Wider than what counts for a street, so that it was land of the tile it lies in.
  it.each([
    ['a street', '16 to 80 m west of the line', -200, -40],
    ['a street', 'past the margin of the unit in the east', -450, -320],
    ['a footbridge', '16 to 80 m west of the line', -200, -40],
    ['a footbridge', 'past the margin of the unit in the east', -450, -320],
  ])('has one height there on both sides where %s crosses a river %s', (what, _, from, to) => {
    const river: RawFeature = {
      id: 'gers-w80',
      type: 3,
      geometry: [[at(from, -1300), at(to, -1300), at(to, -900), at(from, -900)]],
      crosses: false,
      props: { class: 'river', sources: source('w80'), source_tags: '{"natural":"water"}' },
    };
    // A bridge with no street under it, of a class without doors, which would hold it where it is.
    const town = streetsRound(CORNER);
    const joints = [-1000, -500, 100, 950].map((x) => at(x, -1100));
    joints.slice(1).forEach((end, i) =>
      town.lines.push({
        id: `w8${i + 1}`,
        points: [joints[i]!, end],
        kind: what === 'a street' ? 'primary' : 'footway',
        ...(i === 1 && { levels: '[{"value":1}]' }),
      }),
    );
    town.nodes.push(...joints);
    const [dry, wet] = [undefined, { water: [river] }].map((base) =>
      FOUR.slice(0, 2).map((tile, i) =>
        highest(town, { tile }, () => 280, at(i ? 0.02 : -0.02, -1100), base, what !== 'a street')!,
      ),
    );
    // The app sets it by the water under it.
    expect(Math.abs(wet![0]! - dry![0]!)).toBeGreaterThan(0.5);
    expect(Math.abs(wet![1]! - wet![0]!)).toBeLessThan(0.02);
  });

  // The importer puts a joint of a footbridge on the ground where a path on the ground meets it.
  it.each([
    ['on flat ground', [-1000, -500, 100], false, false],
    ['over a river in a valley', [-700, -400, 100], true, true],
    ['over a dry valley', [-700, -400, -200, 100], true, false],
  ])(
    'has one height there on both sides where a path meets a footbridge past the margin, %s',
    (_, deck, valley, wet) => {
      const town = streetsRound(CORNER);
      const joints = [-1300, ...deck, 950].map((x) => at(x, -1100));
      joints.slice(1).forEach((end, i) =>
        town.lines.push({
          id: `w9${i + 1}`,
          points: [joints[i]!, end],
          kind: 'footway',
          ...(i > 0 && i < deck.length && { levels: '[{"value":1}]' }),
        }),
      );
      const path = [at(deck[1]!, -1100), at(deck[1]!, -1400)];
      town.lines.push({ id: 'w99', points: path, kind: 'footway' });
      town.nodes.push(...joints, path[1]!);
      const river: RawFeature = {
        id: 'gers-w80',
        type: 3,
        geometry: [[at(-600, -1300), at(-420, -1300), at(-420, -900), at(-600, -900)]],
        crosses: false,
        props: { class: 'river', sources: source('w80'), source_tags: '{"natural":"water"}' },
      };
      const ground: HeightAt = (x) =>
        280 - (valley ? 4 * Math.max(0, 1 - Math.abs(x - at(-300)[0]) / 300) : 0);
      const [west, east] = FOUR.slice(0, 2).map((tile, i) =>
        highest(
          town,
          { tile },
          ground,
          at(i ? 0.02 : -0.02, -1100),
          { water: wet ? [river] : [] },
          true,
        )!,
      );
      expect(Math.abs(east! - west!)).toBeLessThan(0.02);
    },
  );

  it.each([
    [640, true],
    [900, false],
  ])('is followed past a junction %i m from the unit: %s', (metres, goesOn) => {
    const town = streetsRound(CORNER);
    const levels = '[{"value":1}]';
    const x = Math.round(metres / tileFrame(FOUR[0]!).mPerUnit);
    const deck = [at(-300), at(x), at(x + 300)];
    const branch = [at(x), at(x, -450)];
    town.lines.push({ id: 'w70', points: deck.slice(0, 2), levels });
    town.lines.push({ id: 'w71', points: deck.slice(1) });
    town.lines.push({ id: 'w72', points: branch, levels });
    town.nodes.push(...deck, branch[1]!);
    const { along } = regionOf(tileFrame(FOUR[0]!), factsFor(town, FOUR[0]!));
    const reads = ([px, py]: Unit) => along.some((box) => holds(box, { x: px, y: py }));
    expect(reads(at(x - 50))).toBe(true);
    expect(reads(at(x, -600))).toBe(goesOn);
  });
});

describe('a tram track over the line', () => {
  // From 400 m west of the line to 400 m east of it: further than either margin.
  const at = (x: number, y: number): Unit => [CORNER[0] + x, CORNER[1] + y];
  const ends = [at(-1000, -750), at(1000, -750)];
  const withTram = () => {
    const town = streetsRound(CORNER);
    town.lines.push({ id: 'w40', points: ends, tram: true });
    town.nodes.push(...ends);
    return town;
  };
  /** The tracks as the units west and east of the line see them. */
  const tracks = (town: Town, base?: Base) =>
    FOUR.slice(0, 2).map((tile) => {
      const { city, toWorld } = imported(town, { tile }, base);
      return Object.values(city.rail!.tracks).map(({ form, line }) => ({
        form,
        from: Math.round(toWorld(line[0]!).x - CORNER[0]),
        to: Math.round(toWorld(line.at(-1)!).x - CORNER[0]),
      }));
    });

  it('has one bed on both sides, that of most of its length', () => {
    // A strip of grass 8 m wide under 55 % of it, most of that in the west.
    const grass: RawFeature = {
      id: 'gers-w41',
      type: 3,
      geometry: [[at(-1000, -760), at(100, -760), at(100, -740), at(-1000, -740)]],
      crosses: false,
      props: { class: 'grass', sources: source('w41'), source_tags: '{"landuse":"grass"}' },
    };
    const seen = tracks(withTram(), { landUse: [grass] });
    expect(seen).toEqual([0, 1].map(() => [{ form: 'grass', from: -1000, to: 1000 }]));
  });

  it('lies in the street on both sides, where most of it does', () => {
    // A street 2 m beside it for 85 % of its length; the unit in the east has a joint of it past its
    // margin.
    const town = withTram();
    const points = [at(-1000, -755), at(-500, -755), at(700, -755)];
    town.lines.push({ id: 'w42', points }, { id: 'w43', points: [at(-500, -755), at(-500, -860)] });
    town.nodes.push(...points, at(-500, -860));
    const seen = tracks(town);
    expect(seen).toEqual([0, 1].map(() => [{ form: 'embedded', from: -1000, to: 1000 }]));
  });
});

describe('a railway over the line', () => {
  it('is no heavier in a tile for a bridge beyond it', () => {
    // From the west end of the tile past its east edge, straight and level but for the bridge.
    const at = (x: number): Unit => [here.x * EXTENT + x, here.y * EXTENT + 1000];
    const ends = [at(100), at(4700)];
    const triangles = [false, true].map((bridge) => {
      const flags = JSON.stringify([{ values: ['is_bridge'], between: [0.9, 0.94] }]);
      const segment: RawFeature = {
        id: 'gers-w50',
        type: 2,
        geometry: [ends],
        crosses: false,
        props: {
          subtype: 'rail',
          class: 'standard_gauge',
          connectors: '[{"connector_id":"a","at":0},{"connector_id":"b","at":1}]',
          sources: source('w50'),
          ...(bridge && { rail_flags: flags, level_rules: '[{"value":1,"between":[0.9,0.94]}]' }),
        },
      };
      const connectors = ends.map((p, i): RawFeature => ({
        id: 'ab'[i]!,
        type: 1,
        geometry: [[p]],
        crosses: false,
        props: {},
      }));
      const town = factsFor(streetsRound(MIDDLE), here);
      const facts = {
        ...town,
        segments: [...town.segments, segment],
        connectors: [...town.connectors, ...connectors],
      };
      const { stats } = buildDetail(tileFrame(here), facts, [], slope, {
        ...options,
        layers: ['rail'],
      });
      expect(stats.errors).toEqual([]);
      return stats.sizes.rail!.triangles;
    });
    expect(triangles[0]).toBeGreaterThan(500);
    // Finer where it rises to the bridge; finer all along, it is 117,000.
    expect(triangles[1]).toBeLessThan(10 * triangles[0]!);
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

describe('a mast on the roof of a building of the tile beside it', () => {
  // Most of the hall is in the tile east of `here`, which draws it; the mast stands in `here`.
  const [x, y] = [CORNER[0], MIDDLE[1]];
  const east = FOUR[1]!;
  const hall = (props: RawFeature['props']): RawFeature => ({
    ...{ id: 'gers-hall', type: 3, crosses: true, props: { ...props, sources: source('w70') } },
    geometry: [
      [
        [x - 60, y - 60],
        [x + 200, y - 60],
        [x + 200, y + 60],
        [x - 60, y + 60],
      ],
    ],
  });
  const mast: RawFeature = {
    ...{ id: 'gers-mast', type: 1, crosses: false, geometry: [[[x - 30, y]]] },
    props: {
      sources: source('n71'),
      source_tags: JSON.stringify({ man_made: 'mast', height: '6' }),
    },
  };
  /** The top of the mast over the ground, metres. */
  const top = (sheets: Sheets, set?: PatchValues, props: RawFeature['props'] = {}) => {
    const frame = tileFrame(here);
    const facts = factsFor(streetsRound(MIDDLE), here, { infrastructure: [mast] });
    const header = { id: 'a', licence: 'CC0-1.0', credit: 'A', source: 'B', date: '2026-12-01' };
    const { lon, lat } = unitToLonLat(x + 70, y);
    const patches = set ? [{ ref: 'osm:way/70', anchor: [lon, lat], set }] : [];
    const { parts, stats } = buildDetail(
      frame,
      facts,
      [],
      () => 100,
      { ...options, layers: ['decor'] },
      buildingsBeside(
        frame,
        FOUR.slice(0, 2).map((tile) => ({ tile, buildings: [hall(props)], parts: [] })),
        regionOf(frame, facts),
        sheets,
        patchSet([readPatchFile(JSON.stringify({ header, patches }))]).round(here).patches,
      ).features,
    );
    expect(stats.errors).toEqual([]);
    const box = new Box3();
    for (const { layer } of parts)
      for (const group of unpack(structuredClone(layer)).layers.values()) box.expandByObject(group);
    return box.max.y - 100;
  };
  const flat = (height: number): Sheets => ({
    world: { ...worldSheet, 'height.default': height, 'roof.shape': { flat: 1 } },
  });

  it('stands as high as the rules and the patches have the roof', () => {
    expect(east.x).toBe(here.x + 1);
    const low = top(flat(10));
    expect(top(flat(25)) - low).toBeCloseTo(15, 1);
    expect(top(flat(10), { height: 30 }) - low).toBeCloseTo(20, 1);
    // Its colours are of no matter there.
    expect(top(flat(10), { wallColour: '#112233' })).toBe(low);
  });
});

describe('the trees on steep ground', () => {
  it('are as many as the app plants at most, all of them on the tile’s own ground', () => {
    // As large a tile as there is, all of it a bank of 34 degrees: the app stops at its most trees.
    const tile = tileOfUnit(...lonLatToUnit(-71.97, -13.52));
    const frame = tileFrame(tile);
    const middle: Unit = [(tile.x + 0.5) * EXTENT, (tile.y + 0.5) * EXTENT];
    const bank: HeightAt = (ux) =>
      3000 + (2 / 3) * Math.abs(((((ux * frame.mPerUnit) % 400) + 400) % 400) - 200);
    const { stats } = buildDetail(frame, factsFor(streetsRound(middle), tile), [], bank, {
      ...options,
      layers: ['trees'],
    });
    expect(stats.errors).toEqual([]);
    expect(stats.counts.trees).toBe(treeCap);
  }, 60_000);
});

describe('the places the importer makes up for demand', () => {
  const [cx, cy] = MIDDLE;
  const area = (id: string, tags: object, [w, n, e, s]: readonly number[]): RawFeature => ({
    ...{ id: `gers-${id}`, type: 3, crosses: false },
    geometry: [
      [
        [cx + w!, cy + n!],
        [cx + e!, cy + n!],
        [cx + e!, cy + s!],
        [cx + w!, cy + s!],
      ],
    ],
    props: { sources: source(id), source_tags: JSON.stringify(tags) },
  });
  // The middle of the first lies in a closed block of streets, that of the second in none.
  const homes = area('w80', { landuse: 'residential' }, [-300, -190, 200, 100]);
  const shops = area('w81', { landuse: 'retail' }, [1200, 1200, 1500, 1500]);
  const school = area('w82', { amenity: 'school' }, [300, 50, 600, 350]);
  // Its tags alone say that it is a building: the importer guesses who lives in it.
  const house = area('w84', { building: 'yes' }, [-1500, -1500, -1400, -1400]);
  // Round a yard: the importer makes a place of a car park only where it has no hole.
  const deck = area(
    'r83',
    { amenity: 'parking', parking: 'underground', access: 'private', capacity: '40' },
    [-250, -150, -150, -100],
  );
  const yard = area('r83', {}, [-220, -135, -180, -115]).geometry[0]!.reverse();
  const garage = { ...deck, geometry: [...deck.geometry, yard] };
  const town = streetsRound(MIDDLE);
  const base = { landUse: [homes, shops, school, house], infrastructure: [garage] };

  it('are taken out, and the car parks they own stay, as nobody’s', () => {
    const { city } = imported(town, { tile: here }, base);
    const kinds = () =>
      Object.values(city.places)
        .map(({ kind }) => kind)
        .filter((kind) => kind !== 'gateway' && kind !== 'parking')
        .sort();
    const garages = () => Object.values(city.parking ?? {}).filter(({ kind }) => kind === 'garage');
    const others = () => Object.values(city.parking ?? {}).length - garages().length;
    expect(kinds()).toEqual(['residential', 'residential', 'retail', 'school']);
    const mapped = garages().find(({ provenance }) => provenance.source === 'osm')!;
    expect(city.places[mapped.placeId!]!.kind).toBe('residential');
    expect(garages().length).toBeGreaterThan(1);
    const along = others();

    dropDemandPlaces(city);
    expect(kinds()).toEqual(['school']);
    // Those made up for the places are gone with them, or the city would not compile.
    expect(garages()).toEqual([mapped]);
    expect(mapped.placeId).toBeNull();
    expect(others()).toBe(along);
    expect(compile(city).ok).toBe(true);
  });

  it('are not drawn, neither their own outline nor the street block’s; a school is', () => {
    const frame = tileFrame(here);
    const { parts, stats } = buildDetail(frame, factsFor(town, here, base), [], slope, options);
    expect(stats.errors).toEqual([]);
    const triangles: Triangle[] = [];
    for (const { layer, place } of parts)
      for (const group of unpack(structuredClone(layer)).layers.values())
        group.traverse((object) => {
          if (!(object instanceof Mesh) || object.name !== 'places') return;
          const { position } = object.geometry.attributes;
          const { index } = object.geometry;
          const at = (i: number) => {
            const v = index ? index.getX(i) : i;
            return {
              x: frame.cx + (position!.getX(v) * place.scale + place.x) / frame.mPerUnit,
              y: frame.cy + (position!.getZ(v) * place.scale + place.y) / frame.mPerUnit,
            };
          };
          for (let i = 0; i < (index?.count ?? position!.count); i += 3)
            triangles.push([at(i), at(i + 1), at(i + 2)]);
        });
    /** How much of the ground round a place such a surface covers. */
    const share = (x: number, y: number) => {
      const seen = covered(triangles, [cx + x, cy + y], 20, 2);
      return seen.filter(Boolean).length / seen.length;
    };
    // In the plot and its block, in the plot alone, in the block alone; the shops; the school.
    expect(share(-50, -60)).toBe(0);
    expect(share(-50, 60)).toBe(0);
    expect(share(215, -100)).toBe(0);
    expect(share(1350, 1350)).toBe(0);
    expect(share(450, 200)).toBe(1);
  });
});

describe('the simple trees of a tile’s own view', () => {
  it('stand as one wood where two tiles meet, whatever cell their edge cuts', () => {
    const cellU = 44;
    const forest = new Uint8ClampedArray(64 * 64 * 4).fill(255);
    const places = [here, { ...here, x: here.x + 1 }, { ...here, y: here.y + 1 }].map((tile) => {
      const frame = tileFrame(tile);
      const { trees } = plantTrees(frame, forest, 64, [], () => 0, cellU, 9000);
      return Array.from({ length: trees.length / 5 }, (_, i) => ({
        x: frame.cx + trees[i * 5]! / frame.mPerUnit,
        y: frame.cy + trees[i * 5 + 2]! / frame.mPerUnit,
      }));
    });
    // Of the cells that the edge cuts, as many have their tree as of those farther in.
    const [east, south] = [(here.x + 1) * EXTENT, (here.y + 1) * EXTENT];
    const across = (at: (p: Vec2) => number, two: Vec2[][]) =>
      two.flat().filter((p) => Math.floor(at(p) / cellU) === 0).length;
    const share = (cells: number) => cells / (EXTENT / cellU);
    const cut = (edge: number) => Math.floor(edge / cellU) * cellU;
    expect(share(across(({ x }) => x - cut(east), [places[0]!, places[1]!]))).toBeGreaterThan(0.7);
    expect(share(across(({ y }) => y - cut(south), [places[0]!, places[2]!]))).toBeGreaterThan(0.7);
  });
});

describe('a tile at the date line', () => {
  const row = 8970;
  /** Where each layer of a tile's near detail lies, metres from the tile's middle, and its triangles. */
  const layersOf = (x: number, quarters?: number[]) => {
    const tile = { z: 14, x, y: row };
    const { own, facts, heightAt } = townOf(tile);
    const frame = tileFrame(tile);
    const { features } = assembleBuildings(frame, own, [], { world: worldSheet });
    const { parts, stats } = buildDetail(frame, facts, features, heightAt, {
      ...options,
      layers: detailLayers,
      quarters,
    });
    expect(stats.errors).toEqual([]);
    const boxes = new Map<string, Box3>();
    for (const { name, block, layer, place } of parts)
      for (const [part, group] of unpack(structuredClone(layer)).layers) {
        group.scale.set(place.scale, 1, place.scale);
        group.position.set(place.x, 0, place.y);
        group.updateMatrixWorld(true);
        const box = new Box3().setFromObject(group);
        if (!box.isEmpty()) boxes.set(`${name} ${block} ${part}`, box);
      }
    return boxes;
  };

  it.each([
    ['west', 0, undefined],
    ['east', 2 ** 14 - 1, undefined],
    ['west, in quarters', 0, [0, 1, 2, 3]],
    ['east, in quarters', 2 ** 14 - 1, [0, 1, 2, 3]],
  ])('has its near detail where any other of its row has it (%s)', (_, x, quarters) => {
    const there = layersOf(x, quarters);
    const other = layersOf(8000, quarters);
    expect(there.size).toBeGreaterThan(5);
    expect([...there.keys()]).toEqual([...other.keys()]);
    // A street ends 2.5 m short of the line: the importer draws it to the end of its box and no farther.
    // Its trees and the masts of its track stand elsewhere along it.
    for (const [name, box] of there)
      if (/streets|buildings|water/.test(name))
        for (const corner of ['min', 'max'] as const)
          expect(
            box[corner].distanceTo(other.get(name)![corner]),
            `${name} ${corner}`,
          ).toBeLessThan(3);
  });
});
