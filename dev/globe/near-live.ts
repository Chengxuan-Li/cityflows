// Prototype (not for main): what an imported city tells the buildings of its near detail
// (near-summary.ts).
import type { Vec2 } from '../../src/geo/vec2';
import type { CompiledCity } from '../../src/network';
import { isCliff } from '../../src/render/landforms';
import type { CityGeometry } from '../../src/render/types';
import { liftCanopies } from '../../src/render3d/footbridges';
import { buildContext } from '../../src/render3d/context';
import { buildingBase } from '../../src/render3d/footing';
import { gradedGround, type cityHeights } from '../../src/render3d/heights';
import { buildStructures } from '../../src/render3d/structures';
import { createTerrain, terrainHeights, type Terrain } from '../../src/render3d/terrain';
import type { ContextFeature } from '../../src/schema/city';
import type { Houses } from './houses';
import { cliffBox, decorBuilders, drawsOf } from './near-buildings';
import type { Bench } from './near-part';
import { terrainOf, type CutSummary, type Summary } from './near-summary';
import { boxOf, meets, type Box, type Region } from './units';

export type Heights = ReturnType<typeof cityHeights>;

/** A path is an elevator's if it ends this near its outline, or its place, metres. The app asks for 0.3 round
 * an outline (src/render3d/elevators.ts `elevatorLandings`), and round a place for the same of the shaft that
 * it draws there: a square of 1.6 m, turned any way, so 1.4 from the place. */
const LIFT_M = 2;

type Boxed = ReturnType<typeof boxOf>;
const holdsIn = ({ minX, minY, maxX, maxY }: Boxed, { x, y }: { x: number; y: number }, by = 0) =>
  x >= minX - by && x <= maxX + by && y >= minY - by && y <= maxY + by;

/** The mapped paths that end at an elevator: a building or a part of one that is mapped as such, or one that
 * is mapped as a place, with the outline of the building it stands in. */
function walksAt(
  city: CompiledCity,
  land: readonly ContextFeature[],
  { all }: Houses,
): Summary['walks'] {
  const lifts = land.flatMap((f) => (f.kind === 'point' && f.class === 'elevator' ? [f.pos] : []));
  const boxes = lifts.map((pos) => boxOf([pos]));
  for (const { sub, rings, parts = [] } of all) {
    const box = boxOf(rings[0]!);
    if (sub === 'elevator' || lifts.some((pos) => holdsIn(box, pos))) boxes.push(box);
    for (const part of parts) if (part.sub === 'elevator') boxes.push(boxOf(part.rings[0]!));
  }
  if (!boxes.length) return [];
  return city.walk.links
    .filter(
      ({ generated, line }) =>
        !generated &&
        boxes.some((box) => [line[0]!, line.at(-1)!].some((end) => holdsIn(box, end, LIFT_M))),
    )
    .map(({ line, layer }) => ({ line, layer }));
}

/** What is cut from the ground near a cliff: its rock leaves that out. The buildings are not here. */
function cutsAt(terrain: Terrain, land: readonly ContextFeature[]): Summary['cuts'] {
  const cliffs = land.flatMap((f) => (isCliff(f) ? [cliffBox(f)] : []));
  if (!cliffs.length) return [];
  return terrain.patches
    .filter(({ building, bounds: { minX, minY, maxX, maxY } }) => {
      return !building && cliffs.some((cliff) => meets(cliff, [minX, minY, maxX, maxY]));
    })
    .map(({ rings }) => rings);
}

/** `source`: the city as it is drawn, `houses` among its features (detail.ts). */
export function summaryOf(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  region: Region,
  houses: Houses,
): Summary {
  const { origin, scale } = source.geo!;
  const features = source.context?.features ?? [];
  const land = features.filter((f) => !(f.kind === 'area' && f.class === 'building'));
  const canopies = new Map<string, number>();
  liftCanopies(city, source, heights, features).forEach((feature, i) => {
    if (feature === features[i] || feature.kind !== 'area') return;
    if (houses.drawn.has(feature.ref)) canopies.set(feature.ref!, feature.minHeightM!);
  });
  return {
    geo: { origin, scale },
    ...(source.country && { country: source.country }),
    ...{ region, terrain: heights.terrain, land, canopies },
    lines: Object.values(source.roads ?? {}).map(({ centerline }) => centerline),
    walks: walksAt(city, land, houses),
    cuts: cutsAt(heights.terrain, land),
    rail: !!city.rail,
    airport: !!source.airport,
  };
}

// --- What lies round the tile ---------------------------------------------------------------------

/** The buildings of a block read what lies within this of them, and of the block, metres: no rule of the
 * app reaches further than the 60 m within which a garage has a street (garage-doors.ts). */
const ROUND_M = 60;

const grown = (points: readonly Vec2[], by: number): Box => {
  const { minX, minY, maxX, maxY } = boxOf(points);
  return [minX - by, minY - by, maxX + by, maxY + by];
};

/** Whether the buildings and their half of the decor read a feature of the land: `far`, wherever it is. A
 * mast's guys and a power line's wires go by all of them, and a yard's gear is shared out among all. */
function isRead(f: ContextFeature): 'far' | boolean {
  if (f.class.startsWith('power_') || f.class === 'structure' || f.sub === 'substation')
    return 'far';
  if (f.kind === 'area') return true;
  if (f.class === 'landform') return ['cliff', 'rock', 'stone'].includes(f.sub ?? '');
  return f.kind === 'point'
    ? f.class === 'elevator'
    : ['rail', 'tram', 'weir', 'dam', 'lock_gate', 'city_wall', 'city_gate'].includes(f.class);
}

/** The nodes of a grid that are read of a terrain, as `createTerrain` reads them. */
function recorder({ grid, groundAt, surfaceAt }: Terrain) {
  const { cols, rows, cellM, originM } = grid!;
  const read = new Set<number>();
  const clamp = (n: number, most: number) => Math.max(0, Math.min(most, n));
  const note = (x: number, y: number) => {
    const col = Math.floor((x - originM.x) / cellM),
      row = Math.floor((y - originM.y) / cellM);
    // `groundAt` keeps to the last whole cell, `surfaceAt` to the last node.
    for (const [c, r] of [
      [clamp(col, cols - 2), clamp(row, rows - 2)],
      [clamp(col, cols - 1), clamp(row, rows - 1)],
      [clamp(col + 1, cols - 1), clamp(row + 1, rows - 1)],
    ] as const)
      for (const dy of [0, 1])
        for (const dx of [0, 1])
          read.add(Math.min(rows - 1, r + dy) * cols + Math.min(cols - 1, c + dx));
  };
  const terrain: Terrain = {
    grid,
    patches: [],
    groundAt: (x, y) => (note(x, y), groundAt(x, y)),
    surfaceAt: (x, y) => (note(x, y), surfaceAt(x, y)),
  };
  return { terrain, read };
}

/** Cuts a summary to what the buildings of its block and their half of the decor read, whatever an edit
 * makes of those: their outlines stay. */
export function cutSummary(
  city: CompiledCity,
  summary: Summary,
  houses: Houses,
  bench: Pick<Bench, 'limits' | 'inBlock'>,
): CutSummary {
  const { limits } = bench;
  const isDrawn = drawsOf(bench, houses);
  const corners = [
    { x: limits.minX, y: limits.minY },
    { x: limits.maxX, y: limits.maxY },
  ];
  // A part of a building may reach out of its outline.
  const drawn = houses.all
    .filter(isDrawn)
    .flatMap((house) => [house, ...(house.parts ?? [])].flatMap(({ rings }) => rings[0]!));
  const window = grown([...corners, ...drawn], ROUND_M);
  const near = (points: readonly Vec2[]) => meets(boxOf(points), window);
  const land = summary.land.filter((f) => {
    const read = isRead(f);
    if (read !== true) return read === 'far';
    return near(f.kind === 'point' ? [f.pos] : f.kind === 'area' ? f.rings[0]! : f.line);
  });

  const { terrain } = summary;
  const grid = terrain.grid!;
  const { cols, rows, cellM, baseM, originM } = grid;
  // Of what stands or runs far off, the ground that its own makers read; and that under a building which a
  // mast may stand on.
  const { terrain: listening, read } = recorder(terrain);
  const features = [...land, ...houses.all];
  const listen = (make: () => unknown) => {
    try {
      make();
    } catch {
      // What it read until then is kept. The buildings' half runs the same maker on the same features, with
      // its own stage to say what failed; and should an edit let it get further there, the ground that is
      // missing is an error of that stage (`terrainOf`).
    }
  };
  for (const make of Object.values(decorBuilders))
    listen(() => make(features, listening, summary.cuts));
  // A mast on a roof has its guys there, and on the ground once an edit lowers the house.
  listen(() => buildStructures(land, listening));
  // A city wall or a gate goes as far as it goes past the block that draws it.
  const walls = land.filter((f) => f.kind === 'line' && isDrawn(f));
  listen(() => buildContext(walls, listening, false));
  const masts = land.flatMap((f) => (f.kind === 'point' && f.class === 'structure' ? [f.pos] : []));
  for (const { rings } of houses.all) {
    const box = boxOf(rings[0]!);
    if (masts.some((pos) => holdsIn(box, pos))) buildingBase(rings, listening);
  }
  // The cells that the window touches, with those round them.
  const clamp = (n: number, most: number) => Math.max(0, Math.min(most, n));
  const box: Box = [
    clamp(Math.floor((window[0] - originM.x) / cellM) - 1, cols - 2),
    clamp(Math.floor((window[1] - originM.y) / cellM) - 1, rows - 2),
    clamp(Math.ceil((window[2] - originM.x) / cellM) + 1, cols - 1),
    clamp(Math.ceil((window[3] - originM.y) / cellM) + 1, rows - 1),
  ];
  // The terrain does not give its nodes' heights as they are: they are worked out once more.
  const raw = terrainHeights(grid);
  const all = gradedGround(city, createTerrain(grid, [], raw), raw);
  const [west, north, east, south] = box;
  const width = east - west + 1;
  const heights = new Float64Array(width * (south - north + 1));
  for (let row = north; row <= south; row++)
    heights.set(all.subarray(row * cols + west, row * cols + east + 1), (row - north) * width);
  const isIn = (at: number) => {
    const col = at % cols,
      row = Math.floor(at / cols);
    return col >= west && col <= east && row >= north && row <= south;
  };
  const at = Uint32Array.from([...read].filter((node) => !isIn(node))).sort();
  const more = { at, heights: Float64Array.from(at, (node) => all[node]!) };
  const ground = { cols, rows, cellM, baseM, originM, box, heights, more };
  return {
    ...summary,
    ...{ ground, terrain: terrainOf(ground), land },
    lines: summary.lines.filter(near),
    // Of the cliffs that are kept.
    cuts: cutsAt(terrain, land),
  };
}
