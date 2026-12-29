// Prototype (not for main): what an edit of the rules or of the patches changes. Each tile has a record
// of what it was built by (`Uses`): against it the page sees which tiles an edit can reach, without a
// look at their geometry; the buildings of those are resolved again, by their facts, and those that
// come out otherwise are what is built anew (replace.ts, job-rebuild.ts). No DOM, no three.js.
import { drawnAs, type Pick as Picked } from './assemble';
import { hashText } from '../../src/geo/seed';
import { unitToLonLat, type TileFrame, type TileId } from './overture';
import type { PlacedPatch } from './patches';
import {
  onlyPaints,
  outlineVersion,
  paintedAs,
  patchVersion,
  regionTouches,
  resolve,
  ruleVersion,
  rulesRead,
  scopeAt,
  shapeAs,
  type Property,
  type Resolved,
  type Ruling,
  type Scope,
  type Sheets,
} from './sheets';

/** What a tile's buildings asked of one rule, as it was in one scope. */
export interface RuleUse {
  rule: Property;
  scope: string;
  version: string;
  /** Buildings it was asked about, and those whose drawn value it gave: the map or a patch may give
   * the value, and a rule that was asked can decide by its next version. */
  read: number;
  won: number;
  /** Of the world's rules: how many of the buildings asking stand in the region, which has none of its
   * own; absent for none. */
  inside?: number;
}

/** What a tile was built by. Plain data, sent and stored with it. That of a zoom-14 tile's own view goes on
 * to say what it is drawn by where rules change that leave its shape alone (`recordAnew`). */
export interface Uses {
  /** Its buildings by the scope they stand in, and by class (`BuildingFacts.sub`). */
  scopes: Record<string, number>;
  classes: Record<string, number>;
  rules: RuleUse[];
  /** The region whose outline touches it, and that outline's version. */
  region?: { name: string; outline: string };
  /** The version of the patches that touch it: of what they say of shapes, and of all. */
  patches: { shape: string; all: string };
  /** The versions of the code that made it, as in its key (stored.ts `generatorsOf`). */
  generators: Record<string, string>;
  /** Of a tile's own view, what it was read as: the version of its buildings (assemble.ts) and of its
   * ground. Some of its buildings can be made anew only from the very same. `known`: of what its picks
   * tell, by which the near detail over it is edited too. */
  read?: { buildings: string; ground: string; known: string };
}

/** What is asked of a building's facts. */
type Asked = Pick<Picked, 'ref' | 'box' | 'facts' | 'areaM2' | 'partFloors'>;

/** The scope a building stands in (assemble.ts takes the middle of its box). Where no region is, there
 * is one scope for all. */
function scopesOf({ cx, cy, mPerUnit }: TileFrame, sheets: Sheets) {
  const everywhere = sheets.region ? undefined : scopeAt(sheets, 0, 0);
  return ({ box: [x0, y0, x1, y1] }: Asked): Scope => {
    if (everywhere) return everywhere;
    const { lon, lat } = unitToLonLat(cx + (x0 + x1) / 2 / mPerUnit, cy + (y0 + y1) / 2 / mPerUnit);
    return scopeAt(sheets, lon, lat);
  };
}

const regionOn = ({ region }: Sheets, ground: readonly TileId[]) =>
  ground.some((tile) => regionTouches(region, tile)) ? region : undefined;

const versionsOf = (patches: readonly PlacedPatch[]) => ({
  shape: patchVersion(patches),
  all: patchVersion(patches, true),
});

const add = (counts: Record<string, number>, name: string, n = 1) =>
  (counts[name] = (counts[name] ?? 0) + n);

/** The rules that gave a building's drawn values, by the reasons for them, with the scope of each and what
 * it gave. The reasons that name a scope are rules' values. Of the roof of an outbuilding, flat whatever the
 * rules say, the reason names none. */
export const wonBy = (why: Resolved['why']) =>
  Object.values(why).flatMap(({ rule, scope, value }) =>
    rule && scope ? [{ rule, scope, value }] : [],
  );
/** The rules that a building asks, as it is resolved. */
export const askedBy = (
  { facts, areaM2, partFloors }: Pick<Asked, 'facts' | 'areaM2' | 'partFloors'>,
  why: Resolved['why'],
  sheet: Scope['sheet'],
) => {
  const floors = facts.levels !== undefined || why.levels?.source === 'patch';
  return rulesRead(facts, areaM2, sheet, { floors, partFloors });
};

/** What buildings asked of the rules: part of a record. `why`: the reasons for how each is drawn. */
export function recordOf(
  buildings: Iterable<
    Pick<Asked, 'facts' | 'areaM2' | 'partFloors'> & { why: Resolved['why']; scope: Scope }
  >,
): Pick<Uses, 'scopes' | 'classes' | 'rules'> {
  const scopes: Uses['scopes'] = {},
    classes: Uses['classes'] = {},
    rules = new Map<string, RuleUse>();
  for (const building of buildings) {
    const { facts, why, scope } = building;
    const { sheet, from, region } = scope;
    add(scopes, region ?? 'world');
    add(classes, facts.sub ?? 'yes');
    const won = new Set(wonBy(why).map(({ rule }) => rule));
    for (const rule of askedBy(building, why, sheet)) {
      const scope = from[rule] ?? 'world',
        key = `${rule} ${scope}`;
      let use = rules.get(key);
      if (!use)
        rules.set(key, (use = { rule, scope, version: ruleVersion(sheet[rule]), read: 0, won: 0 }));
      use.read++;
      if (won.has(rule)) use.won++;
      if (region && scope !== region) use.inside = (use.inside ?? 0) + 1;
    }
  }
  return { scopes, classes, rules: [...rules.values()] };
}

/** The record of a tile, from what it draws. `ruling`: what made it, its sheets as they hold at its
 * level (`sheetsAt`), its patches those that touch it. `ground`: the tiles its buildings stand in, if
 * not its own. */
export function usesOf(
  frame: TileFrame,
  picks: readonly (Asked & { why: Resolved['why'] })[],
  { sheets, patches = [] }: Ruling,
  generators: Record<string, string>,
  ground: readonly TileId[] = [frame.tile],
): Uses {
  const scopeOf = scopesOf(frame, sheets);
  const region = regionOn(sheets, ground);
  return {
    ...recordOf(picks.map((pick) => ({ ...pick, scope: scopeOf(pick) }))),
    ...(region && { region: { name: region.name, outline: outlineVersion(region) } }),
    patches: versionsOf(patches),
    generators,
  };
}

/** The record of a zoom-14 tile's own view that stays as it was built, or was painted, under other rules
 * and patches: `picks` say by now what gives each value. It is that of a tile built by those, so what the
 * page tells of a rule holds, and an edit that is taken back leaves the record that was there. */
export const recordAnew = (
  frame: TileFrame,
  { generators, read }: Uses,
  picks: Parameters<typeof usesOf>[1],
  ruling: Ruling,
): Uses => ({ ...usesOf(frame, picks, ruling, generators), ...(read && { read }) });

/** What a tile's own view was read as (`Uses.read`). */
export const readAs = (
  { read: buildings, known }: { read: string; known: string },
  { heights, baseM }: { heights: string; baseM: number },
): NonNullable<Uses['read']> => ({ buildings, ground: `${baseM} ${hashText(heights)}`, known });
/** Whether two were read as the same; not where one does not say. */
export const readAlike = (a: Uses['read'], b: Uses['read']) =>
  a !== undefined && a.buildings === b?.buildings && a.ground === b.ground;

/** Records as one. A coarse tile's comes from the towns of its ground and from the boxes of its
 * children; `first` says all that is no building's. */
export function joinUses(
  first: Uses,
  ...others: readonly Pick<Uses, 'scopes' | 'classes' | 'rules'>[]
): Uses {
  const joined = structuredClone(first);
  for (const { scopes, classes, rules } of others) {
    for (const [name, n] of Object.entries(scopes)) add(joined.scopes, name, n);
    for (const [name, n] of Object.entries(classes)) add(joined.classes, name, n);
    for (const use of rules) {
      const same = joined.rules.find(({ rule, scope }) => rule === use.rule && scope === use.scope);
      if (!same) joined.rules.push({ ...use });
      else {
        same.read += use.read;
        same.won += use.won;
        if (use.inside) same.inside = (same.inside ?? 0) + use.inside;
      }
    }
  }
  return joined;
}

/** What an edit can do to a tile. `paint`: colours alone (palette.ts `repaint`). `object`: some of its
 * buildings may have another shape, which is seen by resolving them again. `tile`: more than its
 * buildings is another, as where a region's outline is drawn on its ground. */
export type Reach = 'none' | 'paint' | 'object' | 'tile';

/** What the rules and patches of `ruling` (as `usesOf` takes them) can do to a tile that was built as
 * `uses` says. It reads the record and nothing of the tile. */
export function reachOf(
  uses: Uses,
  tile: TileId,
  { sheets, patches = [] }: Ruling,
  ground: readonly TileId[] = [tile],
): Reach {
  const region = regionOn(sheets, ground);
  if ((region && outlineVersion(region)) !== uses.region?.outline) return 'tile';
  const versions = versionsOf(patches);
  // A region by another name says so where a building tells why it looks as it does.
  if (versions.shape !== uses.patches.shape || region?.name !== uses.region?.name) return 'object';
  const changed = uses.rules.filter(({ rule, scope, version, inside }) => {
    const own = region?.sheet[rule];
    if (region && scope === region.name) return ruleVersion(own) !== version;
    // What asked the world stands in the region, which has a rule of its own now.
    return (own !== undefined && inside) || ruleVersion(sheets.world[rule]) !== version;
  });
  if (changed.some(({ rule }) => !onlyPaints(rule))) return 'object';
  return changed.length || versions.all !== uses.patches.all ? 'paint' : 'none';
}

/** The tiles an edit can reach, by name; the others stay as they are. `rulingAt`: the rules and patches
 * after it, as a tile gets them. */
export function tilesReached<T extends { name: string; tile: TileId; uses: Uses }>(
  tiles: Iterable<T>,
  rulingAt: (tile: T) => Ruling,
): Map<string, Reach> {
  const reached = new Map<string, Reach>();
  for (const tile of tiles) {
    const reach = reachOf(tile.uses, tile.tile, rulingAt(tile));
    if (reach !== 'none') reached.set(tile.name, reach);
  }
  return reached;
}

/** How a building is drawn, and why (`Pick`). */
export type Drawn = Pick<Picked, 'drawn' | 'why' | 'scope'>;

/** A tile's buildings resolved again, from their facts, in their order, each with the scope it is in. */
export function resolvedBy(
  frame: TileFrame,
  picks: readonly Asked[],
  { sheets, patches = [] }: Ruling,
): { resolved: Resolved; scope: Scope }[] {
  const byRef = new Map<string, PlacedPatch[]>();
  for (const patch of patches) byRef.set(patch.ref, [...(byRef.get(patch.ref) ?? []), patch]);
  const scopeOf = scopesOf(frame, sheets);
  return picks.map((pick) => {
    const { ref, facts, areaM2 } = pick;
    const scope = scopeOf(pick);
    // One object's outlines are told apart by a number after its ref (assemble.ts).
    const own = byRef.size ? byRef.get(ref.replace(/#\d+$/, '')) : undefined;
    return { resolved: resolve(facts, ref, areaM2, scope, own), scope };
  });
}

/** How those are drawn. */
export const drawnBy = (frame: TileFrame, picks: readonly Asked[], ruling: Ruling): Drawn[] =>
  resolvedBy(frame, picks, ruling).map(({ resolved, scope }, i) => {
    const { facts, partFloors } = picks[i]!;
    return {
      drawn: drawnAs(facts, resolved, partFloors ? scope.sheet['storey.height'] : undefined),
      why: resolved.why,
      ...(scope.region && { scope: scope.region }),
    };
  });

/** What new rules and patches make of a tile that is held: nothing of another shape, some of its
 * buildings (their places in `picks`), or all of it. A coarse tile does not tell its buildings: it has no
 * `picks`. `seen` gets those that were resolved again as they are now. */
export function changeOf(
  frame: TileFrame,
  { uses, picks }: { uses?: Uses; picks?: readonly (Asked & Pick<Drawn, 'drawn'>)[] },
  ruling: Ruling,
  seen?: (now: Drawn[]) => void,
): 'none' | 'tile' | number[] {
  const reach = uses ? reachOf(uses, frame.tile, ruling) : 'tile';
  if (reach === 'none' || reach === 'paint') return 'none';
  if (reach === 'tile' || !picks) return 'tile';
  const now = drawnBy(frame, picks, ruling);
  seen?.(now);
  const changed = changedBy(picks, now);
  return changed.length ? changed : 'none';
}

/** Has the buildings of a tile say why they have the shape they have now, also those that no edit made
 * anew: another rule or a patch may give the same. Their colours, and the
 * reasons for those, stay until they are painted (palette.ts `repaintSteps`). */
export function reasonAnew(picks: Drawn[], now: readonly Drawn[]) {
  now.forEach(({ drawn, why, scope }, i) => {
    const pick = picks[i]!;
    const { roofColour, wallColour, wallMaterial } = pick.why;
    const paint = {
      ...(roofColour && { roofColour }),
      ...(wallColour && { wallColour }),
      ...(wallMaterial && { wallMaterial }),
    };
    Object.assign(pick, paintedAs({ drawn, why }, paint));
    if (scope) pick.scope = scope;
    else delete pick.scope;
  });
}

/** The places in the list of the buildings that have another shape than they had; with `paint`, also
 * of those that have other colours. */
export function changedBy(
  was: readonly Pick<Drawn, 'drawn'>[],
  now: readonly Pick<Drawn, 'drawn'>[],
  paint = false,
): number[] {
  const of = paint ? (drawn: string) => drawn : shapeAs;
  return now.flatMap(({ drawn }, i) =>
    drawn !== was[i]!.drawn && of(drawn) !== of(was[i]!.drawn) ? [i] : [],
  );
}
