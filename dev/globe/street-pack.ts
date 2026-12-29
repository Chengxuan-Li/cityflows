// Prototype (not for main): what a street pack is: the hosted half of the near detail of one zoom-14
// tile, a few files and a manifest, baked in node by the code that the page runs. A pack is a cache and
// never the source: the page builds a tile itself where there is none, or where it refuses the one there
// is. Nothing in it is to be made of a building: all that reads one is built by the page. That holds once
// Tasks 4F3 (houses out of the hosted stages) and 4F4 (raised roofs, the reach of the kept ground and the
// count of buildings out of summary and manifest) are merged, and not before. Here is the manifest, why a
// pack is refused, and which edits it outlives. pack-file.ts writes and reads its files, and pack-source.ts
// fetches them. No DOM, no network.
import { z } from 'zod';
import type { HeightSource, Sources } from './bake';
import type { DetailOptions } from './detail';
import { isLaneRule, type LaneRule, type LaneStreet } from './lanes';
import { FORM as SUMMARY_FORM } from './near-form';
import { tileKey, type TileId } from './overture';
import type { Box, Region } from './seams';
import { lanesAt, sheetsAt, worldSheet, type Sheet, type Sheets } from './sheets';

// --- What it holds ---

/** The version of the baker: of bake.ts, webp.ts, pack-file.ts and bench/globe-bake.mjs. Raised by hand when
 * what they write changes, as those of stored.ts are; a tile of another one is made again. */
export const BAKER = '3';

/** The files of a pack, in the order they are fetched. `bridges`: tunnels, slabs and piers, the first part
 * of that layer; its footbridges are not hosted. `summary`: what the page's builders read of the rest, who
 * have neither the imported city nor the compiled network. */
export const packFiles = ['streets', 'ground', 'summary', 'rail', 'bridges'] as const;
export type PackFileName = (typeof packFiles)[number];

/** How the files are written. `linked`: the files of meshes, raised by hand with any change of pack-file.ts
 * or linked.ts that changes their bytes. `summary`: near-form.ts `FORM`. Places are whole steps: the
 * tile's side by 2^`tileBits`, and `heightStep` metres (linked.ts `Fineness`). */
export interface PackForm {
  linked: string;
  summary: string;
  tileBits: number;
  heightStep: number;
}
export const packForm: PackForm = {
  linked: '1',
  summary: String(SUMMARY_FORM),
  tileBits: 21,
  heightStep: 1 / 1024,
};

export interface FileRecord {
  /** Its name beside the manifest. */
  file: string;
  bytes: number;
  /** Of its bytes as they are served, in hex. */
  sha256: string;
  /** `linked`: a layer (pack-file.ts `layerFile`), its meshes as linked.ts has them where they bear it.
   * `summary`: near-summary.ts `summaryBytes`, gzipped. */
  form: 'linked' | 'summary';
  /** Where what is in this file came from. */
  sources: Sources;
  /** Pictures that are not in it, since node draws none (bake.ts `LayerRecord`). */
  pictures?: number;
}

/** What a tile is built by, beside its rules. A pack is of a whole tile: `quarter` has none. */
export interface PackOptions extends Pick<DetailOptions, 'cells' | 'landCover' | 'crowns'> {
  unit: 'tile' | 'quarter';
}

/** `manifest.json`, written last. What it holds beside this is left in it. */
export interface PackManifest {
  tile: string;
  release: string;
  /** stored.ts `generatorsOf('N')`. */
  versions: Record<string, string>;
  /** `BAKER`. */
  baker: string;
  form: PackForm;
  /** `worldHash` of the world sheet that it was baked by. */
  world: string;
  heights: HeightSource;
  options: PackOptions & { unit: 'tile' };
  /** As `DetailStats` (detail.ts) has these. Its times are not here: two bakes give the same manifest. */
  counts: Record<string, number>;
  ok: boolean;
  errors: string[];
  lasting?: number;
  /** The streets that a rule gave their lanes. */
  lanes: LaneStreet[];
  /** The ground that was read, and which of it (seams.ts): they say which buildings beside the tile count for
   * what the page builds. The summary has them too. */
  read: Box;
  region: Region;
  /** Every file by its name, and null where the layer is empty and there is none. */
  layers: Record<Exclude<PackFileName, 'summary'>, FileRecord | null> & { summary: FileRecord };
}

/** Where a file of a tile's pack lies, from the base of all packs: the one place that says so, for who
 * writes packs and who fetches them. */
export const packPath = (tile: TileId, file = 'manifest.json') => `${tileKey(tile)}/${file}`;

/** The SHA-256 of bytes, in hex. */
export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Names a world sheet: the SHA-256 of a text, the line `world sheet 1` and the sheet as JSON, the names in
 * it and in its rules sorted by their UTF-16 units, without what is undefined. The baker and the page both
 * take that of the code (`worldSheet`), not one that somebody edits on the page: whether a pack outlives an
 * edit is for `spoiledBy` to say, which holds the lanes in the manifest against the page's sheets. */
export async function worldHash(sheet: Sheet = worldSheet) {
  const sorted = (_: string, value: unknown) =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  return sha256(new TextEncoder().encode(`world sheet 1\n${JSON.stringify(sheet, sorted)}`));
}

// --- Whether it is the page's ---

/** Why a pack is refused:
 * `release`: it is of another release of the facts;
 * `version`: another version of the code that makes a tile, of the baker or of the form made it, or another
 * world sheet;
 * `option`: it was built by other options;
 * `heights`: its heights are from another source, or synthetic;
 * `lanes`: the page's sheets give one of its streets other lanes;
 * `damaged`: a file is not what the manifest says, or cannot be read, or the manifest cannot be or tells of
 * an error that may not be there the next time. */
export type RefusalReason = 'release' | 'version' | 'option' | 'heights' | 'lanes' | 'damaged';
export interface Refusal {
  reason: RefusalReason;
  /** What differs, for whoever looks into it. */
  detail: string;
}

/** What the page would build a tile by. */
export interface PageBasis extends Pick<
  PackManifest,
  'release' | 'versions' | 'baker' | 'form' | 'world'
> {
  options: PackOptions;
  heights: HeightSource;
  /** Of these only the rules for lanes count, as they hold at the near detail. */
  sheets: Sheets;
}

const text = z.string().min(1);
const hash = z.string().regex(/^[\da-f]{64}$/);
const count = z.int().nonnegative();
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);

/** What says whether the rest can be read at all: a pack of an older baker may be of another shape. */
const headSchema = z.looseObject({
  tile: text,
  release: text,
  versions: z.record(z.string(), z.string()),
  baker: text,
  form: z.looseObject({ linked: text, summary: text, tileBits: count, heightStep: z.number() }),
  world: z.unknown().optional(),
});
const optionsSchema = z.looseObject({
  options: z.record(z.string(), z.unknown()),
  heights: text,
});
const fileSchema = z.looseObject({
  // A name in the tile's folder, and no way out of it.
  file: z.string().regex(/^\w[\w.-]*$/),
  bytes: count,
  sha256: hash,
  form: z.enum(['linked', 'summary']),
  sources: z.looseObject({
    data: z.array(
      z.looseObject({
        name: text,
        of: z.string(),
        credit: text,
        licence: z.string().optional(),
        release: z.string().optional(),
      }),
    ),
    note: z.string(),
  }),
  pictures: count.optional(),
});
const layer = fileSchema.nullable();
const manifestSchema: z.ZodType<PackManifest> = headSchema.extend({
  world: hash,
  heights: z.enum(['mapterhorn', 'synthetic']),
  options: z.looseObject({
    unit: z.literal('tile'),
    cells: z.number(),
    landCover: z.boolean(),
    crowns: z.enum(['model', 'kit']),
  }),
  counts: z.record(z.string(), z.number()),
  ok: z.boolean(),
  errors: z.array(z.string()),
  lasting: count.optional(),
  lanes: z.array(
    z.looseObject({
      ref: text,
      class: z.string(),
      at: z.tuple([z.number(), z.number()]),
      oneWay: z.boolean(),
      rule: z.custom<LaneRule>((rule) => typeof rule === 'string' && isLaneRule(rule)),
      lanes: count,
    }),
  ),
  read: box,
  region: z.looseObject({ own: box, near: box, along: z.array(box), read: box }),
  layers: z.looseObject({
    ...{ streets: layer, ground: layer, summary: fileSchema, rail: layer, bridges: layer },
  }),
});

/** The first of some named values that two do not have alike. */
function firstOther(pack: object, page: object) {
  const [of, by] = [pack, page] as Record<string, unknown>[];
  const name = [...new Set([...Object.keys(by!), ...Object.keys(of!)])].find(
    (key) => of![key] !== by![key],
  );
  return name === undefined ? undefined : `${name}: ${differs(of![name], by![name])}`;
}
const differs = (pack: unknown, page: unknown) =>
  `the pack has ${String(pack)}, the page ${String(page)}`;

/** The first street that the sheets give other lanes than it was built with. */
function otherLanes(streets: readonly LaneStreet[], sheets: Sheets) {
  const own = sheetsAt(sheets, 'N');
  for (const street of streets) {
    const { lanes } = lanesAt(own, street);
    if (lanes !== street.lanes) return `${street.ref}: ${differs(street.lanes, lanes)}`;
  }
  return undefined;
}

type Read = { manifest: PackManifest; refusal?: never } | { manifest?: never; refusal: Refusal };
const refused = (reason: RefusalReason, detail: string): Read => ({ refusal: { reason, detail } });
const unread = ({ issues: [issue] }: z.ZodError) =>
  refused('damaged', `the manifest cannot be read: ${issue!.path.join('.')}: ${issue!.message}`);

/** Reads a manifest, and looks whether its pack is one that the page would have built: all but the files,
 * which are not there yet. The reasons are looked for in the order of `RefusalReason`, as far as
 * the manifest can be read, and the first is told: one of an older baker, of another shape, is of another
 * version and not damaged. */
export function readManifest(content: string, tile: TileId, page: PageBasis): Read {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return refused('damaged', 'the manifest is not JSON');
  }
  const head = headSchema.safeParse(data);
  if (!head.success) return unread(head.error);
  const { release, versions, baker, form, world } = head.data;
  if (head.data.tile !== tileKey(tile))
    return refused('damaged', `the manifest is of ${head.data.tile}, not of ${tileKey(tile)}`);
  if (release !== page.release) return refused('release', differs(release, page.release));
  const other =
    firstOther({ ...versions, baker }, { ...page.versions, baker: page.baker }) ??
    firstOther(form, page.form) ??
    (world === page.world ? undefined : `world sheet: ${differs(world ?? 'none', page.world)}`);
  if (other) return refused('version', other);

  const built = optionsSchema.safeParse(data);
  if (!built.success) return unread(built.error);
  const { unit, cells, landCover, crowns } = page.options;
  const { options, heights } = built.data;
  const asked = { unit, cells, landCover, crowns };
  const option = firstOther(
    Object.fromEntries(Object.keys(asked).map((name) => [name, options[name]])),
    asked,
  );
  if (option) return refused('option', option);
  if (heights === 'synthetic' || heights !== page.heights)
    return refused('heights', differs(heights, page.heights));

  const whole = manifestSchema.safeParse(data);
  if (!whole.success) return unread(whole.error);
  const manifest = whole.data;
  const lanes = otherLanes(manifest.lanes, page.sheets);
  if (lanes) return refused('lanes', lanes);
  const { ok, errors, lasting = 0 } = manifest;
  if (!ok || errors.length !== lasting)
    return refused('damaged', `it was not built whole: ${errors.join('; ') || 'no reason given'}`);
  return { manifest };
}

// --- Edits ---

/** Why a tile may not use its pack under some sheets: they give one of its streets other `lanes` than it was
 * built with. Undefined if it may, as by every other edit: nothing in a pack is made of a building. An edit
 * that is taken back gives the pack back. */
export const spoiledBy = (
  { lanes }: Pick<PackManifest, 'lanes'>,
  sheets: Sheets,
): 'lanes' | undefined => (otherLanes(lanes, sheets) ? 'lanes' : undefined);
