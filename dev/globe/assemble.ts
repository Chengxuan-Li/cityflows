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
  lonLatToUnit,
  ownerOf,
  polygonsOf,
  refOf,
  tileKey,
  toLocal,
  unitToLonLat,
  type BuildingFacts,
  type RawFeature,
  type TileFrame,
  type TileId,
  type Unit,
} from './overture';
import {
  anchorTile,
  touches,
  type PatchReport,
  type PlacedPatch,
  type UnmatchedPatch,
} from './patches';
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

const sameTile = (a: TileId, b: TileId) => a.x === b.x && a.y === b.y;

const drawable = (raw: RawFeature) => raw.type === 3 && raw.props.is_underground !== true;

/** Whether a tile holds one of a building's pieces: the tile of a piece is that of its middle, since
 * a piece may stand a little over its tile's edge. */
const holdsPiece = (tile: TileId, pieces: Unit[][][]) =>
  pieces.some((piece) => sameTile(ownerOf([piece]), tile));

/** The building nearest to a place, and metres from the place to its outline, 0 inside. */
function nearestTo(
  [lon, lat]: [number, number],
  buildings: readonly RawFeature[],
  { mPerUnit }: TileFrame,
): UnmatchedPatch['nearest'] {
  const [x, y] = lonLatToUnit(lon, lat);
  let nearest: RawFeature | undefined,
    least = Infinity;
  for (const raw of buildings) {
    if (!drawable(raw)) continue;
    let inside = false,
      units = Infinity;
    for (const ring of raw.geometry)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j]!,
          [bx, by] = ring[i]!;
        const dx = bx - ax,
          dy = by - ay;
        const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
        const t = Math.min(1, Math.max(0, along));
        units = Math.min(units, Math.hypot(ax + t * dx - x, ay + t * dy - y));
        if (ay > y !== by > y && x < (dx * (y - ay)) / dy + ax) inside = !inside;
      }
    if (inside) units = 0;
    if (units < least) {
      least = units;
      nearest = raw;
    }
  }
  return (
    nearest && {
      ref: refOf(nearest.props, nearest.id).ref,
      distanceM: Math.round(least * mPerUnit * 10) / 10,
    }
  );
}

/** A tile's buildings, drawn as the facts, the sheets and the patches say.
 *
 * A patch is applied here, once a building's pieces are joined and its one tile is known, so it
 * holds for the whole building wherever its pieces lie. It goes to the building with its ref that
 * has a piece in the tile of its anchor. That tile may not be the one that draws the building, so a
 * tile is given the patches from a little beyond its edges too (`PatchSet.at`); those that do not
 * touch it are ignored. The anchor's tile alone reports a patch as unmatched. */
export function assembleBuildings(
  frame: TileFrame,
  own: TileBuildings,
  neighbours: readonly TileBuildings[],
  sheets: Sheets,
  patches: readonly PlacedPatch[] = [],
) {
  const { tile } = frame;
  const patchesOf = new Map<string, PlacedPatch[]>();
  for (const patch of patches) {
    if (!touches(patch, tile)) continue;
    const list = patchesOf.get(patch.ref);
    if (list) list.push(patch);
    else patchesOf.set(patch.ref, [patch]);
  }
  /** The patches this tile applied, those left to the tile that draws their building, and those
   * that tile is too far away to be given. */
  const applied = new Set<PlacedPatch>(),
    passedOn = new Set<PlacedPatch>(),
    tooFar = new Map<PlacedPatch, RawFeature>();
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
    if (!drawable(raw)) continue;
    let polygons = polygonsOf(raw.geometry);
    const source = refOf(raw.props, raw.id);
    const pieces = raw.crosses ? [...polygons, ...(elsewhere.get(raw.id) ?? [])] : polygons;
    const found = (patchesOf.get(source.ref) ?? []).filter((patch) =>
      holdsPiece(anchorTile(patch), pieces),
    );
    if (raw.crosses) {
      const owner = ownerOf(pieces);
      if (!sameTile(owner, tile)) {
        for (const patch of found)
          if (touches(patch, owner)) passedOn.add(patch);
          else tooFar.set(patch, raw);
        counts.elsewhere++;
        continue;
      }
      if (pieces.length > polygons.length) {
        polygons = joinPieces(pieces);
        counts.joined++;
      }
    }
    const facts = factsOf(raw.props);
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
      const resolved = resolve(facts, ref, areaM2, scope, found);
      for (const patch of found) applied.add(patch);
      const feature: ContextAreaFeature = {
        kind: 'area',
        class: 'building',
        rings,
        ref,
        sub: facts.sub ?? 'yes',
        roof: roofOf(
          { ...facts, roofHeightM: resolved.roofHeightM, roofColour: resolved.roofColour },
          resolved.roofShape,
        ),
        ...(resolved.heightM !== undefined && { heightM: resolved.heightM }),
        ...(resolved.levels !== undefined && { levels: resolved.levels }),
        ...(facts.minHeightM !== undefined && { minHeightM: facts.minHeightM }),
        ...(resolved.wallColour && { colour: resolved.wallColour }),
        ...(resolved.wallMaterial && { material: resolved.wallMaterial }),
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
  const report: PatchReport = {
    applied: [...applied].map(({ file, ref }) => ({ file: file.id, ref })),
    unmatched: [],
  };
  for (const patch of patches) {
    const { file, ref, anchor } = patch;
    if (applied.has(patch) || passedOn.has(patch) || !sameTile(anchorTile(patch), tile)) continue;
    const far = tooFar.get(patch);
    const nearest = nearestTo(anchor, far ? [far] : own.buildings, frame);
    report.unmatched.push({
      file: file.id,
      ref,
      anchor,
      tile: tileKey(tile),
      reason: far ? 'drawn-elsewhere' : 'no-object',
      ...(nearest && { nearest }),
    });
  }
  return { features, picks, counts, datasets, patches: report };
}
