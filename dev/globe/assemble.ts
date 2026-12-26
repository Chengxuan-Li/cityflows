// Prototype (not for main): one tile's buildings as CityFlows context features. Pieces a tile edge
// cut are joined by id, each building is drawn by one tile only, and a sheet fills what the tiles
// leave open. No DOM, no three.js.
import type { BuildingPart, ContextAreaFeature, RoofShape } from '../../src/schema/city';
import type { Vec2 } from '../../src/geo/vec2';
import {
  EXTENT,
  bboxOf,
  factsOf,
  joinPieces,
  ownerOf,
  polygonsOf,
  refOf,
  toLocal,
  unitToLonLat,
  type BuildingFacts,
  type RawFeature,
  type TileFrame,
  type TileId,
  type Unit,
} from './overture';
import { drawnAs, resolve, scopeAt, type Resolved, type Sheets } from './sheets';

export interface TileBuildings {
  buildings: RawFeature[];
  parts: RawFeature[];
}

/** What a click on a building shows, and what the count of changes compares. */
export interface Pick {
  ref: string;
  gers: string;
  name?: string;
  dataset: string;
  updated?: string;
  /** minX, minY, maxX, maxY in the tile's frame, metres. */
  box: [number, number, number, number];
  /** The outer ring, x and y in turn. */
  ring: number[];
  /** Its top over the ground, roughly (the roof on a floor count is taken as 4 m). */
  topM: number;
  facts: BuildingFacts;
  why: Resolved['why'];
  scope?: string;
  drawn: string;
  parts: number;
}

/** The neighbours a tile needs to complete the buildings its edges cut, as offsets. */
export function neighboursNeeded(tile: TileId, own: TileBuildings): [number, number][] {
  const x0 = tile.x * EXTENT,
    y0 = tile.y * EXTENT;
  const needed = new Set<string>();
  for (const feature of [...own.buildings, ...own.parts]) {
    if (!feature.crosses) continue;
    const box = bboxOf(feature.geometry);
    const dxs = [0],
      dys = [0];
    if (box.minX <= x0) dxs.push(-1);
    if (box.maxX >= x0 + EXTENT) dxs.push(1);
    if (box.minY <= y0) dys.push(-1);
    if (box.maxY >= y0 + EXTENT) dys.push(1);
    for (const dx of dxs) for (const dy of dys) if (dx || dy) needed.add(`${dx},${dy}`);
  }
  return [...needed].map((key) => key.split(',').map(Number) as [number, number]);
}

const closedRing = (frame: TileFrame, ring: Unit[]): Vec2[] => {
  const points = ring.map((p) => toLocal(frame, p));
  points.push({ ...points[0]! });
  return points;
};

const ringArea = (ring: Vec2[]) => {
  let sum = 0;
  for (let i = 1; i < ring.length; i++)
    sum += (ring[i - 1]!.x - ring[i]!.x) * (ring[i - 1]!.y + ring[i]!.y);
  return Math.abs(sum) / 2;
};

const roofOf = (facts: BuildingFacts, shape: string): ContextAreaFeature['roof'] => ({
  shape: shape as RoofShape,
  ...(facts.roofHeightM !== undefined && { heightM: facts.roofHeightM }),
  ...(facts.roofColour && { colour: facts.roofColour }),
  ...(facts.roofMaterial && { material: facts.roofMaterial }),
  ...(facts.roofOrientation && { orientation: facts.roofOrientation }),
  ...(facts.roofDirectionDeg !== undefined && { directionDeg: facts.roofDirectionDeg }),
});

export function assembleBuildings(
  frame: TileFrame,
  own: TileBuildings,
  neighbours: readonly TileBuildings[],
  sheets: Sheets,
) {
  const { tile } = frame;
  const elsewhere = new Map<string, Unit[][][]>();
  const partsOf = new Map<string, Map<string, { feature: RawFeature; pieces: Unit[][][] }>>();
  const addPart = (feature: RawFeature) => {
    const parent = String(feature.props.building_id ?? '');
    if (!parent) return;
    let list = partsOf.get(parent);
    if (!list) partsOf.set(parent, (list = new Map()));
    const entry = list.get(feature.id);
    if (entry) entry.pieces.push(...polygonsOf(feature.geometry));
    else list.set(feature.id, { feature, pieces: polygonsOf(feature.geometry) });
  };
  for (const feature of own.parts) addPart(feature);
  for (const neighbour of neighbours) {
    for (const feature of neighbour.buildings) {
      if (!feature.crosses) continue;
      const list = elsewhere.get(feature.id);
      if (list) list.push(...polygonsOf(feature.geometry));
      else elsewhere.set(feature.id, polygonsOf(feature.geometry));
    }
    for (const feature of neighbour.parts) addPart(feature);
  }

  const features: ContextAreaFeature[] = [];
  const picks: Pick[] = [];
  const counts = { buildings: 0, parts: 0, joined: 0, elsewhere: 0, osm: 0, other: 0 };
  const datasets: Record<string, number> = {};
  for (const raw of own.buildings) {
    if (raw.type !== 3 || raw.props.is_underground === true) continue;
    let polygons = polygonsOf(raw.geometry);
    if (raw.crosses) {
      const pieces = [...polygons, ...(elsewhere.get(raw.id) ?? [])];
      const owner = ownerOf(pieces);
      if (owner.x !== tile.x || owner.y !== tile.y) {
        counts.elsewhere++;
        continue;
      }
      if (pieces.length > polygons.length) {
        polygons = joinPieces(pieces);
        counts.joined++;
      }
    }
    const facts = factsOf(raw.props);
    const source = refOf(raw.props, raw.id);
    datasets[source.dataset] = (datasets[source.dataset] ?? 0) + 1;
    counts[source.osm ? 'osm' : 'other']++;
    polygons.forEach((polygon, index) => {
      const rings = polygon.map((ring) => closedRing(frame, ring));
      const areaM2 =
        ringArea(rings[0]!) - rings.slice(1).reduce((sum, ring) => sum + ringArea(ring), 0);
      if (!(areaM2 > 1)) return;
      // Several outlines from one object: each needs a ref of its own.
      const ref = polygons.length > 1 ? `${source.ref}#${index}` : source.ref;
      const box = bboxOf(polygon);
      const centre = unitToLonLat((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2);
      const scope = scopeAt(sheets, centre.lon, centre.lat);
      const resolved = resolve(facts, ref, areaM2, scope);
      const feature: ContextAreaFeature = {
        kind: 'area',
        class: 'building',
        rings,
        ref,
        sub: facts.sub ?? 'yes',
        roof: roofOf(facts, resolved.roofShape),
        ...(resolved.heightM !== undefined && { heightM: resolved.heightM }),
        ...(resolved.levels !== undefined && { levels: resolved.levels }),
        ...(facts.minHeightM !== undefined && { minHeightM: facts.minHeightM }),
        ...(facts.colour && { colour: facts.colour }),
        ...(facts.material && { material: facts.material }),
      };
      const wholeM = resolved.heightM ?? (resolved.levels ?? 1) * 3 + 4;
      const parts: BuildingPart[] = [];
      if (index === 0)
        for (const { feature: part, pieces } of partsOf.get(raw.id)?.values() ?? []) {
          if (part.props.is_underground === true) continue;
          const partFacts = factsOf(part.props);
          const joined = pieces.length > 1 ? joinPieces(pieces) : pieces;
          joined.forEach((piece, n) => {
            const partRings = piece.map((ring) => closedRing(frame, ring));
            if (!(ringArea(partRings[0]!) > 0.5)) return;
            const levels =
              partFacts.heightM === undefined && partFacts.levels !== undefined
                ? (partFacts.levels * scope.sheet['storey.height']) / 3
                : undefined;
            parts.push({
              rings: partRings,
              ref: `${refOf(part.props, part.id, 'building_part').ref}${joined.length > 1 ? `#${n}` : ''}`,
              sub: partFacts.sub ?? 'yes',
              roof: roofOf(partFacts, partFacts.roofShape ?? 'flat'),
              // A part with no height of its own is as tall as its building.
              ...(levels !== undefined ? { levels } : { heightM: partFacts.heightM ?? wholeM }),
              ...(partFacts.minHeightM !== undefined && { minHeightM: partFacts.minHeightM }),
              ...(partFacts.colour && { colour: partFacts.colour }),
              ...(partFacts.material && { material: partFacts.material }),
            });
          });
        }
      if (parts.length) {
        feature.parts = parts;
        counts.parts += parts.length;
      }
      features.push(feature);
      counts.buildings++;
      const outer = rings[0]!;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      const ring: number[] = [];
      for (const p of outer) {
        ring.push(Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100);
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const tallest = Math.max(
        wholeM,
        ...parts.map((part) => part.heightM ?? (part.levels ?? 1) * 3 + 4),
      );
      picks.push({
        ref,
        gers: raw.id,
        ...(facts.name && { name: facts.name }),
        dataset: source.dataset,
        ...(source.updated && { updated: source.updated }),
        box: [minX, minY, maxX, maxY],
        ring,
        topM: tallest,
        facts,
        why: resolved.why,
        ...(scope.region && { scope: scope.region }),
        drawn: drawnAs(resolved),
        parts: parts.length,
      });
    });
  }
  return { features, picks, counts, datasets };
}
