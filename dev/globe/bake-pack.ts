// Prototype (not for main): bakes street packs (street-pack.ts), what a page may fetch in place of building it:
// the hosted half of a near detail, and the summary by which the page builds the rest (near-local.ts). It is
// made as bake.ts makes a whole tile, by the page's own code, and is the module that bench/globe-bake.mjs loads.
import {
  caught,
  eachOf,
  failed,
  foundOf,
  noCounts,
  pageOptions,
  sheets,
  sourcesOf,
  standingIn,
  withoutPaths,
  withoutPictures,
  type BakeOptions,
  type BakeReads,
  type Maker,
  type Outcome,
  type RunOptions,
  type Sources,
  type State,
} from './bake';
import { buildDetail, type DetailStats } from './detail';
import { factsOf, keptOf, type KeptPart } from './job-detail';
import { isAsWholeAsCanBe } from './near-lacks';
import type { Summary } from './near-summary';
import { tileFrame, tileKey, type TileId } from './overture';
import { nowhereIn } from './pack';
import { layerFile, readLayer, readSummaryFile, summaryFile } from './pack-file';
import type { Region } from './seams';
import { sheetsAt } from './sheets';
import { generatorsOf } from './stored';
import {
  BAKER,
  packFiles,
  packForm,
  sha256,
  worldHash,
  type FileRecord,
  type PackFileName,
  type PackManifest,
} from './street-pack';
import { heightAt } from './worker-data';

export * from './bake';
export { packPath } from './street-pack';

/** The layers of a pack. */
const hosted = packFiles.filter((name) => name !== 'summary');
export type PackBasisOptions = Pick<BakeOptions, 'release' | 'heights'>;

/** Where what is in a file of a pack came from. No building is named, since no file has anything of one: none
 * is read for it. */
function packSourcesOf(name: PackFileName, options: PackBasisOptions): Sources {
  const { data, note } = sourcesOf(options);
  const of = {
    streets: 'streets, paths, places and parking',
    ground: 'land and water',
    rail: 'railways',
    bridges: 'streets and railways on bridges and in tunnels',
    summary: 'streets, paths, railways, land and water',
  }[name];
  return {
    data: data.map((source) =>
      source.name === 'OpenStreetMap'
        ? { ...source, of: `${of}, through Overture Maps Foundation` }
        : source.name === 'Overture Maps Foundation'
          ? { ...source, of: 'the same: its themes transportation and base' }
          : source,
    ),
    note,
  };
}

/** What a pack is made by. One that is there already is taken for the one asked for by these. */
const packBasisOf = async (tile: TileId, { release, heights }: PackBasisOptions) =>
  ({
    ...{ tile: tileKey(tile), release, versions: generatorsOf('N'), baker: BAKER },
    ...{ form: packForm, world: await worldHash(), heights },
    options: { unit: 'tile', ...pageOptions },
  }) satisfies Partial<PackManifest>;
type PackBasis = Awaited<ReturnType<typeof packBasisOf>>;

/** What was made of a tile for its pack. */
export interface PackMade {
  /** Why there is no pack: what the tile lacks. Empty where there is one, and its files are written. */
  lacks: string[];
  /** Or that it lacks nothing, and has more of something than a page takes from a host (near-limits.ts). */
  past?: string[];
  /** What its manifest says beside what it was made by. */
  says?: Omit<PackManifest, keyof PackBasis>;
  /** What was written to the console as an error. */
  warnings: string[];
  /** Milliseconds: to the end of the build, and with the files. */
  ms: { build: number; whole: number };
}

/** Makes the pack of a tile, and hands over its files, but for the manifest: all of them, or none where the
 * hosted half is not as whole as its facts let it be. Nothing of the other half is made (near-local.ts).
 * One tile at a time, as `bakeTile`. */
export async function bakePack(
  tile: TileId,
  options: PackBasisOptions,
  reads: BakeReads,
  keep: (file: string, bytes: Uint8Array<ArrayBuffer>) => void,
): Promise<PackMade> {
  const started = performance.now();
  const frame = tileFrame(tile);
  const parts: KeptPart[] = [];
  let summary: Summary | undefined, region!: Region, stats!: DetailStats;
  const nothing = () => undefined;
  const warnings = await standingIn(options.heights, reads, nothing, async () => {
    const job = { id: 1, tile, sheets };
    const read = await factsOf(job, started, nothing, { hosted: true });
    region = read.region;
    const asked = {
      ...{ ...pageOptions, layers: hosted, hostedOnly: true },
      sheets: sheetsAt(sheets, 'N'),
    };
    const made = buildDetail(frame, read.facts, [], heightAt, asked, [], {
      handOver: (_, whole) => void (summary = whole),
    });
    stats = made.stats;
    for (const { transfer, ...part } of made.parts) {
      void transfer;
      for (const what of nowhereIn(part.layer))
        console.error(`near detail ${tileKey(tile)} is nowhere in ${what}`);
      parts.push(keptOf(part));
    }
  });
  const build = performance.now() - started;
  const partsOf = (name: string) => parts.filter(({ about }) => about.name === name);
  const { ok, lasting, counts, lanes } = stats;
  const errors = stats.errors.map(withoutPaths);
  const lacks = isAsWholeAsCanBe(stats)
    ? hosted.filter((name) => !partsOf(name).length).map((name) => `${name}: it was not made`)
    : errors.length
      ? errors
      : ['there is no near detail'];
  if (!summary && !lacks.length) lacks.push('there is no summary');
  if (!summary || lacks.length)
    return { lacks, warnings, ms: { build, whole: performance.now() - started } };

  // Read as a page reads it, which holds it to the limits for a stranger's (near-limits.ts). The job that made it
  // did not, and has noted all that is past one: a page builds such a tile itself.
  const told = await summaryFile(summary);
  const refusal = await caught<{ error?: string }>(async () => {
    await readSummaryFile(told);
    return {};
  }, failed);
  // Nor can it be anything else than too much, or too large a file: that job has read these very bytes.
  const none = (past: string[]): PackMade => ({
    ...{ lacks, past, warnings, ms: { build, whole: performance.now() - started } },
  });
  if (refusal.error !== undefined)
    return none((stats.past ?? [refusal.error]).map((why) => `summary: ${why}`));

  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const tooLarge: string[] = [];
  const record = async (
    name: PackFileName,
    bytes: Uint8Array<ArrayBuffer>,
    pictures = 0,
  ): Promise<FileRecord> => {
    const file = `${name}.pack`;
    files.set(file, bytes);
    return {
      ...{ file, bytes: bytes.length, sha256: await sha256(bytes) },
      form: name === 'summary' ? 'summary' : 'linked',
      sources: packSourcesOf(name, options),
      ...(pictures && { pictures }),
    };
  };
  const recordOf = async (name: (typeof hosted)[number]) => {
    const own = partsOf(name);
    if (!own.some(({ layer }) => layer.objects.length)) return null;
    const pictures = withoutPictures(own);
    const bytes = await layerFile(tile, own);
    // What the page would refuse is no pack: for its size, which is told so (pack-file.ts `ROOM`), or for a
    // fault of the writer.
    const { error } = await caught<{ error?: string }>(async () => {
      await readLayer(bytes);
      return {};
    }, failed);
    if (error?.endsWith(' at most')) tooLarge.push(`${name}: ${error}`);
    else if (error !== undefined) throw new Error(error);
    return record(name, bytes, pictures);
  };
  const layers = {
    streets: await recordOf('streets'),
    ground: await recordOf('ground'),
    summary: await record('summary', told),
    rail: await recordOf('rail'),
    bridges: await recordOf('bridges'),
  };
  if (tooLarge.length) return none(tooLarge);
  // Not before all are made: a pack is there whole or not at all.
  for (const [file, bytes] of files) keep(file, bytes);
  return {
    lacks,
    says: {
      ...{ counts, ok, errors, ...(lasting && { lasting }), lanes },
      ...{ read: region.read, region, layers },
    },
    warnings,
    ms: { build, whole: performance.now() - started },
  };
}

/** Whether the files that a manifest names are there with the size it gives (`hasItsFiles`). */
export const hasPackFiles = (
  { layers }: PackManifest,
  sizeOf: (file: string) => number | undefined,
) => Object.values(layers).every((record) => !record || sizeOf(record.file) === record.bytes);

export type PackOutcome = Pick<Outcome, 'error' | 'memory' | 'cpuMs'> & { made?: PackMade };
/** `made`: it has a pack. `incomplete`: the tile lacks something, which may be there the next time. `past`: it
 * is whole, and past a limit for what comes from a host, as it will be each time: a page builds it itself, with
 * all that is in it. `failed`: there is nothing of it. */
export type PackState = State | 'past';
/** What a run says of a tile. */
export interface PackNews {
  tile: string;
  state: PackState;
  /** It was there. */
  skipped: boolean;
  /** Why it has none, or what the importer leaves out of it each time. */
  why: string[];
  manifest?: PackManifest;
  outcome?: PackOutcome;
}
export interface PackBakery {
  /** The manifest of a pack that is there already. One that cannot be read is as good as none. */
  found(tile: TileId): PackManifest | undefined;
  /** Makes a pack, and writes its files. */
  bake(tile: TileId): Promise<PackOutcome>;
  /** Writes the text of a manifest: the last thing that is written of a tile, and only of one with a pack. */
  keep(tile: TileId, manifest: string): void;
  tell?(news: PackNews): void;
}

/** Bakes the packs of tiles, as `bakeAll` bakes tiles. A tile without a pack has no manifest, and is made
 * again the next time. Two runs of the same code write the same: a manifest says nothing of time,
 * place or memory. */
export async function bakePacks(
  tiles: readonly TileId[],
  options: PackBasisOptions,
  { commit, clean, node }: Maker,
  { found, bake, keep, tell }: PackBakery,
  { jobs = 1 }: Pick<RunOptions, 'jobs'> = {},
) {
  const counts = { ...noCounts(), past: 0 };
  await eachOf(tiles, jobs, async (tile) => {
    const basis = await packBasisOf(tile, options);
    const before = await foundOf(() => found(tile), basis);
    const say = (state: PackState, why: string[], more: Partial<PackNews> = {}) => {
      counts[state]++;
      tell?.({ tile: basis.tile, state, skipped: false, why, ...more });
    };
    if (before) {
      counts.skipped++;
      return say('made', before.errors, { skipped: true, manifest: before });
    }
    const outcome = await caught<PackOutcome>(() => bake(tile), failed);
    const { made, error } = outcome;
    if (error !== undefined || !made)
      return say('failed', [withoutPaths(error ?? 'nothing was made')], { outcome });
    if (made.past) return say('past', made.past, { outcome });
    if (!made.says) return say('incomplete', made.lacks, { outcome });
    const manifest = { ...basis, commit, clean, node, ...made.says };
    const kept = await caught<{ error?: string }>(() => {
      keep(tile, `${JSON.stringify(manifest)}\n`);
      return {};
    }, failed);
    if (kept.error !== undefined) return say('failed', [kept.error], { outcome });
    say('made', manifest.errors, { manifest, outcome });
  });
  return counts;
}
