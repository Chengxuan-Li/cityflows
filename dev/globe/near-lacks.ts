// Prototype (not for main): what the agent tools (tools.ts) say of near details: how many are built, what
// each is drawn without, and what of that a proposal cost. No DOM, no three.js.
import type { DetailStats } from './detail';
import { tileKey, type TileId } from './overture';

/** Whether a near detail is as whole as its tile's facts let it be: what it lacks the importer leaves out of
 * them each time. That is the car parks of some tiles. One without its streets is not, whatever the
 * importer does: nobody is to take it for a tile that has none. */
export const isAsWholeAsCanBe = ({
  ok,
  errors,
  lasting = 0,
  counts,
}: Pick<DetailStats, 'ok' | 'errors' | 'lasting' | 'counts'>) =>
  ok && errors.length === lasting && !counts.streetless;

/** How the near detail of a tile stands to the rules and patches in force: built by them, awaited (also
 * where it failed for now and is tried again), or given up. `errors`: what went wrong in it, each after the
 * name of its layer (detail.ts). */
export interface NearState {
  state: 'built' | 'awaited' | 'failed';
  errors: readonly string[];
}
/** A tile that is held, with its near detail if it is to have one. */
interface Holds {
  tile: TileId;
  near?: NearState;
}

/** What a near detail is drawn without. */
export interface Lack {
  tile: string;
  /** `all` where there is none by the rules told of, since it was given up. */
  layers: string[];
  /** The first line of the first error that cost it one of these. */
  error: string;
}
export interface NearDetails {
  /** Those that are built by the rules told of, and those that are not yet: of these nothing is known. */
  built: number;
  awaited: number;
  /** Those that lack a layer by these rules. */
  lacking: Lack[];
  note?: string;
}

/** The layers that an error of a near detail cost it. The importer's own are of more than one (detail.ts). */
const layersOf = (error: string) =>
  error.startsWith('import: streets and rails left out')
    ? ['streets', 'rail']
    : error.startsWith('import: car parks left out')
      ? ['car parks']
      : [error.split(':')[0]!];
/** What a tile's near detail lacks beside what it `had` to do without already. */
function lackOf({ tile, near }: Holds, had: readonly string[] = []): Lack[] {
  if (!near || near.state === 'awaited' || had.includes('all')) return [];
  const costs = (near.errors.length || near.state === 'built' ? near.errors : ['no reason given'])
    .map((error) => ({ error, layers: near.state === 'failed' ? ['all'] : layersOf(error) }))
    .map(({ error, layers }) => ({ error, layers: layers.filter((name) => !had.includes(name)) }))
    .filter(({ layers }) => layers.length);
  if (!costs.length) return [];
  return [
    {
      tile: tileKey(tile),
      layers: [...new Set(costs.flatMap(({ layers }) => layers))],
      // A stack can follow on the same line.
      error: costs[0]!.error.split(/\n|\s{2,}at /)[0]!,
    },
  ];
}

/** The near details of tiles, by the rules in force. */
export function nearDetailsOf(tiles: readonly Holds[]): NearDetails {
  const count = (state: string) => tiles.filter(({ near }) => near?.state === state).length;
  const awaited = count('awaited');
  return {
    ...{ built: count('built'), awaited, lacking: tiles.flatMap((one) => lackOf(one)) },
    ...(awaited && {
      note: 'What those awaited will lack is not known before they are built: ask again once they are drawn.',
    }),
  };
}

/** The layers that near details lack by the rules in force, by tile; of an awaited one nothing is known. */
export type Lacked = ReadonlyMap<string, string[]>;
export const lackedBy = (tiles: readonly Holds[]): Lacked =>
  new Map(
    tiles
      .filter(({ near }) => near && near.state !== 'awaited')
      .map((one) => [tileKey(one.tile), lackOf(one).flatMap(({ layers }) => layers)]),
  );

const notPreviewed =
  'What near details lack by this is known only while it is previewed: preview it, and compare again once it is drawn.';

/** The near details by a proposal, and what it cost them: `lost`, the layers that they had before it.
 * `lacked`: what they lacked then; without it the proposal is not previewed, and all are still to be built
 * by it. `known`: how many could be held against what was before. */
export function nearAgainst(
  tiles: readonly Holds[],
  lacked: Lacked | undefined,
): { nearDetail: NearDetails & { lost: Lack[] }; known: number } {
  if (!lacked) {
    const awaited = tiles.filter(({ near }) => near).length;
    const note = awaited ? { note: notPreviewed } : {};
    return { nearDetail: { built: 0, awaited, lacking: [], ...note, lost: [] }, known: 0 };
  }
  const nearDetail = nearDetailsOf(tiles);
  const known = tiles.filter(
    ({ tile, near }) => near && near.state !== 'awaited' && lacked.has(tileKey(tile)),
  );
  const unsure = nearDetail.lacking.filter(({ tile }) => !lacked.has(tile)).length;
  if (unsure)
    nearDetail.note = [
      ...(nearDetail.note ? [nearDetail.note] : []),
      `Of ${unsure} of those that lack a layer it is not known whether they had it before the preview, and ok does not say it.`,
    ].join(' Also: ');
  const lost = known.flatMap((one) => lackOf(one, lacked.get(tileKey(one.tile))));
  return { nearDetail: { ...nearDetail, lost }, known: known.length };
}
