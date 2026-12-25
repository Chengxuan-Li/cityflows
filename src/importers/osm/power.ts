import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { Diagnostic } from '../../network';
import type { ContextAreaFeature, ContextFeature } from '../../schema';
import { polygonSources } from './buildings';
import { clipPart, type Bounds } from './clip';
import type { OsmData, OsmTags } from './parse';
import { osmRef } from './ref';

/** What importContext lends the power importer: its bounds snapped to 0.1 m, a node's rounded
 * position inside them, a polygon source's clipped rings, the building outlines and its
 * measurement parser. */
export interface PowerHelpers {
  snapped: Bounds;
  pointAt: (id: number) => Vec2 | undefined;
  areas: (source: ReturnType<typeof polygonSources>[number]) => { rings: Vec2[][]; ref: string }[];
  buildings: readonly { feature: ContextAreaFeature }[];
  /** The indices of `buildings` whose box meets the box from `min` to `max`. */
  buildingBoxes: (min: Vec2, max: Vec2) => number[];
  measurement: (value: string | undefined) => number | undefined;
}

const building = (tag: OsmTags) => !!tag.building && tag.building !== 'no';
const hidden = new Set(['underground', 'underwater', 'indoor']);
/** The conductors to a bundle by the `wires` tag's name. */
const bundles: Record<string, number> = {
  single: 1,
  double: 2,
  triple: 3,
  quad: 4,
  quadruple: 4,
  quintuple: 5,
  sextuple: 6,
};

const numbers = (value: string | undefined) =>
  (value ?? '')
    .split(';')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
/** The highest of a `;` list of volts, in kV. */
export function voltageKv(value: string | undefined): number | undefined {
  const volts = numbers(value);
  return volts.length ? Math.max(...volts) / 1000 : undefined;
}
/** The sum of a `;` list of whole numbers (`cables`, `circuits`). */
function total(value: string | undefined): number | undefined {
  const list = numbers(value).filter(Number.isInteger);
  return list.length ? list.reduce((sum, n) => sum + n, 0) : undefined;
}
const atMost = (n: number | undefined, max: number) =>
  n !== undefined && n <= max ? n : undefined;
/** The largest bundle in a `;` list of `wires` values. */
function bundleOf(value: string | undefined): number | undefined {
  const list = (value ?? '')
    .split(';')
    .map((part) => bundles[part.trim().toLowerCase()])
    .filter((n) => n !== undefined);
  return list.length ? Math.max(...list) : undefined;
}

/** A power line as drawn: `power=line|minor_line`, above ground, not a yard's own busbar or bay. */
export const keptLine = (tag: OsmTags) =>
  (tag.power === 'line' || tag.power === 'minor_line') &&
  !hidden.has(tag.location ?? '') &&
  tag.line !== 'busbar' &&
  tag.line !== 'bay';

/** The metres within which a substation node is the pole it hangs on (a pole-mounted station). */
const poleMountedM = 3;

/**
 * Power lines with their supports, substation yards, kiosk substations and the transformers in the
 * yards (query version 17). A line keeps every vertex (each is a support or a bend; simplifying
 * would drop towers on a straight run), rounded to 0.1 m and clipped to the bounds. Its supports
 * are the `power=tower|portal|pole` nodes on it, one point each. A substation with a `building`
 * tag stays a building (importContext); an area without one is a yard (`landuse`, `sub:
 * 'substation'`); a node is a kiosk unless it stands in a building outline or on a support. A
 * transformer node is kept only inside a yard.
 */
export function importPower(
  data: OsmData,
  positions: Map<number, Vec2>,
  { snapped, pointAt, areas, buildings, buildingBoxes, measurement }: PowerHelpers,
  diagnostics: Diagnostic[],
): ContextFeature[] {
  const features: ContextFeature[] = [];
  const supportIds = new Set<number>();
  let underground = 0;
  for (const way of data.way) {
    const tag = way.tag;
    if (tag.power !== 'line' && tag.power !== 'minor_line') continue;
    if (hidden.has(tag.location ?? '')) underground++;
    if (!keptLine(tag)) continue;
    for (const id of way.nd) supportIds.add(id);
    const kv = voltageKv(tag.voltage),
      // A conductor count past any real line is a mistyped tag: dropped, the line kept.
      cables = atMost(total(tag.cables), 24),
      circuits = atMost(total(tag.circuits), 12),
      bundle = bundleOf(tag.wires);
    let run: Vec2[] = [];
    const flush = () => {
      for (const part of clipPart(
        run.map((pos, i) => ({ key: String(i), pos })),
        snapped,
        'power',
        new Set(),
      )) {
        const line = part.points
          .map(({ pos }) => ({ x: Math.round(pos.x * 10) / 10, y: Math.round(pos.y * 10) / 10 }))
          .filter((p, i, a) => !i || p.x !== a[i - 1]!.x || p.y !== a[i - 1]!.y);
        if (line.length < 2) continue;
        features.push({
          kind: 'line',
          class: 'power_line',
          line,
          ref: osmRef('way', way.id),
          sub: tag.power,
          ...(kv !== undefined && { voltageKv: kv }),
          ...(cables !== undefined && { cables }),
          ...(circuits !== undefined && { circuits }),
          ...(bundle !== undefined && { bundle }),
        });
      }
      run = [];
    };
    // Missing nodes break a line rather than drawing a span across the gap.
    for (const id of way.nd) {
      const p = positions.get(id);
      if (p) run.push(p);
      else flush();
    }
    flush();
  }
  const supports: Vec2[] = [];
  for (const node of data.node) {
    const power = node.tag.power;
    if (!supportIds.has(node.id) || (power !== 'tower' && power !== 'portal' && power !== 'pole'))
      continue;
    const pos = pointAt(node.id);
    if (!pos) continue;
    supports.push(pos);
    const sub = (power === 'pole' ? node.tag.material : node.tag.design)?.toLowerCase();
    const structure = node.tag.structure?.toLowerCase();
    const heightM = measurement(node.tag.height);
    features.push({
      kind: 'point',
      class: `power_${power}`,
      pos,
      ref: osmRef('node', node.id),
      ...(sub && { sub }),
      ...(structure && { structure }),
      ...(heightM !== undefined && { heightM }),
    });
  }
  const yards: Vec2[][] = [];
  for (const source of polygonSources(
    data,
    (tag) => tag.power === 'substation' && !building(tag),
  )) {
    const kv = voltageKv(source.tag.voltage);
    for (const { rings, ref } of areas(source)) {
      yards.push(rings[0]!);
      features.push({
        kind: 'area',
        class: 'landuse',
        sub: 'substation',
        rings,
        ref,
        ...(kv !== undefined && { voltageKv: kv }),
      });
    }
  }
  let poleMounted = 0;
  for (const node of data.node) {
    const power = node.tag.power;
    if (power !== 'substation' && power !== 'transformer') continue;
    const pos = pointAt(node.id);
    if (!pos) continue;
    if (power === 'transformer') {
      if (yards.some((ring) => pointInPolygon(pos, ring)))
        features.push({
          kind: 'point',
          class: 'power_transformer',
          pos,
          ref: osmRef('node', node.id),
        });
      continue;
    }
    if (buildingBoxes(pos, pos).some((i) => pointInPolygon(pos, buildings[i]!.feature.rings[0]!)))
      continue;
    if (supports.some((p) => Math.hypot(p.x - pos.x, p.y - pos.y) <= poleMountedM)) {
      poleMounted++;
      continue;
    }
    const sub = node.tag.substation;
    features.push({
      kind: 'point',
      class: 'power_substation',
      pos,
      ref: osmRef('node', node.id),
      ...(sub && { sub }),
    });
  }
  const left = [
    underground && `${underground} underground power ${underground === 1 ? 'line' : 'lines'}`,
    poleMounted &&
      `${poleMounted} pole-mounted ${poleMounted === 1 ? 'substation' : 'substations'}`,
  ].filter(Boolean);
  if (left.length)
    diagnostics.push({
      severity: 'warning',
      code: 'osm_unsupported_tag',
      refs: [],
      message: `Left out ${left.join(' and ')}`,
    });
  return features;
}
