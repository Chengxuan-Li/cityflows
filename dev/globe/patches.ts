// Prototype (not for main): patches, a person's or an agent's corrections of single buildings. A
// patch file is a small licensed file of facts, each addressed to an object by its source ref; it
// is read here and indexed by tile. assemble.ts applies the patches, sheets.ts says what they win
// over. No DOM, no network.
//
// A tile that draws a building applies the patches with its ref that are anchored in that tile or
// in one of its eight neighbours. The limit: a building that crosses more than three tiles in a row
// is drawn by several of them, a stretch each (assemble.ts joins the pieces of a tile and its
// neighbours only), and a stretch whose tile is no neighbour of the anchor's stays unpatched. Such
// a patch is reported as `too-large`.
import { z } from 'zod';
import { hashText } from '../../src/geo/seed';
import type { RoofShape } from '../../src/schema/city';
import { lonLatToUnit, tileKey, tileOfUnit, tilesRound, type TileId } from './overture';
import { shapesOf } from './sheets';

/** The roof shapes the map's own facts may have (overture.ts, `factsOf`). */
const roofShapes = [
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
] as const satisfies readonly RoofShape[];

/** The wall materials the app's walls can show (`mappedMaterial`, src/render3d/facade-style.ts),
 * by one name each. */
export const wallMaterials = [
  'brick',
  'clay',
  'plaster',
  'cement_block',
  'stone',
  'concrete',
  'metal',
  'wood',
  'timber_framing',
  'glass',
] as const;

const operators = new Set(['AND', 'OR', 'WITH']);
/** SPDX's ways to say that no licence is named. */
const unnamed = new Set(['NONE', 'NOASSERTION']);
const isName = (word: string | undefined, pattern: RegExp) =>
  word !== undefined && pattern.test(word) && !operators.has(word) && !unnamed.has(word);

/** Whether a text is well formed as an SPDX licence expression: licence ids (letters, digits, `.`
 * and `-`, with an optional `+`, or a `LicenseRef-`, which may follow a `DocumentRef-` and a
 * colon) joined by `AND`, `OR` and `WITH`, with parentheses. Whether SPDX lists the id is not
 * checked. */
export function isLicenceExpression(text: string) {
  const words = text.match(/[()]|[^\s()]+/g) ?? [];
  let open = 0,
    /** A licence or a `(` comes next, rather than an operator or a `)`. */
    operand = true;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (operand) {
      if (word === '(') open++;
      else if (
        isName(word, /^((DocumentRef-[\w.-]+:)?LicenseRef-[a-z\d.-]+|[a-z\d][a-z\d.-]*\+?)$/i)
      ) {
        operand = false;
        if (words[i + 1] === 'WITH') {
          if (!isName(words[i + 2], /^[a-z\d][a-z\d.-]*$/i)) return false;
          i += 2;
        }
      } else return false;
    } else if (word === ')') {
      if (--open < 0) return false;
    } else if (word === 'AND' || word === 'OR') operand = true;
    else return false;
  }
  return !operand && open === 0;
}

const text = z.string().trim().min(1);
const colour = z.string().regex(/^#([\da-f]{3}|[\da-f]{6})$/i, 'expected a colour as #rrggbb');

const headerSchema = z.object({
  /** Names the file: of two with one id, the last given counts. */
  id: text,
  licence: z
    .string('names no licence: give an SPDX identifier, for example ODbL-1.0')
    .trim()
    .refine(isLicenceExpression, 'names no licence: give an SPDX identifier, for example ODbL-1.0'),
  /** Whom to name for the values. */
  credit: text,
  /** Where the values come from: a survey, a photograph, an address on the web. */
  source: text,
  date: z.iso.date(),
});

const valuesSchema = z
  .strictObject({
    /** Metres from the ground to the top, the roof included. */
    height: z.number().positive().max(1200),
    /** Floors under the roof. */
    levels: z.int().min(1).max(250),
    roofShape: z.enum(roofShapes),
    /** Metres. */
    roofHeight: z.number().nonnegative().max(300),
    roofColour: colour,
    wallColour: colour,
    wallMaterial: z.enum(wallMaterials),
  })
  .partial()
  .refine((set) => Object.keys(set).length > 0, 'sets no property');

/** Web Mercator's tiles end here. */
const MAX_LAT = 85.05;

const patchSchema = z.strictObject({
  ref: z
    .string()
    .regex(
      /^(osm:(node|way|relation)\/[1-9]\d*|overture:building\/[\w-]+)$/,
      'expected a building as osm:way/123, osm:relation/123 or overture:building/<id>',
    ),
  /** Longitude and latitude of a place on the object. It says which tile to look in, and never
   * what the patch applies to. */
  anchor: z.tuple([z.number().min(-180).lt(180), z.number().min(-MAX_LAT).max(MAX_LAT)]),
  set: valuesSchema,
  /** What the values were read from: an address of a photograph, a sentence. */
  evidence: text.optional(),
  confidence: z.number().min(0).max(1).optional(),
});

export type PatchHeader = z.infer<typeof headerSchema>;
export type PatchValues = z.infer<typeof valuesSchema>;
export type Patch = z.infer<typeof patchSchema>;

/** A patch that was not taken, and why. Nothing of it is applied. */
export interface RejectedPatch {
  /** Its place in the file's list, from 0. */
  index: number;
  /** As the file has it, where that is a text. */
  ref?: string;
  reason: string;
}

export interface PatchFile {
  header: PatchHeader;
  patches: Patch[];
  rejected: RejectedPatch[];
}

/** A patch with the header of its file, as tiles get it: what a value needs to say its source. */
export interface PlacedPatch extends Patch {
  file: PatchHeader;
}

/** A patch that found no object to change, or not the whole of it. */
export interface UnmatchedPatch {
  /** The file's id. */
  file: string;
  ref: string;
  anchor: [number, number];
  /** The tile that reports it. */
  tile: string;
  /** `no-object`: the tile of the anchor holds no building with the ref. `too-large`: the building
   * crosses more tiles than a patch reaches, so stretches of it may be drawn without the patch. */
  reason: 'no-object' | 'too-large';
  /** The nearest building of that tile (the patch's own where it is too large), and metres from the
   * anchor to its outline, 0 inside. */
  nearest?: { ref: string; distanceM: number };
}

export interface AppliedPatch {
  /** The file's id. */
  file: string;
  ref: string;
  anchor: [number, number];
  /** Of a building mapped in parts: a patch changes the building and not its parts, which keep
   * their own roofs, and those counted in `ownHeight` their own height or floors. They may hide
   * what the patch changed. */
  parts?: { total: number; ownHeight: number };
}

/** What became of the patches a tile was given. */
export interface PatchReport {
  applied: AppliedPatch[];
  unmatched: UnmatchedPatch[];
}

/** The reports of several tiles as one. A patch whose anchor misses its building's tile by a little
 * has no object in the tile of the anchor, and the tile next to it applies it: that is no unmatched
 * patch. */
export function wholeReport(reports: readonly PatchReport[]): PatchReport {
  const key = ({ file, ref, anchor }: AppliedPatch) => JSON.stringify([file, ref, anchor]);
  const applied = new Map(reports.flatMap((r) => r.applied).map((patch) => [key(patch), patch]));
  const unmatched = new Map(
    reports
      .flatMap((r) => r.unmatched)
      .filter((patch) => patch.reason === 'too-large' || !applied.has(key(patch)))
      .map((patch) => [key(patch), patch]),
  );
  return { applied: [...applied.values()], unmatched: [...unmatched.values()] };
}

const reasonOf = (error: z.ZodError) =>
  error.issues
    .map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message))
    .join('; ');

/** A patch file is at most this long, bytes. */
export const PATCH_FILE_BYTES = 4e6;
const refuseLength = () => {
  throw new Error(`Patch file refused: it is longer than ${PATCH_FILE_BYTES / 1e6} MB`);
};

/** The text of a patch file that was dropped or fetched. Throws if it is too long: before it is read
 * where its length is known, and as soon as too much has come where it is not. */
export async function patchText(from: Blob | Response): Promise<string> {
  if (from instanceof Blob) return from.size > PATCH_FILE_BYTES ? refuseLength() : from.text();
  if (Number(from.headers.get('Content-Length')) > PATCH_FILE_BYTES) {
    await from.body?.cancel();
    refuseLength();
  }
  const reader = from.body?.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  for (let got = await reader?.read(); got?.value; got = await reader!.read()) {
    length += got.value.byteLength;
    if (length > PATCH_FILE_BYTES) {
      await reader!.cancel();
      refuseLength();
    }
    parts.push(got.value);
  }
  return new Blob(parts).text();
}

/** Reads a patch file. Throws where the file as a whole is refused: too long, no JSON, or a header that
 * lacks its licence or another field. A patch that is not valid is rejected on its own. */
export function readPatchFile(content: string): PatchFile {
  if (new Blob([content]).size > PATCH_FILE_BYTES) refuseLength();
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new Error(`Patch file refused: not JSON (${(error as Error).message})`, { cause: error });
  }
  const file = z.object({ header: headerSchema, patches: z.array(z.unknown()) }).safeParse(data);
  if (!file.success) throw new Error(`Patch file refused: ${reasonOf(file.error)}`);
  const patches: Patch[] = [],
    rejected: RejectedPatch[] = [];
  file.data.patches.forEach((entry, index) => {
    const read = patchSchema.safeParse(entry);
    if (read.success) patches.push(read.data);
    else {
      const ref = (entry as { ref?: unknown } | null)?.ref;
      rejected.push({
        index,
        ...(typeof ref === 'string' && { ref }),
        reason: reasonOf(read.error),
      });
    }
  });
  return { header: file.data.header, patches, rejected };
}

/** The zoom-14 tile that holds a patch's anchor. */
export const anchorTile = ({ anchor }: Patch) => tileOfUnit(...lonLatToUnit(...anchor));

/** Whether a patch may change a zoom-14 tile: it is anchored there or in one of the eight tiles
 * round it. A building is drawn by the tile of its middle, which need not be the anchor's. */
export function touches(patch: Patch, tile: TileId) {
  const { x, y } = anchorTile(patch);
  return Math.abs(x - tile.x) <= 1 && Math.abs(y - tile.y) <= 1;
}

/** The tiles a patch may change. */
function touchedTiles(patch: Patch): TileId[] {
  const { x, y } = anchorTile(patch);
  return [-1, 0, 1].flatMap((dy) =>
    [-1, 0, 1].map((dx): TileId => ({ z: 14, x: x + dx, y: y + dy })),
  );
}

/** The patches that touch a tile, as they go to a worker. */
export interface TilePatches {
  patches: PlacedPatch[];
  /** Names them, for the cache key; empty where there are none. */
  hash: string;
}

export interface PatchSet {
  /** From the oldest to the newest. */
  files: PatchFile[];
  /** The patches that touch a tile, a later one after those it wins over. A tile coarser than
   * zoom 14 has those of the zoom-14 tiles below it. */
  at(tile: TileId): TilePatches;
  /** Those that a zoom-14 tile's near detail reads: `at` of the tile, and of the eight beside it, whose
   * buildings stand in its margin (seams.ts `buildingsBeside`). Of one that touches these alone, only
   * what gives a building its shape: the tile does not draw it. */
  round(tile: TileId): TilePatches;
}

/** Patch files as one set, indexed by tile. The order of the files does not matter: they stand by
 * date, then by id, and a later patch wins over an earlier one. */
export function patchSet(given: readonly PatchFile[]): PatchSet {
  const key = ({ header }: PatchFile) => `${header.date} ${header.id}`;
  const files = [...new Map(given.map((file) => [file.header.id, file])).values()].sort((a, b) =>
    key(a) < key(b) ? -1 : 1,
  );
  const placed = files.flatMap((file) =>
    file.patches.map((patch): PlacedPatch => ({ ...patch, file: file.header })),
  );
  const byTile = new Map<string, PlacedPatch[]>();
  for (const patch of placed)
    for (const tile of touchedTiles(patch)) {
      const list = byTile.get(tileKey(tile));
      if (list) list.push(patch);
      else byTile.set(tileKey(tile), [patch]);
    }
  const below = ({ z, x, y }: TileId) =>
    placed.filter((patch) =>
      touchedTiles(patch).some((t) => t.x >> (14 - z) === x && t.y >> (14 - z) === y),
    );
  const named = (patches: PlacedPatch[]): TilePatches => ({
    patches,
    hash: patches.length ? hashText(JSON.stringify(patches)).toString(16).padStart(8, '0') : '',
  });
  return {
    files,
    at: (tile) => named(tile.z === 14 ? (byTile.get(tileKey(tile)) ?? []) : below(tile)),
    round(tile) {
      const beside = tilesRound(tile);
      return named(
        placed.flatMap((patch) => {
          if (touches(patch, tile)) return [patch];
          return beside.some((at) => touches(patch, at)) ? shapesOf(patch) : [];
        }),
      );
    },
  };
}
