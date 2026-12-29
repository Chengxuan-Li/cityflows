// Prototype (not for main): one tile's buildings as CityFlows context features. Pieces a tile edge
// cut are joined by id, each building is drawn by one tile only, and a sheet fills what the tiles
// leave open. No DOM.
import type { BuildingPart, ContextAreaFeature, RoofShape } from '../../src/schema/city';
import { hashText } from '../../src/geo/seed';
import type { Vec2 } from '../../src/geo/vec2';
import { mappedRoofShape } from '../../src/render3d/facade-style';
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
  type AppliedPatch,
  type PatchReport,
  type PlacedPatch,
  type UnmatchedPatch,
} from './patches';
import { resolve, saidOf, scopeAt, type Resolved, type Sheets } from './sheets';

export interface TileBuildings {
  buildings: RawFeature[];
  parts: RawFeature[];
}

/** The roof over a building of which only the floors are known, metres. */
export const ROOF_OVER_FLOORS_M = 4;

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
  /** Its top over the ground, roughly (`ROOF_OVER_FLOORS_M`). */
  topM: number;
  facts: BuildingFacts;
  why: Resolved['why'];
  scope?: string;
  drawn: string;
  parts: number;
  /** Of the footprint. */
  areaM2: number;
  /** How many of its parts have a height or floors of their own. */
  ownHeight: number;
  /** How many of those have floors alone, so that a rule says how high they are; absent for none. */
  partFloors?: number;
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

/** Whether a building goes on past a tile's eight neighbours, so that this tile does not know the
 * whole of it. */
function outgrows({ x, y }: TileId, polygons: Unit[][][]) {
  const box = bboxOf(polygons.flat());
  return (
    box.minX < (x - 1) * EXTENT ||
    box.minY < (y - 1) * EXTENT ||
    box.maxX > (x + 2) * EXTENT ||
    box.maxY > (y + 2) * EXTENT
  );
}

/** Whether a patch made a building's roof flat: the map may give it what only a pitched one has. */
export const roofMadeFlat = ({ why, roofShape }: Resolved) =>
  why.roof.source === 'patch' && roofShape === 'flat';

/** The facts of a building whose roof a patch made flat, without what a flat roof cannot have: the
 * app takes one with a height or with tiles for a roof of no known shape, and guesses. */
export function withFlatRoof(facts: BuildingFacts): BuildingFacts {
  const flat = { ...facts };
  delete flat.roofHeightM;
  if (!mappedRoofShape(roofOf(flat, 'flat'))) delete flat.roofMaterial;
  return flat;
}

/** The roof a building is drawn with. */
export const roofBy = (facts: BuildingFacts, resolved: Resolved) => {
  const { roofHeightM, roofColour, roofShape } = resolved;
  const stated = { ...facts, roofHeightM, roofColour };
  return roofOf(roofMadeFlat(resolved) ? withFlatRoof(stated) : stated, roofShape);
};

/** How a building is drawn, as text (sheets.ts `saidOf`): all that the rules and the patches decide of
 * it, as the generators are given it. So also what the roof has not that the map gives it: a roof that
 * a patch makes flat is not a roof that was flat before. `storeyM`: a storey of its parts, where a rule
 * gives it (`Pick.partFloors`). */
export function drawnAs(facts: BuildingFacts, resolved: Resolved, storeyM?: number) {
  const roof = roofBy(facts, resolved);
  return saidOf(resolved, [
    // Not rounded: what is drawn is not.
    ...(roof?.heightM === facts.roofHeightM ? [] : [`roofHeight=${roof?.heightM ?? 'none'}`]),
    ...(roof?.material === facts.roofMaterial ? [] : ['roofMaterial=none']),
    ...(storeyM === undefined ? [] : [`parts=${storeyM}`]),
  ]);
}

/** Tells apart by a number what a tile's buildings were read as, whatever was made of them. */
function reading() {
  const float = new Float64Array(1),
    halves = new Uint32Array(float.buffer);
  let hash = 0x811c9dc5;
  const mix = (word: number) => void (hash = Math.imul(hash ^ word, 0x01000193) >>> 0);
  return {
    outline: (polygon: Unit[][]) => {
      for (const ring of polygon) {
        mix(ring.length);
        for (const place of ring)
          for (const unit of place) {
            float[0] = unit;
            mix(halves[0]!);
            mix(halves[1]!);
          }
      }
    },
    text: (text: string) => mix(hashText(text)),
    version: () => hash.toString(16).padStart(8, '0'),
  };
}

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
 * holds for the whole building wherever its pieces lie. It goes to the building with its ref; the
 * tile that draws that building need not be the one that holds the anchor, so a tile is given the
 * patches anchored in its neighbours too (`PatchSet.at`), and ignores those from farther away. A
 * patch with no object is reported by the tile that holds the anchor.
 *
 * `read` is the version of what is drawn as the map has it: outlines, parts and facts, in their order.
 * It is the same whatever the sheets and patches say, and another where a neighbour did not come. `known`
 * is that of what the picks tell of it: the same also where the pieces of an outline were joined in
 * another order, as a near detail joins them, which reads all neighbours. */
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
  const applied = new Map<PlacedPatch, AppliedPatch['parts']>(),
    /** Patches whose object has a piece in this tile's data, whichever tile draws it. */
    matched = new Set<PlacedPatch>(),
    /** Those whose building is not patched whole, since it lies over too many tiles, with what this tile
     * knows of it. */
    tooLarge = new Map<PlacedPatch, RawFeature>();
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
  const picks: Pick[] = [],
    read = reading(),
    known = reading();
  const counts = { buildings: 0, parts: 0, joined: 0, elsewhere: 0, osm: 0, other: 0 };
  const datasets: Record<string, number> = {};
  for (const raw of own.buildings) {
    if (!drawable(raw)) continue;
    let polygons = polygonsOf(raw.geometry);
    const source = refOf(raw.props, raw.id);
    const found = patchesOf.get(source.ref) ?? [];
    for (const patch of found) matched.add(patch);
    if (raw.crosses) {
      const pieces = [...polygons, ...(elsewhere.get(raw.id) ?? [])];
      const owner = ownerOf(pieces);
      if (!sameTile(owner, tile)) {
        counts.elsewhere++;
        // Over four tiles or more: no patch gets to the tile that draws it, and that tile knows of none.
        for (const patch of found)
          if (!touches(patch, owner))
            tooLarge.set(patch, { ...raw, geometry: joinPieces(pieces).flat() });
        continue;
      }
      if (pieces.length > polygons.length) {
        polygons = joinPieces(pieces);
        counts.joined++;
      }
      if (found.length && outgrows(tile, polygons))
        for (const patch of found) tooLarge.set(patch, { ...raw, geometry: polygons.flat() });
    }
    const facts = factsOf(raw.props),
      factsText = JSON.stringify(facts);
    datasets[source.dataset] = (datasets[source.dataset] ?? 0) + 1;
    counts[source.osm ? 'osm' : 'other']++;
    polygons.forEach((polygon, index) => {
      const rings = polygon.map((ring) => closedRing(frame, ring));
      const areaM2 =
        ringArea(rings[0]!) - rings.slice(1).reduce((sum, ring) => sum + ringArea(ring), 0);
      if (!(areaM2 > 1)) return;
      // Several outlines from one object: each needs a ref of its own.
      const ref = polygons.length > 1 ? `${source.ref}#${index}` : source.ref;
      read.outline(polygon);
      read.text(ref + factsText);
      const box = bboxOf(polygon);
      const centre = unitToLonLat((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2);
      const scope = scopeAt(sheets, centre.lon, centre.lat);
      const resolved = resolve(facts, ref, areaM2, scope, found);
      const feature: ContextAreaFeature = {
        kind: 'area',
        class: 'building',
        rings,
        ref,
        sub: facts.sub ?? 'yes',
        roof: roofBy(facts, resolved),
        ...(resolved.heightM !== undefined && { heightM: resolved.heightM }),
        ...(resolved.levels !== undefined && { levels: resolved.levels }),
        ...(facts.minHeightM !== undefined && { minHeightM: facts.minHeightM }),
        ...(resolved.wallColour && { colour: resolved.wallColour }),
        ...(resolved.wallMaterial && { material: resolved.wallMaterial }),
      };
      const wholeM = resolved.heightM ?? (resolved.levels ?? 1) * 3 + ROOF_OVER_FLOORS_M;
      const parts: BuildingPart[] = [];
      let ownHeight = 0,
        partFloors = 0;
      if (index === 0)
        for (const { feature: part, pieces } of partsOf.get(raw.id)?.values() ?? []) {
          if (part.props.is_underground === true) continue;
          const partFacts = factsOf(part.props);
          const joined = pieces.length > 1 ? joinPieces(pieces) : pieces;
          joined.forEach((piece, n) => {
            const partRings = piece.map((ring) => closedRing(frame, ring));
            if (!(ringArea(partRings[0]!) > 0.5)) return;
            read.outline(piece);
            read.text(part.id + JSON.stringify(partFacts));
            const levels =
              partFacts.heightM === undefined && partFacts.levels !== undefined
                ? (partFacts.levels * scope.sheet['storey.height']) / 3
                : undefined;
            if (partFacts.heightM !== undefined || levels !== undefined) ownHeight++;
            if (levels !== undefined) partFloors++;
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
      for (const patch of found)
        if (parts.length) applied.set(patch, { total: parts.length, ownHeight });
        else if (!applied.has(patch)) applied.set(patch, undefined);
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
        ...parts.map((part) => part.heightM ?? (part.levels ?? 1) * 3 + ROOF_OVER_FLOORS_M),
      );
      known.text(`${ref} ${Math.round(areaM2)} ${parts.length} ${partFloors} ${factsText}`);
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
        drawn: drawnAs(facts, resolved, partFloors ? scope.sheet['storey.height'] : undefined),
        parts: parts.length,
        areaM2,
        ownHeight,
        ...(partFloors && { partFloors }),
      });
    });
  }
  const report: PatchReport = {
    applied: [...applied].map(([{ file, ref, anchor }, parts]) => ({
      file: file.id,
      ref,
      anchor,
      ...(parts && { parts }),
    })),
    unmatched: [],
  };
  for (const patch of patches) {
    const stretch = tooLarge.get(patch);
    if (!stretch && (matched.has(patch) || !sameTile(anchorTile(patch), tile))) continue;
    const { file, ref, anchor } = patch;
    const nearest = nearestTo(anchor, stretch ? [stretch] : own.buildings, frame);
    report.unmatched.push({
      file: file.id,
      ref,
      anchor,
      tile: tileKey(tile),
      reason: stretch ? 'too-large' : 'no-object',
      ...(nearest && { nearest }),
    });
  }
  return {
    features,
    picks,
    counts,
    datasets,
    patches: report,
    read: read.version(),
    known: known.version(),
  };
}
