// Prototype (not for main): a block's city as the app's generators take one, made of its summary
// (near-summary.ts): the network, how high it lies, and the land. It has what the generators that
// near-local.ts calls read of a city, and no more: one that asks for something else finds nothing there, and
// its stage fails.
import Flatbush from 'flatbush';
import {
  cumulativeLengths,
  pointAtDistance,
  preparePolygon,
  prepareRing,
  ringsOverlap,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { CompiledCity } from '../../src/network';
import { allotmentLayouts, type AllotmentLayout } from '../../src/render/allotments';
import type { CityGeometry } from '../../src/render/types';
import { liftCanopies } from '../../src/render3d/footbridges';
import {
  gradeAt,
  levelRoad,
  pierEmbedM,
  waterUnder,
  type RoadHeight,
} from '../../src/render3d/heights';
import { copiedFrom } from '../../src/render3d/mapped-source';
import type { ContextFeature } from '../../src/schema/city';
import { gridOf, type RoadProfile, type Summary } from './near-summary';
import type { Heights } from './near-live';
import { boxOf } from './units';

/** Something of the app's of which only what is said here is there. */
const part = <T>(of: object) => of as unknown as T;
/** Things by their names. Where a name is looked up that none of them has, there is nothing: not what every
 * object has. The names of the roads come from the summary, and may be any. */
const byName = <T>(entries: (readonly [name: string, thing: T])[]): Record<string, T> =>
  Object.setPrototypeOf(Object.fromEntries(entries), null) as Record<string, T>;
const listed = <T>(name: string, items: readonly T[]) =>
  byName(items.map((item, i) => [`${name}${i}`, item]));

/** The land with the water beside the block as well: for the heights. */
export function withWaters(
  land: readonly ContextFeature[],
  waters: readonly ContextFeature[],
): ContextFeature[] {
  const known = new Set(waters.map(({ ref }) => ref));
  return [...land.filter(({ ref }) => !known.has(ref)), ...waters];
}

/** How a road lies, as the app has it (src/render3d/heights.ts `cityHeights`, on terrain). A test holds it, what
 * a footbridge spans and `foundationAt` against the app's (tests/dev/globe-near-copies.test.ts). */
function heightOf(
  profile: RoadProfile,
  { grade, from: a, to: b }: Summary['roads'][number],
  { nodes, terrain }: Summary,
): RoadHeight {
  const { along, startM, spans, ...rest } = profile;
  const height: RoadHeight = { ...rest };
  const { lengthM } = height;
  const part = (s: number) => Math.max(0, Math.min(1, s / lengthM));
  if (spans) {
    const { from, to } = spans;
    return { ...height, ground: (s) => from + (to - from) * part(s), spans: true };
  }
  const cumulative = cumulativeLengths(along);
  const at = (s: number) => {
    const p = pointAtDistance(along, cumulative, s + startM);
    return terrain.groundAt(p.x, p.y);
  };
  const endAt = (node: number, s: number) => {
    const { pos, grade } = nodes[node]!;
    return grade ? terrain.groundAt(pos.x, pos.y) : at(s);
  };
  const from = endAt(a, 0),
    to = endAt(b, lengthM);
  const amplitude = Math.max(
    ...[height.deckM, height.fromM, height.toM].map(Math.abs),
    ...(height.lift ?? []),
  );
  const level = levelRoad(height);
  const blend = (s: number) =>
    amplitude ? Math.min(1, Math.abs(gradeAt(height, s)) / amplitude) : 0;
  height.ground = amplitude
    ? (s) => at(s) * (1 - blend(s)) + (from + (to - from) * part(s)) * blend(s)
    : at;
  if (grade === 0) {
    height.crossfall = (s, p) => (terrain.surfaceAt(p.x, p.y) - at(s)) * (1 - blend(s));
    if (level) height.surface = (p) => terrain.surfaceAt(p.x, p.y);
  }
  return height;
}

/** The height along a footbridge that spans the ground: straight between even steps. */
const spanOf = (heights: Float64Array, lengthM: number) => {
  const count = heights.length - 1,
    step = lengthM / count;
  return (s: number) => {
    const x = Math.max(0, Math.min(count, s / step));
    const i = Math.min(count - 1, Math.floor(x));
    return heights[i]! + (heights[i + 1]! - heights[i]!) * (x - i);
  };
};

function heightsOf(summary: Summary): Heights {
  const { terrain, walkLinks, walkNodes } = summary;
  const having = (is: (link: Summary['walkLinks'][number]) => boolean) =>
    new Set(walkLinks.flatMap((link, i) => (is(link) ? [i] : [])));
  let water: ReturnType<typeof waterUnder> | undefined;
  return part({
    terrain,
    nodes: summary.nodes.map(({ heightM }) => heightM),
    roads: summary.roads.map((road) => road.height && heightOf(road.height, road, summary)),
    walks: walkLinks.map(({ lift }) => lift),
    walkGround: walkLinks.map(({ spans, lengthM }) => spans && spanOf(spans, lengthM)),
    walkNodeGround: walkNodes.map(({ groundM }) => groundM),
    walkNodeLift: walkNodes.map(({ liftM }) => liftM),
    bankDips: having(({ dips }) => dips),
    rampLinks: having(({ climbs }) => climbs),
    // On terrain the view keeps the water at the ground.
    waterAt: () => undefined,
    foundationAt: (x: number, y: number) => {
      water ??= waterUnder(withWaters(summary.land, summary.waters), false, terrain);
      const ground = terrain.groundAt(x, y);
      const wet = water.at({ x, y });
      return wet ? ground + Math.min(0, wet.levelM) - pierEmbedM : ground;
    },
  } satisfies Partial<Record<keyof Heights, unknown>>);
}

/** The compiled network. Each road has one lane, as wide as all of its own; and a lane of no length is
 * there for each entrance. */
function networkOf(summary: Summary): CompiledCity {
  const { nodes, roads, entrances, strips, walkNodes, walkLinks, airside } = summary;
  const { tracks, platforms, islands } = summary;
  const shapes = platforms.map(({ layer, ring, line }) => ({
    layer,
    shape: ring ? { kind: 'polygon', ring } : { kind: 'line', line },
  }));
  return part({
    nodes: nodes.map(({ pos, grade, outline }, idx) => ({ idx, pos, grade, outline })),
    roads: roads.map((road, idx) => {
      const { id, class: roadClass, corridor = null, from, to, grade, surface, height } = road;
      return {
        ...{ idx, id, roadClass, corridorId: corridor, from, to, grade, surface, lanes: [idx] },
        ...(height && { reference: height.along, stations: [height.startM] }),
      };
    }),
    lanes: [
      ...roads.map(({ lane = [], widthM }, road) => ({ road, polyline: lane, widthM })),
      ...entrances.map(({ pos, road }) => ({ road, polyline: [pos], cumulative: [0], widthM: 0 })),
    ],
    connectors: entrances.map((_, i) => ({ lane: roads.length + i, positionM: 0 })),
    strips: strips.map((polygon) => ({ polygon })),
    parking: [],
    walk: {
      nodes: walkNodes.map(({ pos, layer, links }, idx) => ({ idx, pos, layer, links })),
      links: walkLinks.map((link, idx) => ({
        ...{ ...link, idx, id: `w${idx}` },
        cumulative: cumulativeLengths(link.line),
      })),
    },
    ...(summary.rail && {
      rail: {
        ...{ tracks, platforms: shapes },
        tramStops: islands.map(({ ring, layer }) => ({
          layer,
          platform: { kind: 'generated', ring },
        })),
      },
    }),
    ...(airside && {
      airside: {
        ...airside,
        index: {
          node: new Map(airside.nodes.map(({ id }, i) => [id, i])),
          edge: new Map(airside.edges.map(({ id }, i) => [id, i])),
          stand: new Map(airside.stands.map(({ id }, i) => [id, i])),
        },
      },
    }),
  });
}

/** The city as it is mapped, with these `features` of the land. */
function sourceOf(summary: Summary, features: ContextFeature[]): CityGeometry {
  const { geo, country, streets, shut, paths, airport, ground } = summary;
  return part({
    ...{ geo, country, airport, places: {} },
    terrain: gridOf(ground),
    context: { features },
    nodes: byName(
      streets.map(({ node }, i) => [
        `n${i}`,
        { provenance: { osmIds: node === undefined ? [] : [node] } },
      ]),
    ),
    roads: byName(
      streets.map(({ id, line, offsetM, widthsM, way }, i) => [
        id,
        {
          ...{ id, from: `n${i}`, centerline: line, lateralOffsetM: offsetM },
          lanes: widthsM.map((widthM) => ({ widthM })),
          // Their stripes are among what is `shut`.
          crossings: { start: false, end: false },
          provenance: { osmIds: way === undefined ? [] : [way] },
        },
      ]),
    ),
    parking: listed(
      'p',
      shut.map((ring) => ({ kind: 'lot', shape: { kind: 'polygon', ring } })),
    ),
    walk: { nodes: {}, links: listed('w', paths) },
  } satisfies { [K in keyof CityGeometry]: unknown });
}

/** All of it. `features`: the land and the buildings as they are drawn. */
export function cityOf(summary: Summary, features: ContextFeature[]) {
  const city = networkOf(summary),
    heights = heightsOf(summary),
    source = sourceOf(summary, features);
  // The paths that a footbridge is made of are others than the mapped ones: these have their names in the
  // network. It stands on them as they are drawn, without a building.
  const { walkLinks: links } = summary;
  const land: CityGeometry = { ...source, context: { features: summary.land } };
  const bridged: CityGeometry = { ...source, walk: part({ nodes: {}, links: listed('w', links) }) };
  copiedFrom(bridged, land);
  return {
    ...{ city, heights, source, bridged },
    /** The city as it is mapped, with other features. */
    withFeatures: (other: ContextFeature[]): CityGeometry => ({
      ...source,
      context: { features: other },
    }),
    /** The buildings on posts that are the canopy of a footbridge, by their refs, and how high they stand
     * over it. */
    canopies: () =>
      new Map(
        links.length
          ? liftCanopies(city, bridged, heights, features).flatMap((feature, i) =>
              feature !== features[i] && feature.kind === 'area'
                ? [[feature.ref, feature.minHeightM!] as const]
                : [],
            )
          : [],
      ),
  };
}
export type Plots = ReadonlyMap<ContextFeature, AllotmentLayout>;

/** The plots of the allotments by their sites, as the ground has laid them out. A mapped building stands in
 * for the shed of its plot, as it does in the app (src/render/allotments.ts); all else stays. */
export function plotsWith({ plots, land }: Summary, features: readonly ContextFeature[]): Plots {
  if (!plots.length) return new Map();
  const buildings = features.flatMap((f) =>
    f.kind === 'area' && f.class === 'building' ? [prepareRing(f.rings[0]!)] : [],
  );
  const index = new Flatbush(Math.max(1, buildings.length));
  for (const { box } of buildings) index.add(box.minX, box.minY, box.maxX, box.maxY);
  if (!buildings.length) index.add(Infinity, Infinity, Infinity, Infinity);
  index.finish();
  const isBuilt = (ring: Vec2[]) => {
    const plot = prepareRing(ring);
    const { minX, minY, maxX, maxY } = plot.box;
    return index
      .search(minX, minY, maxX, maxY)
      .some((i) => buildings[i] && ringsOverlap(plot, buildings[i], 0));
  };
  return new Map(
    plots.map(({ site, layout }) => [
      land[site]!,
      {
        ...layout,
        plots: layout.plots.map((plot) =>
          plot.sheds.some(({ kind }) => kind !== 'greenhouse') && isBuilt(plot.ring)
            ? { ...plot, sheds: plot.sheds.filter(({ kind }) => kind === 'greenhouse') }
            : plot,
        ),
      },
    ]),
  );
}

/** A list of the same features for which the app has these plots. It lays them out for a list when it is
 * first asked, round the houses, and keeps that: so it is asked while there is nothing in it. That is how the
 * app does it, and no promise of its: so it is asked once more. */
export function laidOutBy(plots: Plots, features: readonly ContextFeature[]): ContextFeature[] {
  const list: ContextFeature[] = [];
  const kept = () => allotmentLayouts({ context: { features: list } } as unknown as CityGeometry);
  const layouts = kept();
  for (const [site, layout] of plots) if (site.kind === 'area') layouts.set(site, layout);
  list.push(...features);
  if (kept() !== layouts) throw new Error('the app does not keep the layouts that it hands out');
  return list;
}

export type LocalCity = ReturnType<typeof cityOf>;

/** Whether the ground is open at a place: over a railway's cutting, or the ramp of a tunnel. */
export function openedOf({ cuttings, trenches }: Summary) {
  // Of the outlines of one thing those of its holes are among them.
  const tests = [cuttings, trenches].map((rings) =>
    rings.map((ring) => ({ box: boxOf(ring), holds: preparePolygon([...ring, ring[0]!]) })),
  );
  return (p: Vec2) =>
    tests.some(
      (rings) =>
        rings.filter(
          ({ box, holds }) =>
            p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY && holds(p),
        ).length %
          2 ===
        1,
    );
}
