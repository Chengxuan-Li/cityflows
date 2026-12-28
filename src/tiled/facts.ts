/**
 * TASK-705: the facts format, version 1 (docs/decisions/2026-12-28-shared-basis.md, "The facts
 * format"; docs/decisions/2026-12-28-facts-format.md). One facts file a tile: the buildings, building
 * parts and points the tile owns, keyed by `ref`, with their values and the source of each, as the
 * City stores them. Footprints are a sibling file keyed by the same refs. No seeds (they come from
 * the ref) and no values a rule fills in (each app computes those when it draws).
 *
 * Pure: no DOM, no three, no fetch. Coordinates (`box`, `square`, footprints) are in the units of
 * the frame the file names.
 */
import { z } from 'zod';
import type { Vec2 } from '../geo/vec2';
import type {
  AreaOthers,
  AreaSourced,
  BuildingPart,
  City,
  ContextAreaFeature,
  ContextFeature,
  ContextPoint,
  DataSource,
  GeoSource,
  PointOthers,
  PointSourced,
  SourceRef,
} from '../schema/city';

export const FACTS_KIND = 'cityflows-facts';
export const FOOTPRINTS_KIND = 'cityflows-footprints';
export const FACTS_VERSION = 1;

/** `[minX, minY, maxX, maxY]`, in the frame's units. */
export type Box = [number, number, number, number];
/** The tile that owns the objects: its key in the frame's grid and its square. */
export interface FactsTile {
  z: number;
  x: number;
  y: number;
  square: Box;
}
type Roof = NonNullable<ContextAreaFeature['roof']>;
export type PointFeature = Extract<ContextFeature, { kind: 'point' }>;

/** A building's or part's values, under the schema's field names; `name` has no slot in the
 * schema's areas yet, so `factsOf` never writes it. */
export interface BuildingValues {
  sub?: string;
  heightM?: number;
  levels?: number;
  minHeightM?: number;
  roof?: Roof;
  colour?: string;
  material?: string;
  name?: string;
}
/** A point's values: the fields the schema sources on a point (`PointSourced` but `pos`). */
export interface PointValues {
  sub?: string;
  heightM?: number;
  crownM?: number;
  name?: string;
}
interface ObjectBase {
  ref: string;
  /** Picking without geometry: the object's box, and its top where the City stores a height. */
  box: Box;
  topM?: number;
}
/** A building outline, or (with `parent`, its building's ref) one of its parts. */
export interface BuildingFacts extends ObjectBase {
  class: 'building';
  parent?: string;
  values: BuildingValues;
  /** A field not listed is the import's. */
  sources?: Partial<Record<AreaSourced, SourceRef>>;
  others?: AreaOthers;
}
export interface PointFacts extends ObjectBase {
  class: ContextPoint;
  values: PointValues;
  sources?: Partial<Record<PointSourced, SourceRef>>;
  others?: PointOthers;
}
export type FactsObject = BuildingFacts | PointFacts;

export interface FactsFile {
  kind: typeof FACTS_KIND;
  version: typeof FACTS_VERSION;
  /** The frame's serialisable id. */
  frame: string;
  tile: FactsTile;
  /** The city's import (`geo.source`): the source of every field an object does not list. */
  import: GeoSource;
  /** The `City.sources` the objects name; `import` is reserved. */
  sources: Record<string, DataSource>;
  objects: FactsObject[];
}
/** An object's rings, each `[x0, y0, x1, y1, ...]` and closed, as the schema's rings are. */
export interface Footprint {
  ref: string;
  rings: number[][];
}
export interface FootprintsFile {
  kind: typeof FOOTPRINTS_KIND;
  version: typeof FACTS_VERSION;
  frame: string;
  tile: FactsTile;
  footprints: Footprint[];
}

// ---- The validator. The field rules repeat src/schema/city.schema.ts, which keeps them private.

const pointClasses = [
  'tree',
  'street_lamp',
  'elevator',
  'wind_turbine',
  'structure',
  'power_tower',
  'power_portal',
  'power_pole',
  'power_substation',
  'power_transformer',
  'landform',
] as const satisfies readonly ContextPoint[];
// Every point class of the schema is listed.
const allPointClasses: ContextPoint extends (typeof pointClasses)[number] ? true : never = true;
void allPointClasses;

/** The schema's `featureRef`: `<namespace>:<type>/<id>`, at most one `#<kind>/<id>`. */
export const REF_PATTERN = /^[a-z][a-z0-9.]*:[a-z_]+\/[A-Za-z0-9._-]+(#[a-z_]+\/[A-Za-z0-9._-]+)?$/;
const ref = z.string().regex(REF_PATTERN, 'Not a ref (<namespace>:<type>/<id>[#<kind>/<id>])');
const positive = z.number().positive();
const nonnegative = z.number().nonnegative();
const hexColour = z.string().regex(/^#[0-9a-f]{6}$/);
const box = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .refine(([x0, y0, x1, y1]) => x0 <= x1 && y0 <= y1, 'A box is [minX, minY, maxX, maxY]');
const tile = z.object({ z: z.int(), x: z.int(), y: z.int(), square: box });
const sourceRef = z.object({
  source: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
});
const others = <V extends z.ZodType>(value: V) =>
  z
    .array(
      z.object({
        value,
        source: z.string().min(1),
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .min(1)
    .optional();
const roof = z.object({
  shape: z.enum([
    'flat',
    'gabled',
    'hipped',
    'pyramidal',
    'skillion',
    'mansard',
    'gambrel',
    'half-hipped',
    'round',
    'dome',
    'onion',
  ]),
  heightM: nonnegative.optional(),
  levels: nonnegative.optional(),
  colour: hexColour.optional(),
  material: z.string().optional(),
  orientation: z.enum(['along', 'across']).optional(),
  directionDeg: z.number().min(0).lt(360).optional(),
});
const name = z.string().min(1).optional();
const buildingObject = z.object({
  ref,
  class: z.literal('building'),
  parent: ref.optional(),
  values: z.object({
    sub: z.string().optional(),
    heightM: positive.optional(),
    levels: positive.optional(),
    minHeightM: nonnegative.optional(),
    roof: roof.optional(),
    colour: hexColour.optional(),
    material: z.string().optional(),
    name,
  }),
  sources: z
    .partialRecord(
      z.enum([
        'rings',
        'sub',
        'heightM',
        'levels',
        'roof',
        'minHeightM',
        'colour',
        'material',
        'roof.colour',
        'roof.material',
      ]),
      sourceRef,
    )
    .optional(),
  others: z
    .strictObject({
      sub: others(z.string()),
      heightM: others(positive),
      levels: others(positive),
      roof: others(roof),
      minHeightM: others(nonnegative),
      colour: others(hexColour),
      material: others(z.string()),
      'roof.colour': others(hexColour),
      'roof.material': others(z.string()),
    })
    .optional(),
  box,
  topM: z.number().optional(),
});
const pointObject = z.object({
  ref,
  class: z.enum(pointClasses),
  values: z.object({
    sub: z.string().optional(),
    heightM: positive.optional(),
    crownM: positive.optional(),
    name,
  }),
  sources: z.partialRecord(z.enum(['pos', 'sub', 'heightM', 'crownM']), sourceRef).optional(),
  others: z
    .strictObject({ sub: others(z.string()), heightM: others(positive), crownM: others(positive) })
    .optional(),
  box,
  topM: z.number().optional(),
});
const dataSource = z
  .object({
    name: z.string().min(1),
    licence: z.string().min(1),
    attribution: z.string().min(1),
    date: z.iso.date().optional(),
    how: z.enum(['measured', 'mapped', 'observed', 'estimated', 'generated']).optional(),
    by: z.string().min(1).optional(),
  })
  .refine((source) => source.how !== 'observed' || !!source.by, {
    path: ['by'],
    message: 'An observed source names who observed (by)',
  });
const geoSource = z.object({
  kind: z.enum(['osm', 'file', 'generated']),
  snapshotDate: z.string().nullable(),
  attribution: z.string(),
  importerVersion: z.string(),
  inferredCount: z.int().nonnegative(),
  generator: z.object({ version: z.int().positive(), options: z.looseObject({}) }).optional(),
});
const factsSchema = z
  .object({
    kind: z.literal(FACTS_KIND),
    version: z.literal(FACTS_VERSION),
    frame: z.string().min(1),
    tile,
    import: geoSource,
    sources: z.record(z.string().min(1), dataSource).refine((sources) => !('import' in sources), {
      path: ['import'],
      message: 'The key import is reserved for the import itself',
    }),
    objects: z.array(z.discriminatedUnion('class', [buildingObject, pointObject])),
  })
  .superRefine((file, context) => {
    const issue = (path: (string | number)[], message: string) =>
      context.addIssue({ code: 'custom', path: ['objects', ...path], message });
    const byRef = new Map<string, (typeof file.objects)[number]>();
    file.objects.forEach((object, i) => {
      if (byRef.has(object.ref)) issue([i, 'ref'], `Two objects share the ref ${object.ref}`);
      byRef.set(object.ref, object);
    });
    file.objects.forEach((object, i) => {
      if (object.class === 'building' && object.parent !== undefined) {
        const parent = byRef.get(object.parent);
        if (!parent || parent.class !== 'building' || parent.parent !== undefined)
          issue([i, 'parent'], `The parent ${object.parent} is no building of the file`);
      }
      for (const [field, named] of Object.entries(object.sources ?? {}))
        if (named && !Object.hasOwn(file.sources, named.source))
          issue([i, 'sources', field], `Unknown source ${named.source}`);
      for (const [field, values] of Object.entries(object.others ?? {}))
        for (const other of values ?? [])
          if (other.source !== 'import' && !Object.hasOwn(file.sources, other.source))
            issue([i, 'others', field], `Unknown source ${other.source}`);
    });
  });
const ring = z
  .array(z.number())
  .min(8)
  .refine((r) => r.length % 2 === 0, 'A ring is x, y pairs')
  .refine((r) => r[0] === r.at(-2) && r[1] === r.at(-1), 'A ring is closed');
const footprintsSchema = z
  .object({
    kind: z.literal(FOOTPRINTS_KIND),
    version: z.literal(FACTS_VERSION),
    frame: z.string().min(1),
    tile,
    footprints: z.array(z.object({ ref, rings: z.array(ring).min(1) })),
  })
  .superRefine((file, context) => {
    const seen = new Set<string>();
    file.footprints.forEach((footprint, i) => {
      if (seen.has(footprint.ref))
        context.addIssue({
          code: 'custom',
          path: ['footprints', i, 'ref'],
          message: `Two footprints share the ref ${footprint.ref}`,
        });
      seen.add(footprint.ref);
    });
  });

export type Checked<T> = { ok: true; file: T } | { ok: false; issues: string[] };
const issuesOf = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`);

/** A facts file, checked. Fields this version does not know are dropped (an added field does
 * not bump the version), so a checked file holds the version-1 fields only. */
export function checkFacts(value: unknown): Checked<FactsFile> {
  const result = factsSchema.safeParse(value);
  return result.success
    ? { ok: true, file: result.data as FactsFile }
    : { ok: false, issues: issuesOf(result.error) };
}

/** A footprints file, checked; with `facts`, also against the tile's facts file: the same frame
 * and tile, and every footprint a building or part of it. */
export function checkFootprints(value: unknown, facts?: FactsFile): Checked<FootprintsFile> {
  const result = footprintsSchema.safeParse(value);
  if (!result.success) return { ok: false, issues: issuesOf(result.error) };
  const file = result.data as FootprintsFile;
  if (!facts) return { ok: true, file };
  const issues: string[] = [];
  if (file.frame !== facts.frame) issues.push(`frame: ${file.frame} is not ${facts.frame}`);
  const key = (t: FactsTile) => JSON.stringify([t.z, t.x, t.y, t.square]);
  if (key(file.tile) !== key(facts.tile)) issues.push('tile: not the facts file tile');
  const buildings = new Set(facts.objects.filter((o) => o.class === 'building').map((o) => o.ref));
  file.footprints.forEach((footprint, i) => {
    if (!buildings.has(footprint.ref))
      issues.push(`footprints.${i}.ref: ${footprint.ref} is no building of the facts file`);
  });
  return issues.length ? { ok: false, issues } : { ok: true, file };
}

// ---- Encode and decode: canonical JSON, gzip.

/** Key order of the written files; other keys (a record's keys, a value's fields) sort by code
 * unit. */
const keyRank = new Map(
  [
    'kind',
    'version',
    'frame',
    'tile',
    'z',
    'x',
    'y',
    'square',
    'import',
    'ref',
    'class',
    'parent',
    'values',
    'sources',
    'others',
    'box',
    'topM',
    'objects',
    'footprints',
    'rings',
  ].map((key, i) => [key, i]),
);
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const keyOrder = (a: string, b: string) =>
  (keyRank.get(a) ?? keyRank.size) - (keyRank.get(b) ?? keyRank.size) || byCodeUnit(a, b);
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort(keyOrder)) {
    const field = (value as Record<string, unknown>)[key];
    if (field !== undefined) out[key] = canonical(field);
  }
  return out;
}
const byRef = <T extends { ref: string }>(list: T[]) =>
  [...list].sort((a, b) => byCodeUnit(a.ref, b.ref));

function valid<T>(checked: Checked<T>, what: string): T {
  if (!checked.ok) throw new Error(`Not a valid ${what}: ${checked.issues.slice(0, 5).join('; ')}`);
  return checked.file;
}

/** The facts file's canonical text: checked, objects in ref order, keys in a fixed order. The
 * same file gives the same text. */
export function factsJson(file: FactsFile): string {
  const checked = valid(checkFacts(file), 'facts file');
  return JSON.stringify(canonical({ ...checked, objects: byRef(checked.objects) }));
}
export function footprintsJson(file: FootprintsFile): string {
  const checked = valid(checkFootprints(file), 'footprints file');
  return JSON.stringify(canonical({ ...checked, footprints: byRef(checked.footprints) }));
}

async function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream) {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(through);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const gzip = (text: string) => pipe(new TextEncoder().encode(text), new CompressionStream('gzip'));
/** The text of a file's bytes, gzipped or not (a server may have unpacked it; gzip starts 1f 8b). */
async function textOf(bytes: Uint8Array) {
  const plain =
    bytes[0] === 0x1f && bytes[1] === 0x8b
      ? await pipe(bytes, new DecompressionStream('gzip'))
      : bytes;
  return new TextDecoder().decode(plain);
}

/** The file's gzipped canonical text; rejects a file that is not valid. */
export async function encodeFacts(file: FactsFile): Promise<Uint8Array> {
  return gzip(factsJson(file));
}
export async function encodeFootprints(file: FootprintsFile): Promise<Uint8Array> {
  return gzip(footprintsJson(file));
}
/** A facts file from its bytes; throws on a file that is not one. */
export async function decodeFacts(bytes: Uint8Array): Promise<FactsFile> {
  return valid(checkFacts(JSON.parse(await textOf(bytes))), 'facts file');
}
export async function decodeFootprints(
  bytes: Uint8Array,
  facts?: FactsFile,
): Promise<FootprintsFile> {
  return valid(checkFootprints(JSON.parse(await textOf(bytes)), facts), 'footprints file');
}

// ---- The facts of a City.

/** Whether the tile owns a building (with its parts) or a point, given its box in the frame. */
export type Owns = (feature: ContextAreaFeature | PointFeature, box: Box) => boolean;
export interface FactsOptions {
  /** A point of the City's local frame in the file's frame; the identity by default. */
  toFrame?: (p: Vec2) => Vec2;
  /** An object's top for picking, as the app draws it; by default the highest `heightM` the City
   * stores for it (a building: its outline and parts), else none. */
  topM?: (feature: ContextAreaFeature | BuildingPart | PointFeature) => number | undefined;
}
export interface Facts {
  objects: FactsObject[];
  footprints: Footprint[];
}

/** The tile owns what its box's centre falls in: `[minX, maxX) x [minY, maxY)`, so the tiles of a
 * grid own each object once. */
export const ownsByCentre =
  ([x0, y0, x1, y1]: Box): Owns =>
  (_, [bx0, by0, bx1, by1]) => {
    const cx = (bx0 + bx1) / 2;
    const cy = (by0 + by1) / 2;
    return cx >= x0 && cx < x1 && cy >= y0 && cy < y1;
  };

function boxOf(rings: readonly (readonly Vec2[])[]): Box {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings)
    for (const p of ring) {
      b[0] = Math.min(b[0], p.x);
      b[1] = Math.min(b[1], p.y);
      b[2] = Math.max(b[2], p.x);
      b[3] = Math.max(b[3], p.y);
    }
  return b;
}
const flat = (ring: readonly Vec2[]) => ring.flatMap((p) => [p.x, p.y]);
/** The fields of `from` named in `keys` that it has, copied. */
function picked<T extends object, K extends keyof T>(from: T, keys: readonly K[]) {
  const out: Partial<Pick<T, K>> = {};
  for (const key of keys) if (from[key] !== undefined) out[key] = structuredClone(from[key]);
  return out;
}
const areaFields = [
  'sub',
  'heightM',
  'levels',
  'minHeightM',
  'roof',
  'colour',
  'material',
] as const satisfies readonly (keyof BuildingValues & keyof BuildingPart)[];
const pointFields = [
  'sub',
  'heightM',
  'crownM',
  'name',
] as const satisfies readonly (keyof PointValues & keyof PointFeature)[];

/**
 * The facts of the City's context features that `inTile` says the tile owns, in ref order, and
 * the footprints of its buildings and parts. An object is a building outline with a ref, each of
 * its parts with a ref (`parent` the outline's ref; it goes with its building) or a point with a
 * ref; its values, sources and others are the City's, copied, never filled in. A structure point
 * the importer made from a building outline carries the outline's ref
 * (importers/osm/structures.ts): it is the same map object, and the outline gives its facts.
 * Throws where two other objects share a ref.
 */
export function factsOf(
  city: Pick<City, 'context'>,
  inTile: Owns,
  options: FactsOptions = {},
): Facts {
  const features = city.context?.features ?? [];
  const at = options.toFrame ?? ((p: Vec2) => p);
  const topOf =
    options.topM ??
    ((f: ContextAreaFeature | BuildingPart | PointFeature) => {
      const parts = 'parts' in f ? (f.parts ?? []) : [];
      const heights = [f, ...parts].flatMap((g) => (g.heightM === undefined ? [] : [g.heightM]));
      return heights.length ? Math.max(...heights) : undefined;
    });
  const outlines = new Set<string>();
  for (const f of features)
    if (f.kind === 'area' && f.class === 'building' && f.ref) outlines.add(f.ref);
  const refs = new Set<string>();
  const claim = (ref: string) => {
    if (refs.has(ref)) throw new Error(`Two context features share the ref ${ref}`);
    refs.add(ref);
  };
  const objects: FactsObject[] = [];
  const footprints: Footprint[] = [];
  const top = (f: ContextAreaFeature | BuildingPart | PointFeature) => {
    const t = topOf(f);
    return t === undefined ? {} : { topM: t };
  };
  const building = (
    f: ContextAreaFeature | BuildingPart,
    b: Box,
    parent?: string,
  ): BuildingFacts => ({
    ref: f.ref!,
    class: 'building',
    ...(parent !== undefined && { parent }),
    values: picked(f, areaFields),
    ...picked(f, ['sources', 'others']),
    box: b,
    ...top(f),
  });
  for (const f of features) {
    if (f.kind === 'area') {
      if (f.class !== 'building' || !f.ref) continue;
      const rings = f.rings.map((r) => r.map(at));
      const parts = (f.parts ?? [])
        .filter((part) => part.ref)
        .map((part) => ({ part, rings: part.rings.map((r) => r.map(at)) }));
      claim(f.ref);
      for (const { part } of parts) claim(part.ref!);
      const whole = boxOf([...rings, ...parts.flatMap((p) => p.rings)]);
      if (!inTile(f, whole)) continue;
      objects.push(building(f, whole));
      footprints.push({ ref: f.ref, rings: rings.map(flat) });
      for (const { part, rings: own } of parts) {
        objects.push(building(part, boxOf(own), f.ref));
        footprints.push({ ref: part.ref!, rings: own.map(flat) });
      }
    } else if (f.kind === 'point') {
      if (!f.ref || outlines.has(f.ref)) continue;
      claim(f.ref);
      const p = at(f.pos);
      const b: Box = [p.x, p.y, p.x, p.y];
      if (!inTile(f, b)) continue;
      objects.push({
        ref: f.ref,
        class: f.class,
        values: picked(f, pointFields),
        ...picked(f, ['sources', 'others']),
        box: b,
        ...top(f),
      });
    }
  }
  return { objects: byRef(objects), footprints: byRef(footprints) };
}

/** The tile's facts file: the objects with the city's import and the sources they name. Throws for
 * a city without an import or a source it does not define. */
export function factsFile(
  city: Pick<City, 'geo' | 'sources'>,
  at: { frame: string; tile: FactsTile },
  objects: FactsObject[],
): FactsFile {
  if (!city.geo) throw new Error('A city without geo has no import to name');
  const named = new Set<string>();
  for (const object of objects) {
    for (const ref of Object.values(object.sources ?? {})) if (ref) named.add(ref.source);
    for (const values of Object.values(object.others ?? {}))
      for (const other of values ?? []) if (other.source !== 'import') named.add(other.source);
  }
  const sources: Record<string, DataSource> = {};
  for (const key of [...named].sort(byCodeUnit)) {
    const source = city.sources?.[key];
    if (!source) throw new Error(`The city has no source ${key}`);
    sources[key] = structuredClone(source);
  }
  return {
    kind: FACTS_KIND,
    version: FACTS_VERSION,
    frame: at.frame,
    tile: structuredClone(at.tile),
    import: structuredClone(city.geo.source),
    sources,
    objects: byRef(objects),
  };
}

export function footprintsFile(
  at: { frame: string; tile: FactsTile },
  footprints: Footprint[],
): FootprintsFile {
  return {
    kind: FOOTPRINTS_KIND,
    version: FACTS_VERSION,
    frame: at.frame,
    tile: structuredClone(at.tile),
    footprints: byRef(footprints),
  };
}
