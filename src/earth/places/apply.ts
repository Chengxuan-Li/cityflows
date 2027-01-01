/** Brings the entries of the place files to a tile before it is built: what one building was given is
 * written on that building, and what an area changes goes along as edits of the rules. Nothing here
 * draws, and the tile it is given stays as it is. */
import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { mappedHeightM, outlineM2 } from '../../render/building-height';
import type { ContextAreaFeature } from '../../schema/city';
import { ownerOf, tileKey, type RuleEdit, type TileFeatures } from '../contract';
import { ruleEditOf, standingOf, type Decided, type Standing } from './decide';
import { inFrame, matchBuilding } from './match';
import {
  isArea,
  isBuilding,
  isModel,
  stands,
  type AreaEntry,
  type BuildingEntry,
  type Entry,
  type Filter,
  type Place,
} from './types';

export interface Told {
  entry: string;
  /** `missing`: not drawn, for no building is surely the one; `changed`: drawn, but the map's building
   * is not as it was; `not drawn`: the page cannot draw this yet. */
  what: 'missing' | 'changed' | 'not drawn';
  note: string;
}
export interface Applied {
  tile: TileFeatures;
  /** What holds for each building that an entry reaches, by its `ref`. */
  standings: Map<string, Standing>;
  told: Told[];
}

const boxOf = (ring: readonly Vec2[]) => {
  const xs = ring.map(({ x }) => x),
    ys = ring.map(({ y }) => y);
  return {
    ...{ minX: Math.min(...xs), maxX: Math.max(...xs) },
    ...{ minY: Math.min(...ys), maxY: Math.max(...ys) },
  };
};
const middleOf = (ring: readonly Vec2[]) => {
  const { minX, minY, maxX, maxY } = boxOf(ring);
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
};

const within = (n: number, [low, high]: [number, number]) => n >= low && n <= high;
export function letsThrough(only: Filter | undefined, building: ContextAreaFeature): boolean {
  const { kinds, groundM2, heightM } = only ?? {};
  if (kinds && !kinds.includes(building.sub ?? 'untagged')) return false;
  if (groundM2 && !within(outlineM2(building.rings), groundM2)) return false;
  if (!heightM) return true;
  const mapped = mappedHeightM(building);
  return mapped !== undefined && within(mapped, heightM);
}

/** Whether a tile holds ground of a place. */
export function touches(tile: Pick<TileFeatures, 'frame'>, { area }: Place): boolean {
  const { minX, minY, maxX, maxY } = boxOf(inFrame(tile.frame, area));
  // A building reaches over the edge of the tile that owns it.
  const half = tile.frame.sideM / 2 + 200;
  return minX < half && maxX > -half && minY < half && maxY > -half;
}

/** What an entry for the building decided, as the map would have said it. A value that lost to the
 * map's is the map's already. */
function written(building: ContextAreaFeature, { values }: Standing): ContextAreaFeature {
  const next: ContextAreaFeature = { ...building, sources: { ...building.sources } };
  const given = <V>(decided: Decided<V> | undefined) =>
    decided?.entry && decided.value !== undefined
      ? { value: decided.value, source: { source: `place:${decided.entry.history.id}` } }
      : undefined;
  const { sub, height, colour, material } = values;
  const plain = { sub, colour, material };
  for (const key of ['sub', 'colour', 'material'] as const) {
    const one = given(plain[key]);
    if (one)
      Object.assign(next, { [key]: one.value, sources: { ...next.sources, [key]: one.source } });
  }
  /** Storeys alone take the place of a height; a height leaves the map's storeys to the windows. */
  const measured = <T extends { heightM?: number; levels?: number }>(
    of: T,
    { heightM, levels }: { heightM?: number; levels?: number },
  ): T => {
    const made = { ...of };
    if (heightM === undefined) delete made.heightM;
    else made.heightM = heightM;
    if (levels !== undefined) made.levels = levels;
    return made;
  };
  const tall = given(height);
  if (tall) {
    Object.assign(next, measured({ heightM: next.heightM, levels: next.levels }, tall.value));
    if (tall.value.heightM === undefined) delete next.heightM;
    Object.assign(next.sources!, { heightM: tall.source, levels: tall.source });
  }

  let roof: Partial<NonNullable<ContextAreaFeature['roof']>> = { ...building.roof };
  let changed = false;
  const mark = (key: 'roof' | 'roof.colour' | 'roof.material', source: { source: string }) => {
    changed = true;
    next.sources![key] = source;
  };
  for (const key of ['shape', 'orientation', 'directionDeg', 'colour', 'material'] as const) {
    const one = given(values[`roof.${key}`] as Decided | undefined);
    if (!one) continue;
    roof = { ...roof, [key]: one.value };
    mark(key === 'colour' || key === 'material' ? `roof.${key}` : 'roof', one.source);
  }
  const rise = given(values['roof.height']);
  if (rise) {
    roof = measured(roof, rise.value);
    mark('roof', rise.source);
  }
  // The schema wants a shape; `roofShapeUnmapped` says that it is none (below).
  if (changed) next.roof = { ...roof, shape: roof.shape ?? 'flat' };
  return next;
}

/** The entries of `places` brought to one tile. */
export function applyPlaces(tile: TileFeatures, places: readonly Place[]): Applied {
  const told: Told[] = [];
  const standings = new Map<string, Standing>();
  const isBuildingFeature = (f: TileFeatures['features'][number]): f is ContextAreaFeature =>
    f.kind === 'area' && f.class === 'building' && !!f.ref;
  const buildings = tile.features.filter(isBuildingFeature);
  const entries = places.filter((place) => touches(tile, place)).flatMap((p) => p.entries);

  const reached = new Map<string, (AreaEntry | BuildingEntry)[]>();
  const reach = (building: ContextAreaFeature, entry: AreaEntry | BuildingEntry) => {
    const list = reached.get(building.ref!);
    if (list) list.push(entry);
    else reached.set(building.ref!, [entry]);
  };
  const middles = new Map(buildings.map((b) => [b, middleOf(b.rings[0]!)]));
  for (const entry of entries.filter(stands)) {
    const { id } = entry.history;
    if (isArea(entry)) {
      const corners = inFrame(tile.frame, entry.affects.area);
      // `pointInPolygon` wants the first corner again at the end.
      const outline = [...corners, corners[0]!];
      for (const building of buildings)
        if (
          pointInPolygon(middles.get(building)!, outline) &&
          letsThrough(entry.affects.only, building)
        )
          reach(building, entry);
    } else if (isBuilding(entry) || isModel(entry)) {
      const mark = entry.affects.building;
      const outline = inFrame(tile.frame, mark.outline);
      const match = matchBuilding(mark, outline, buildings);
      // Every tile near the place is asked; the one where the building stood tells what is missing.
      const home = tileKey(ownerOf(tile.tile, boxOf(outline))) === tileKey(tile.tile);
      if (!match.found) {
        if (home && !tile.partial) told.push({ entry: id, what: 'missing', note: match.note });
        continue;
      }
      if (match.note) told.push({ entry: id, what: 'changed', note: match.note });
      if (isModel(entry))
        told.push({ entry: id, what: 'not drawn', note: 'the page cannot load a model yet' });
      else {
        reach(match.found, entry);
        if (match.found.parts?.length && partsIgnore(entry))
          told.push({
            ...{ entry: id, what: 'not drawn' },
            note: 'the building is mapped in parts, which keep their own heights and roofs',
          });
      }
    } else if (junctionIn(tile, entry))
      told.push({ entry: id, what: 'not drawn', note: 'the page cannot draw a junction yet' });
  }

  if (!reached.size) return { tile, standings, told };
  const open = new Set(tile.roofShapeUnmapped);
  /** Each edit once, with the buildings it is for. */
  const edits = new Map<string, { edit: RuleEdit; refs: string[] }>();
  const features = tile.features.map((feature) => {
    const own = isBuildingFeature(feature) && reached.get(feature.ref!);
    if (!own) return feature;
    const ref = feature.ref!;
    const standing = standingOf(feature, own, open.has(ref));
    standings.set(ref, standing);
    const edit = ruleEditOf(standing);
    if (edit) {
      const key = JSON.stringify(edit);
      const group = edits.get(key);
      if (group) group.refs.push(ref);
      else edits.set(key, { edit, refs: [ref] });
    }
    const made = written(feature, standing);
    if (standing.values['roof.shape']?.value !== undefined) open.delete(ref);
    else if (made.roof && !feature.roof) open.add(ref);
    return made;
  });
  const made: TileFeatures = { ...tile, features };
  if (open.size) made.roofShapeUnmapped = [...open];
  else delete made.roofShapeUnmapped;
  if (edits.size) made.edits = [...edits.values()];
  return { tile: made, standings, told };
}

const partsIgnore = ({ edit: { set = {} } }: BuildingEntry) =>
  set.heightM !== undefined || set.levels !== undefined || set.roof !== undefined;

function junctionIn({ frame }: TileFeatures, entry: Entry) {
  if (!('junction' in entry.affects)) return false;
  const [{ x, y }] = inFrame(frame, [entry.affects.junction.at]) as [Vec2];
  const half = frame.sideM / 2;
  return x >= -half && x < half && y >= -half && y < half;
}
