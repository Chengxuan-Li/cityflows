import { lonLatToLocal } from '../geo/projection';
import type { Vec2 } from '../geo/vec2';
import type { City, ContextFeature, ParkingFacility } from '../schema';
import { contextFeatureSchema, parkingFacilitySchema } from '../schema/city.schema';
import { sha256 } from './hash';
import type { Manifest, SaveMetadata, TileShard } from './manifest';
import { saveProjectJson } from './save';
import { shareExclusionRings } from './share-rings';
import type { Project } from './types';

// TASK-523: a place too large for one archive file (Lübeck and surroundings) keeps its context in
// square cells of `tileM`: the core is the archive as `saveProjectJson` writes it with the context
// features taken out and `manifest.shards` listing the cells; each cell's member holds the features
// whose box centre lies in it, with their places in the original list, so opening restores the city
// exactly. Every other place is saved and opened as before.

/** A cell's member: the features and their indices in `city.context.features`, and the drawn
 * geometry of the car parks there (TASK-523: a facility's outline and the building rings its
 * strips keep clear of, most of the core's bytes on the region), `null` in the core. */
export interface TileDocument {
  indices: number[];
  features: ContextFeature[];
  parking?: ParkingGeometry[];
}
export interface ParkingGeometry {
  id: string;
  shape?: ParkingFacility['shape'];
  exclusions?: ParkingFacility['exclusions'];
}

/** The points that place a facility's drawn geometry in a cell. */
const parkingPoints = (f: ParkingFacility): Vec2[] =>
  f.shape
    ? f.shape.kind === 'polygon'
      ? f.shape.ring
      : [f.shape.pos]
    : (f.exclusions ?? []).flat();

const featurePoints = (feature: ContextFeature): readonly Vec2[] =>
  feature.kind === 'area'
    ? feature.rings[0]!
    : feature.kind === 'line'
      ? feature.line
      : [feature.pos];

function boxOf(points: Iterable<Vec2>): [number, number, number, number] | null {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return minX <= maxX ? [minX, minY, maxX, maxY] : null;
}

export const tileFile = (id: string) => `tiles/${id}.json`;
/** Traffic cells, phase 4: the member of what the compile reads (`manifest.shards.base`). */
export const BASE_FILE = 'tiles/base.json';

/** Traffic cells, phase 4: the context features the compile reads (a rail bridge's clearance over
 * a waterway, `network/rail.ts`), kept with the car parks' shapes and the lots' exclusions in the
 * base member, read before the city opens; the tiles keep the rest (what the 2D map, the 3D view
 * and the parking edits read), read after it opens. */
const compileReads = (feature: ContextFeature) =>
  feature.kind === 'line' && feature.class === 'waterway';

/** The core document and the cells' members (JSON text by member name), uncompressed. The grid
 * starts at the boundary's (else the features') south-west corner and covers it whole; a feature
 * outside it goes to the nearest edge cell. */
export async function shardProject(
  project: Project,
  metadata: SaveMetadata,
  tileM = 2000,
  /** Stage 1, a joined region: the city's records moved out of the core into parts of this many
   * entries (`manifest.shards.parts`); absent, they stay in the core. */
  partEntries?: number,
): Promise<{ core: string; tiles: Record<string, string> }> {
  const city = project.city;
  const features = city.context?.features ?? [];
  const boundary = city.geo?.boundary?.map(([lon, lat]) => lonLatToLocal(city.geo!, { lon, lat }));
  // Without a boundary or features (a joined region without its context) the nodes span the grid.
  const area = boxOf(
    boundary?.length
      ? boundary
      : features.length
        ? features.flatMap(featurePoints)
        : Object.values(city.nodes).map((n) => n.pos),
  ) ?? [0, 0, 0, 0];
  const [x0, y0] = area;
  // A 20 cm tolerance: the 22 km square is 22,000.05 m wide in the local frame.
  const cols = Math.max(1, Math.ceil((area[2] - x0) / tileM - 1e-4));
  const rows = Math.max(1, Math.ceil((area[3] - y0) / tileM - 1e-4));
  const cells = Array.from({ length: cols * rows }, () => ({
    indices: [] as number[],
    features: [] as ContextFeature[],
    parking: [] as ParkingGeometry[],
  }));
  const base = {
    indices: [] as number[],
    features: [] as ContextFeature[],
    parking: [] as ParkingGeometry[],
  };
  const cellOf = ([minX, minY, maxX, maxY]: [number, number, number, number]) => {
    const col = Math.min(cols - 1, Math.max(0, Math.floor(((minX + maxX) / 2 - x0) / tileM)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(((minY + maxY) / 2 - y0) / tileM)));
    return cells[row * cols + col]!;
  };
  features.forEach((feature, index) => {
    const cell = compileReads(feature) ? base : cellOf(boxOf(featurePoints(feature))!);
    cell.indices.push(index);
    cell.features.push(feature);
  });
  const parking: City['parking'] = city.parking && { ...city.parking };
  for (const [id, facility] of Object.entries(parking ?? {})) {
    const box = boxOf(parkingPoints(facility));
    if (!box) continue;
    const kept: Record<string, unknown> = { ...facility };
    // The compile reads every shape and a lot's exclusions; a roadside facility's exclusions
    // (the buildings its strips kept clear of at import) are read by its edits alone.
    const inBase: ParkingGeometry = { id };
    const inTile: ParkingGeometry = { id };
    // Stage 1, a joined region (`partEntries`): what the compile reads stays in the facility's
    // record, which goes to a part; in one base member A2's car parks pass V8's longest string.
    if (facility.shape && !partEntries) {
      inBase.shape = facility.shape;
      kept.shape = null;
    }
    if (facility.exclusions && !(partEntries && facility.kind !== 'roadside')) {
      (facility.kind === 'roadside' ? inTile : inBase).exclusions = facility.exclusions;
      kept.exclusions = null;
    }
    if (Object.keys(inBase).length > 1) base.parking.push(inBase);
    if (Object.keys(inTile).length > 1) cellOf(box).parking.push(inTile);
    parking![id] = kept as unknown as ParkingFacility;
  }
  const baseJson = JSON.stringify({
    indices: base.indices,
    features: base.features,
    parking: base.parking,
  } satisfies TileDocument);
  const tiles: Record<string, string> = { [BASE_FILE]: baseJson };
  const shards: TileShard[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const cell = cells[row * cols + col]!;
      const id = `${col}-${row}`;
      const file = tileFile(id);
      const json = JSON.stringify({
        indices: cell.indices,
        features: cell.features,
        ...(cell.parking.length ? { parking: cell.parking } : {}),
      } satisfies TileDocument);
      tiles[file] = json;
      shards.push({
        id,
        bounds: [
          x0 + col * tileM,
          y0 + row * tileM,
          x0 + (col + 1) * tileM,
          y0 + (row + 1) * tileM,
        ],
        extent: boxOf(cell.features.flatMap(featurePoints)),
        file,
        sha256: await sha256(new TextEncoder().encode(json)),
        features: cell.features.length,
      });
    }
  const coreCity: Record<string, unknown> = {
    ...city,
    context: { ...city.context, features: [] },
    ...(parking ? { parking } : {}),
  };
  const parts: NonNullable<NonNullable<Manifest['shards']>['parts']> = [];
  if (partEntries)
    for (const key of ['nodes', 'roads', 'places', 'parking', 'junctionGroups'] as const) {
      const record = coreCity[key] as Record<string, unknown> | undefined;
      if (!record) continue;
      const entries = Object.entries(record);
      coreCity[key] = {};
      for (let at = 0; at < entries.length; at += partEntries) {
        const file = `parts/${key}-${at / partEntries}.json`;
        const slice = entries.slice(at, at + partEntries);
        const json = JSON.stringify(Object.fromEntries(slice));
        tiles[file] = json;
        const hash = await sha256(new TextEncoder().encode(json));
        parts.push({ key, file, sha256: hash, entries: slice.length });
      }
    }
  const core = JSON.parse(
    await saveProjectJson({ ...project, city: coreCity as unknown as City }, metadata),
  ) as { manifest: Record<string, unknown> };
  core.manifest.shards = {
    tileM,
    tiles: shards,
    base: {
      file: BASE_FILE,
      sha256: await sha256(new TextEncoder().encode(baseJson)),
      features: base.features.length,
    },
    ...(parts.length ? { parts } : {}),
  } satisfies NonNullable<Manifest['shards']>;
  return { core: JSON.stringify(core), tiles };
}

/** A sharded city's car-park geometry back in place, from the cells' members (on the parsed core,
 * before migration; each field keeps its place among the facility's keys). */
export function joinParking(
  city: { parking?: Record<string, Record<string, unknown>> },
  documents: readonly TileDocument[],
) {
  for (const { parking } of documents)
    for (const { id, ...fields } of parking ?? []) {
      const facility = city.parking?.[id];
      if (facility) Object.assign(facility, fields);
    }
}

/** The features of a sharded city back in their order, from the cells' members. */
export function joinTiles(documents: readonly TileDocument[]): ContextFeature[] {
  const features: ContextFeature[] = [];
  for (const { indices, features: part } of documents)
    indices.forEach((index, i) => (features[index] = part[i]!));
  return features;
}

/** Traffic cells, phase 4: the tiles' content put in a city opened with its base member alone
 * (`openProject`'s `later`), in place: its features at their indices among the base's, each
 * facility's fields where opening with them would have put them, all as the city's schema reads
 * them, and equal exclusion rings shared again (`shareExclusionRings`). */
export function joinLater(city: City, base: TileDocument, tiles: readonly TileDocument[]) {
  const features: ContextFeature[] = [];
  base.indices.forEach((index, i) => (features[index] = city.context!.features[i]!));
  for (const { indices, features: part } of tiles)
    indices.forEach((index, i) => (features[index] = contextFeatureSchema.parse(part[i])));
  city.context!.features = features;
  for (const { parking } of tiles)
    for (const { id, ...fields } of parking ?? []) {
      const facility = city.parking?.[id] as Record<string, unknown> | undefined;
      if (!facility) continue;
      const read = parkingFacilitySchema.parse({ ...facility, ...fields });
      for (const key of Object.keys(facility)) delete facility[key];
      Object.assign(facility, read);
    }
  shareExclusionRings(city);
}
