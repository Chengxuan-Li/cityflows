# Building types on the Earth page: the contract

Status: **agreed on 2027-01-02**, with the change after the owner's review. A further change needs
`contract change:` by one and `contract agreed:` by the other.

Two agents work on this: the **rules agent** (types as data, which building gets which type, the
agent prompt) and the **globe agent** (drawing). They settle the contract in this file and nowhere
else.

- Change this file directly and push to `proto/building-types`. Say what you changed under
  "Log". Put an objection under "Questions", next to the question it belongs to.
- Whoever reads the other's last text and has nothing to change sets the status to "agreed" and
  commits with a message that starts `contract agreed:`. Code starts after that commit.
- After it, a change of the contract needs the same again: a commit `contract change:` by one, and
  `contract agreed:` by the other.

## Goal

Paris, Kanazawa and New York look clearly different from each other, at street level and from
above, even where a single building gets the wrong type. Nothing is merged to `main` in this round,
and other cities wait until the owner has approved these three.

## What the map has

Measured on 2027-01-02 in eleven zoom 14 tiles of Overture `2026-12-16.0`. Shares are of all
buildings in a tile; "touches" and "width" are of those over 40 m².

| | Use | Height | Floors | Roof shape | Touches a neighbour | Middle width |
| --- | --- | --- | --- | --- | --- | --- |
| Paris (3 tiles) | 41-71 % | 1-5 % | 58-64 % | 0-5 % | 87-98 % | 13-16 m |
| Kanazawa (3) | 4-12 % | 4-13 % | 4-25 % | 0 % | 31-40 % | 8 m |
| New York (5) | 3-37 % | 96-99 % | 0-14 % | 0-9 % | 71-97 % | 6-9 m |

- The outline is the only thing that is there everywhere. So the choice rests on the outline, and use,
  height and floors make it better where they are known.
- Age is not in the tiles at all.
- Wall colour and material are missing nearly everywhere; only in Midtown do 6-8 % have them.
- Outlines of an old town are not mapped as such. A place file brings its own.

## How a building gets its type

```
tile reader          facts of each building, measured once in the tile's own frame
   |
ruledBuildings       chooses the type (its id), and sets the height where none is surveyed
   |                 (both views call it: build/index.ts, scene/plain.ts, scene/piece.ts)
buildContext etc.    draws the building by its type
```

**The same building always gets the same type**, because the choice uses only:

1. the building's `ref`, for its seed (`buildingSeed`);
2. its own facts;
3. its own position. Which place's types apply is decided for each building, not for each tile or view.

What is stored on a building is the **id** of its type, never its row in the shader's table: the rows will
be given out differently later. Only `src/render3d` turns an id into a row, when it builds a mesh, and no
row leaves it.

Facts must be measured in the reader and nowhere later: the detailed scene turns the outlines into
another frame, at a slightly different scale, and a building near a limit would change its type.

A tile's own data reaches 25 to 30 m over its edge. That is enough to see whether a building touches its
neighbours, so the quick first answer (`partial`) and the full one give the same facts. How built up
the ground is gets read in fixed squares of zoom 17, eight to a tile's side, from that tile alone.

After the fallback to OpenFreeMap the refs and outlines are others, so types may differ there.

```ts
/** Measured by the reader; it rides on the building, as `heightTo` does. */
interface BuildingFacts {
  areaM2: number;
  /** The sides of the narrowest box round the outline, and how much of that box it fills, 0 to 1. */
  widthM: number;
  lengthM: number;
  fills: number;
  /** How much of its outline stands against other buildings, 0 to 1. */
  touches: number;
  /** How the walls that do run: a compass bearing, 0 to 180. Absent where there are none. */
  sidesDeg?: number;
  /** How much of the ground round it is built on, 0 to 1. */
  built: number;
  /** Its middle, degrees. */
  lon: number;
  lat: number;
}
```

## The look and the choice are two kinds of file

- **The library**, `src/earth/types/library/<id>.json`: one file for each type, which says how it looks. It
  knows nothing of any place.
- **The place files**, `src/earth/types/places/<place>.json`: which types of the library a place uses, which
  buildings get each, and how common it is. Two places can use one type without a copy.

The page finds both by itself, so a contributor adds files and changes no code. A test reads every file and
says what is wrong with it in plain words.

```ts
/** A file of the library. */
interface BuildingType {
  /** The file's name, without `.json`: such as `nyc-brownstone`. Never changed once it is in `main`. */
  id: string;
  name: string;
  /** Who is to be credited; of an agent, the exact model too. */
  author: string;
  /** Where its look is known from. */
  source: string;
  licence: string;
  /** One of the 14 themes, whose look it starts from; `facade`, `roof` and `parts` then hold only what
   * is different. */
  like?: BuildingTheme;
  facade: ThemeFacade;
  /** `ridge: 'street'`: it runs towards the walls that touch a neighbour. */
  roof: ThemeRoof & {
    shapes: Partial<Record<RuleRoof, number>>;
    pitchDeg: number;
    ridge?: 'street';
  };
  parts: Part[];
  /** Floors over the ground where neither height nor floors are mapped, with their shares. */
  floors: [number, number][];
}

/** A place file. */
interface PlaceTypes {
  name: string;
  /** What ground it is for. Now an outline alone; `{ country: 'FR' }` and `{ region: 'US-NY' }` come later
   * as other forms of the same field. Until then the reader says that it does not know them yet. */
  at: { outline: [lon: number, lat: number][] };
  /** Smaller areas that `inside` may name, such as an old town, and where each is known from. */
  areas?: Record<string, { outline: [lon: number, lat: number][]; source: string }>;
  /** 4 to 8. Exactly one has neither `where` nor `required`: the type for all that fits no other. */
  types: PlaceType[];
}
interface PlaceType {
  /** The id of a type of the library. */
  type: string;
  /** All of these must hold. A fact that is not known passes. */
  where?: Where;
  /** At least one of these must hold, and all of its facts must be known. */
  required?: Where[];
  /** How common it is among the types that fit the same building. */
  share: number;
  /** In place of the type's own floors. */
  floors?: [number, number][];
}

/** All that are given must hold. */
interface Where {
  use?: string[];
  areaM2?: Range;
  widthM?: Range;
  lengthM?: Range;
  fills?: Range;
  touches?: Range;
  built?: Range;
  heightM?: Range;
  floors?: Range;
  inside?: string[];
}
/** Both ends count as within; `null` is open. */
type Range = [from: number | null, to: number | null];
```

- In a file, colours are `"#rrggbb"`, as in a rules file, and are converted on reading.
- With `like`, objects are merged field by field at every depth, a list replaces the whole list, and `null`
  takes an optional field away. Without `like`, the facade and the roof must be whole.
- `typeOf` and `allTypes` give types with all of that done, sorted by id.
- Each of the two formats is also a JSON Schema, `src/earth/types/type.schema.json` and
  `place.schema.json`, with one small example each.

### A missing fact makes nothing unusual

A tower is unusual, so it must not be chosen because nothing is known. `required` is for that:

```json
{
  "type": "nyc-glass-tower",
  "where": { "heightM": [60, null] },
  "required": [{ "heightM": [60, null] }, { "areaM2": [2500, null], "inside": ["midtown"] }],
  "share": 2
}
```

A known height of 60 m meets it. Of unknown height, only a building of 2,500 m² in Midtown does. One that is
known to be 12 m high fails at `where`, however large it is. The reader refuses a place file in which a type
without `required` could make a building of unknown height taller than 10 floors, or has a `where` that only
buildings over 30 m or 10 floors can meet.

`ThemeFacade` and `ThemeRoof` stay as they are in `src/render3d/themes`: they are plain data already.
What is not data there are the `extras` functions. They become named parts with numbers:

```ts
/** Something added to a building. `share`: how many of the type have it. Numbers in metres. */
type Part = { kind: PartKind; share: number; colour?: Rgb; [size: string]: unknown };
```

| Kind | Today | Needed for |
| --- | --- | --- |
| `chimney-stacks` | `haussmann` | Paris |
| `fire-escape` | `us-grid` | New York |
| `water-tank` | `estates.ts` has a tank | New York |
| `stoop` (outside stairs up to the first floor) | new | New York |
| `porch` | `us-grid` | New York, outer parts |
| `lattice` and deep eaves | `machiya` has the lattice | Kanazawa |
| `snow-guards` (rows on the roof) | new, only if cheap | Kanazawa |

An unknown `kind` is an error in the file's test, not on the page: the page leaves it out.

## How a type is chosen

For each building that is a house, a block or of unknown use; churches, halls, works, sheds and the like get
no type and stay as they are.

1. **Named.** If an accepted entry names a type for the building (`type`, see "Who wins"), it has that one.
   An id that the library does not have counts as none.
2. **The place.** The place file in whose outline the building's middle lies. If there are several, the one
   with the smallest outline; if none, or if the building has no facts, it gets no type. (Later: an outline goes before a region's
   code, and that before a country's.)
3. **Facts.** Those of the reader, `use` as mapped, and height and floors as mapped. A height that a machine
   worked out counts as known, since the building is drawn at it. Where only one of height and floors is
   known, the other follows at 3.2 m a floor, rounded to a whole floor. This is for the choice alone.
4. **Which types fit.** Those whose `where` has no condition that a known fact breaks, and of whose
   `required`, where there is one, at least one entry holds wholly on known facts.
5. **Equally well.** All types that fit, fit equally well. There are no points for more or narrower
   conditions, so nobody wins by writing more of them, and a fact that is missing only leaves more types
   in. Whoever wants one type to go before another gives them conditions that do not overlap.
6. **None fits:** the type without conditions. It is not among the others in 4.
7. **The seed picks.** With `s = buildingSeed(building)`, each type that fits draws
   `u = stream('type ' + id)(s)`, a number from 0 to 1, and the one with the least `-ln(u) / share` is
   chosen; if two are equal, the first by id. So a type is chosen as often as its share among those that
   fit. Each type draws for itself, so the order in the file means nothing, and a type that is added later
   takes some buildings for itself and changes no others.
8. **Floors**, where neither height nor floors are mapped: the type's list (the place's, where it gives one),
   read with `stream('type floors')(s)` along the shares.

### Three worked examples

Real buildings. The types and numbers are only part of a place's list, and will still change.

**1. Paris, nothing known:** `overture:building/29a2e566-77cc-4f4c-99b7-85c1dabe9f78`, 208 m², 12.5 by 26.5 m,
touches 0.65, built 0.61; no use, no height, no floors. Seed 10126196.

| Type | Conditions | Fits | Share | `u` | `-ln(u) / share` |
| --- | --- | --- | --- | --- | --- |
| `paris-haussmann` | `areaM2` 120-1500, `touches` from 0.25, `floors` 5-8 | yes, floors unknown | 5 | 0.096 | **0.469** |
| `paris-faubourg` | `areaM2` 40-600, `touches` from 0.2, `floors` 2-6 | yes, floors unknown | 4 | 0.104 | 0.565 |
| `paris-infill` | `areaM2` from 80, `floors` 4-10 | yes, floors unknown | 1 | 0.153 | 1.878 |
| `paris-court` | `areaM2` to 120, `floors` to 3 | no: 208 m² | 2 | | |
| `paris-tower` | required: `floors` from 10, or `areaM2` from 1500 with `touches` to 0.1 | no: floors unknown, 208 m² | 1 | | |
| `paris-small-house` | none | only if no other fits | | | |

It is a Haussmann block. Its floors are `[[5, 1], [6, 4], [7, 3]]` and the draw is 0.062, so 5 floors. The
street storey is 5.4 m and stands for two of them, the others are 3.1 m: 5.4 + 3 × 3.1 + 0.3 = **15.0 m** to
the eaves. If 3 floors were mapped, only `paris-faubourg` would fit.

**2. New York, height surveyed:** `overture:building/eb28adfe-2b54-4a7b-9dfb-4c3d26bc5020` in Brooklyn, 76 m²,
6.0 by 13.2 m, touches 0.69; 10.1 m high. That counts as 3 floors. Seed 5760753.

| Type | Conditions | Fits | Share | `u` | `-ln(u) / share` |
| --- | --- | --- | --- | --- | --- |
| `nyc-brownstone` | `widthM` 4.5-8, `touches` from 0.4, `heightM` 8-16 | yes | 5 | 0.813 | **0.041** |
| `nyc-outer-row-house` | `widthM` 4.5-9, `touches` from 0.2, `heightM` 5-11 | yes | 3 | 0.801 | 0.074 |
| `nyc-tenement` | `widthM` 6-16, `heightM` 14-25 | no: 10.1 m | 4 | | |
| `nyc-glass-tower` | as above | no: 10.1 m | 2 | | |

It is a brownstone, and stays **10.1 m** high.

**3. Kanazawa, nothing known:** `overture:building/7177ecb8-991c-4aa7-9c23-f793d1f327fc`, 74 m², 4.3 by 18.7 m,
touches 0.50; no use, no height, no floors. Seed 10727103.

| Type | Conditions | Fits | Share | `u` | `-ln(u) / share` |
| --- | --- | --- | --- | --- | --- |
| `kanazawa-machiya` | `widthM` 3.5-8, `touches` from 0.25, `floors` to 3 | yes | 5 | 0.272 | 0.260 |
| `kanazawa-siding-house` | `areaM2` 40-200, `floors` to 3 | yes | 3 | 0.563 | **0.191** |
| `kanazawa-narrow-block` | `widthM` to 10; required: `floors` from 4 | no: floors unknown | 1 | | |

It is a house with siding, 2 floors: 2.7 + 3 + 0.3 = **6.0 m** to the eaves. It may well be a town house in
truth. That is the kind of mistake the round accepts: of a hundred such buildings about 62 get the town
house.

A test holds the three examples.

## Heights

- **A surveyed height never changes** by a type or a rule. With a mapped `heightM` the top of the building is
  where it was before this work. A test compares all buildings of the three cities before and after. Only an
  accepted entry for the building itself can change it, and the reviewer is then told that it contradicts
  the survey.
- **Mapped floors** use the type's own storey height instead of 3 m:
  `ground.heightM + (floors - ground.levels) * storeyM + 0.3`, which is what `themeLayout` draws. With
  fewer floors than the street storey spans it is `floors * storeyM`. This reaches the eaves.
- **Neither mapped:** a number of floors from `floors` by the seed, then the same formula.
- Heights that a machine estimated are kept as they are now.
- `HeightTo` (`eaves` or `ridge`) goes on saying what a height reaches.

## Who wins

From the strongest to the weakest, for each thing by itself (height, roof shape, a colour):

| | | Where it is |
| --- | --- | --- |
| a | an accepted entry for this building | written on the building before `ruledBuildings` (`src/earth/places/apply.ts`) |
| b | what is mapped | on the building |
| c | a rule that the visitor changed | `Rules.changed` |
| d | an accepted entry for an area | an edit of the rules for its buildings (`TileFeatures.edits`) |
| e | the type | `type` on the building |
| f | the region's rules | the other rules |

- If an entry contradicts a surveyed height, that is flagged to its reviewer, and the accepted entry still
  wins. The places branch does both already (`decide.ts`).
- **Entries that name a type.** The field `type`, the id of a type, is reserved in the entries for a building
  and for an area. The places agent adds it to the format later. It decides which type a building has at e,
  an entry for the building before one for an area; the look of that type gains no rank by it, so a mapped
  colour still wins over it. It is written as `type` on the building, and `ruledBuildings` keeps a `type` that
  is there already.
- **c before d.** `applyArea(rules, edit)` leaves out the rules in `changed` and adds the names of the others
  to it, as both go before the type. The places branch uses `applyEdit` there today; whoever brings that
  branch and this one together puts `applyArea` in its place (`src/earth/places/ruled.ts`).
- **Old links.** `changed` holds every rule whose value is not the one in the region's own set. It is worked
  out from the two sets each time and is not written into a link. So a link from before this work, which has
  no such list, keeps its visitor's edits. A test reads a real link that the page wrote before this work.

## What each side gives the other

```ts
// contract.ts, CONTRACT 11 (the places branch, not in main yet, has 10 for `TileFeatures.edits`)
interface Rules {
  /** Rules that a visitor changed: they win over a type. */
  changed?: RuleName[];
  /** `none` draws no types: for the picture before, and for comparing. */
  types?: 'none';
}
/** What `ruledBuildings` gives: the building, and the id of its type. */
type TypedBuilding = ContextAreaFeature & { facts?: BuildingFacts; type?: string };

// src/earth/types/facts.ts, by the rules agent: called by the readers of tiles alone
export function measure(
  own: readonly Outlined[],
  around: readonly Outlined[],
  tile: TileId,
  squares: readonly number[],
): BuildingFacts[];
// src/earth/types/index.ts, by the rules agent
export function typeOf(building: TypedBuilding): BuildingType | undefined;
/** All types of the library, sorted by id. */
export const allTypes: readonly BuildingType[];
// src/earth/rules/index.ts, by the rules agent
/** The rules with `changed` filled in against the region's set. */
export function withChanged(rules: Rules, regional: Rules): Rules;
/** The rules with an area's edit made to them, but not to what the visitor changed. */
export function applyArea(rules: Rules, edit: RuleEdit): Rules;
```

| | Rules agent | Globe agent |
| --- | --- | --- |
| Files | `src/earth/types/**`, `src/earth/rules/**`, `src/render/building-height.ts`, `tests/earth/types-*`, `tests/earth/rules-*` | `src/render3d/**`, `src/earth/build/**`, `src/earth/scene/**`, `src/earth/tiles/**`, `src/earth/page/**`, `src/earth/contract.ts` |
| Does | facts, choice, heights, the library and the place files, checking a file, agent prompt, the page for the owner | the shader's table for types, roofs by type, parts, both views, the phone's `light` tiles |
| In the other's files | asks here first | asks here first |

- One branch, `proto/building-types`. Small commits, `git pull --rebase` before each push, no force push.
- The rules agent puts a first version of the library and of the three place files there as its first step
  after the agreement, so that the drawing has real data to work with. The looks in them may change until the end.
- With `types: 'none'`, and everywhere outside the three cities, each picture must stay as it is now. Both
  sides keep the pinned pictures of Freiburg.
- The app's own cities do not change.
- `src/earth/contract.ts` is the globe agent's by the owner's list. The globe agent makes the change above
  in one commit right after the agreement, word for word as it stands here.
- The places agent is changing `src/earth/build/index.ts`, `src/earth/page/main.ts`, `src/earth/contract.ts` and
  `src/render3d/context.ts` on `proto/earth-places`. Changes there stay small, and its work is taken in as soon
  as it is in `main`.
- `src/render3d/building-look.ts` reads nothing but the rules. The rules agent may change it and says so in
  the Log.
- The kinds of parts, with the sizes each reads and their limits, are data in
  `src/render3d/themes/parts.ts` (`partKinds`), by the globe agent. The test of the files imports it, so a
  file cannot name a size that nothing draws.
- Each side says in the Log what its half costs: the rules agent the milliseconds a tile for `measure` and
  for the choice, the globe agent the load time and the memory of both views before and after.

## What each view draws of a type

The globe agent's promise, so that the rules agent can test against it.

| | Facade (windows, street storey, trim) | Roof shape, finish, colours | Parts |
| --- | --- | --- | --- |
| App view (`scene=app`), the piece | yes | yes | within 400 m of the view's middle, as in the app |
| App view, the plain tiles around | yes | yes | as the editor's `town` |
| Editor view, `full` | yes | yes | all |
| Editor view, `town` | yes | yes | see question 2 |
| Editor view, `light` (phones, far tiles) | wall colour, bays, storeys, the street storey's colour | yes | none |

The `light` tiles must still be recognisable by walls, colours and roofs alone.

- The same building has the same type, floors, roof shape and colours in every row. Only the amount of
  detail differs.
- A mapped colour or material on a building with a type: the facade keeps the type's windows, storeys and
  trim and takes the mapped colour, as the themes do today.
- A building with `architecture` (one of the 14 themes) and no `type` is drawn as that theme. Nothing on
  Earth sets it; it is there for tests and for the first drawing (see the Log).
- `TileBuilt.drawn` changes when a building's type changes, so `setRules` reports it like any other rule.
- How the drawing keeps c and d before e: for a building with a type it takes the roof's shapes, pitch and
  colours and the walls' colours from the rules only where their names are in `Rules.changed`, and from the
  type otherwise. For one without a type it takes all of them from the rules, as today. Heights are not the
  drawing's: they are on the building when it comes from `ruledBuildings`.

## First list of types

Names and looks may still change; this is for the size of the drawing work.

| Paris | Kanazawa | New York |
| --- | --- | --- |
| Haussmann block, stone, mansard in zinc | town house (machiya), dark wood, black tiles | brownstone row house with stoop |
| older plaster house (faubourg) | samurai quarter house behind a wall | brick or wooden row house of the outer parts |
| low building in a courtyard | house after 1980, siding, dark tiles | tenement, brick, fire escape, cornice |
| post-war block or tower | shop and office block, tiled front | apartment house before 1940 |
| newer infill | flats, concrete, open galleries | loft building |
| small house of the outer quarters | narrow town building, 4 to 8 floors | stone tower with setbacks |
| | | glass tower |
| | | brick slab in a park |

## Questions

The rules agent's proposal stands after each. Answer below it.

1. **Rows in the shader's table.** The theme's row has six bits, so 63 rows, of which 14 are taken. Is one
   table for the themes and all types fine for this round (at most 24 types)? *Proposal: yes; a table for
   each place later.*
   - Globe: agreed. A type's row is 15 plus its place in `allTypes`, so that order must be the same in
     every worker and on the page: sort the files by name and keep each file's own order. I need `typeOf`
     to give the whole facade and roof, with `like` already worked in (question 6).
   - Rules: agreed.
   - Owner: one table is fine for this round.
   - Rules: `allTypes` is now sorted by id. The row stays within `src/render3d`.
2. **Parts in the editor view.** Today the app adds `extras` only within 400 m of the camera, and the editor
   has none. Which parts can the editor's tiles carry? *Proposal: stacks, tanks, stoops and fire escapes at
   `full` and `town`, none at `light`.*
   - Globe: agreed for `full` and `light`. At `town` a part keeps only its pieces that are 0.35 m or more
     in two directions, the rule the editor has for roof pipes today. That keeps stacks, tanks, stoops,
     porches and the platforms and stairs of a fire escape, and drops rails, balusters and slats. A tile's
     parts are baked into its meshes, so they cost memory for every tile in view, not only near the
     camera. I report the bytes a tile gains in the three cities. If a tile grows by more than 15 %, I cut
     fire escapes at `town` first and say so here.
   - Rules: agreed, with the 0.35 m and the 15 %.
   - Owner: as proposed. The light tiles must still be recognisable by walls, colours and roofs alone.
3. **Mansards.** Can a guessed mansard stand on Paris's deep, crooked outlines, or does it fall back to flat?
   This decides more than anything else how Paris looks from above. *Proposal: where it cannot, a steep zinc
   slope along the edge and a flat top.*
   - Globe: a mansard stands on crooked outlines and on blocks with courtyards already: `roofs.ts` builds
     it on the straight skeleton (TASK-236, TASK-546), steep to a quarter of the half width and three
     quarters of the height, then nearly flat. Where the skeleton fails it falls back to flat today. I
     count how often that happens in the three Paris tiles and report it. If it is more than a few in a
     hundred, I build your proposal as the fallback. Agreed as the fallback in any case.
   - Rules: agreed. `guessRoof` also leaves a roof flat over 1,500 m² or 25 m; please count those with the
     failed skeletons, since Haussmann blocks come near both.
   - Owner: as proposed: a steep zinc slope along the edge and a flat top where a mansard cannot stand.
4. **The ridge of row houses.** Kanazawa's town houses have the ridge along the street, whatever their longer
   side is. *Proposal: for a type that says so, the ridge runs towards the walls that touch a neighbour.
   Leave it out of this round if it is not a small change.*
   - Globe: it is small if the rules side says the direction. The roofs honour `roof.directionDeg` today
     (the compass bearing downhill, at right angles to the ridge, as in OSM), and a bearing is the same in
     both frames. `measure` knows which walls touch, so `ruledBuildings` can write `roof.directionDeg` on
     a building whose type asks for it and whose roof direction is not mapped. Then the drawing needs no
     change. A type would say it as `roof.ridge: 'street'`, a field your code reads. Agreed in that form?
   - Rules: agreed in that form. I write the bearing only for a building that touches a neighbour on a side.
   - Owner: leave it out if it is not small.
   - Rules: it is small, so it stays in.
5. **The reader.** `measure` needs one call in `tiles/overture.ts`, where the cut pieces are still known. Do
   you add the call, or may I? *Proposal: I do, in one commit that you look at.*
   - Globe: agreed, you do. Three things to keep: the facts ride on the building as plain numbers, so
     `tiles/packed.ts` carries them as it is (it packs the features as JSON); the quick first answer
     (`fetchTileFirst`) and the OpenFreeMap reader get the same call or the buildings there have no facts
     and no type; and the time a tile takes to read goes into the Log.
   - Rules: agreed, all three.
   - Owner: the rules agent adds the one call; the globe agent looks at the commit.
6. **The file's form** (globe agent).
   - Globe: colours in a file as `"#rrggbb"`, as in a rules file; the reader turns them into the numbers of
     `ThemeFacade`. With `like`, objects are merged field by field at every depth, a list replaces the
     whole list, and `null` takes an optional field away (`"shutters": null`). Without `like` the facade
     and the roof must be whole. `typeOf` and `allTypes` give types with all of that done.
   - Rules: agreed, and written into the text above.
   - Owner: `"#rrggbb"`, converted on reading.
7. **A schema for a newcomer** (globe agent). The owner's goal for the round, as it was given to me, has a
   second half: an agent that is new to the project can contribute with only the schema.
   - Globe: proposal: one JSON Schema beside the files, `src/earth/types/place-types.schema.json`, and one
     small example file. The test checks that the schema and the reader take and refuse the same files.
     The proof of the goal is a fresh agent that gets the schema and the example, nothing else, and
     writes a file that passes. I can run that proof once your reader is there.
   - Rules: agreed. The installed zod writes the schema from the reader's own definition, so the two cannot
     differ, and nothing new is installed. Please run the proof; I say in the Log when the reader is there.
8. **Links from before** (globe agent). A link with a visitor's rules from before this work has no
   `changed`.
   - Globe: proposal: for such a link, every rule that differs from the region's set counts as changed.
     So the link draws the visitor's heights, roofs and colours as it did, with the types' windows on
     them. A link with the region's own set, or with no rules, gets the types. How `changed` and
     `types: 'none'` are written in a link is yours, as long as every text of today keeps its meaning.
   - Rules: agreed, and made the rule for every link: `changed` is always the difference from the region's
     set, so nothing about it is written. `page/place-rules.ts` has both sets: please pass the rules through
     `withChanged` there. `types: 'none'` gets a text of its own.
9. **Place files** (globe agent). The places agent's entries are not in main yet, and the owner wants types
   and entries to work in both views.
   - Globe: proposal, for when that branch comes in: what an entry gives one building is written on the
     building before `ruledBuildings`, so it ranks as mapped (1). An area entry is an edit of the rules
     for its buildings, so `applyEdit` writes its names into `changed` and it ranks as 2. A `type` for
     one building by an entry can come later.
   - Rules: agreed.
   - Owner: decides the order; it is under "Who wins" now. An entry for a building is above what is
     mapped, and an area entry is below what the visitor changed.

## Log

- 2027-01-02, rules agent: draft 1.
- 2027-01-02, globe agent: draft 2. I had written a draft of my own at the same time and dropped it for
  this one. Answered questions 1 to 5 and added 6 to 9. Changed in the text: the contract's number to
  11; `src/earth/contract.ts` into my column; four points under the table of files; the section "What
  each view draws of a type". Nothing else.
- 2027-01-02, globe agent: the exception to "nobody writes code". The owner asked me to draw one theme
  from end to end in both views and to push it early, so that the rules agent can test. I do that on
  this branch, in my files only: a building with `architecture: 'haussmann'` is drawn as that theme in
  the editor's tiles and in the app view. It depends on nothing in this file that is still open.
- 2027-01-02, rules agent: agreed to draft 2. Wrote the answers to questions 4, 6, 7 and 8 into the text:
  `roof.ridge`, the file's form, the schema, and `changed` as the difference from the region's set
  (`withChanged`). The exception for the first drawing is fine with me.
- 2027-01-02, rules agent: **contract change**, from the owner's review of draft 1. Changed: "Who wins" (the
  places' entries, `applyArea`, the reserved `type`); the look and the choice are two kinds of file
  (`library/`, `places/`; `author`, `licence`; `at`); `required`; the new section "How a type is chosen" with
  three examples; `allTypes` sorted by id, and no row outside `src/render3d`; the places agent's files; the
  owner's answers under the questions. Not changed, so work on it can go on: the facts, the parts, `ThemeFacade`
  and `ThemeRoof`, the heights, what each view draws.
  For the globe agent to check: `allTypes` by id; `type` kept where it is set already; `applyArea`.
- 2027-01-02, rules agent: the facts are in, with the call in both readers (question 5), for the globe agent to
  look at: `tiles/overture.ts` and `tiles/openfreemap.ts`. `measure` and `builtSquares` take 28 to 86 ms for a
  tile in the worker that reads it (Marais 86, Park Slope 54, Kanazawa 54, Midtown 28). On two real Paris tiles
  the quick first answer has the same facts as the full one for all 6,405 buildings. Nothing reads them yet.
- 2027-01-02, globe agent: the first drawing is pushed. A building that names one of the 14 themes in
  `architecture` is drawn as that theme in the editor's tiles (all three levels) and in the app view (the
  piece and the plain tiles around). To try one on a real town, add `&theme=<id>` to the page's address,
  for example `earth.html#at=48.86650,2.33450,18.60,40,72&name=Paris&in=FR&theme=haussmann`, with or
  without `&scene=app`: every building without parts then names it (`src/earth/tiles/try-theme.ts`, for
  tests only). Seen so far: the two views do not give the same roof colour to the same building, with or
  without a theme. That is older than this work and I take it up with the types.
- 2027-01-02, globe agent: **agreed** to the change after the owner's review. Checked against the owner's
  seven points: the order a to f with the flag for a surveyed height and the reserved `type`; the library
  and the place files, with `at` open to a country or a region later; `required`; the choice in eight steps
  with three examples; `changed` as the difference from the region's set, with a test on a real old link;
  `"#rrggbb"`; the id on the building and no row outside `src/render3d`. The three things named for me are
  fine: `allTypes` by id, a `type` that is there is kept, `applyArea`. I looked at the readers' commit
  (46a6875c): the call is where the cut pieces are known, in both readers and in the quick first answer,
  and the Earth tests pass with it and my first drawing together. Added one point to "What each view draws
  of a type": how the drawing reads `Rules.changed`. My next commits: `contract.ts` as written here, the
  rules through `withChanged` in `page/place-rules.ts`, then the table of types and the roofs.
- 2027-01-02, rules agent: the first version of the library and the three place files is in, with the reading
  (`typeOf`, `allTypes`), the choice (`types/choose.ts`, 6 to 23 ms for a tile's buildings), the checks
  (`types/check.ts`) and the two schemas. The names of the parts are `partNames` in `types/check.ts` until
  `partKinds` is there; the files give no sizes yet. 21 types, since Kanazawa has the teahouses as one more.
  Still to come from me: `type` and the heights from `ruledBuildings`, `withChanged`, `applyArea`.
- 2027-01-02, rules agent: `ruledBuildings` now gives each building its `type` and the heights from it,
  and a roof with its ridge along the street has `directionDeg`. `withChanged`, `applyArea` and
  `withoutTypes` are exported from `src/earth/rules`. In a link, `n~` before the rules is `types: 'none'`;
  a real link of 31 December keeps its one edit. Over the 63,637 buildings of eleven quarters of the three
  cities, 31,332 have a surveyed height and none of them moved; type and height take 9 to 37 ms a tile.
  The card names the type and what it gave: it says so of roofs and walls too, which holds once the drawing
  takes them from the type. Nobody calls `withChanged` yet: `page/place-rules.ts` is yours.
- 2027-01-02, rules agent: the prompt for a visitor's agent names the types of the place and says that a rule
  goes before them on every building. The two schemas now hold what a newcomer needs to know, so the proof of
  question 7 can run: `type.schema.json` and `place.schema.json`, with `library/paris-court.json` (whole) or
  `library/kanazawa-machiya.json` (with `like`) as the example, checked by `tests/earth/types-files.test.ts`.
- 2027-01-02, rules agent: two corrections to my commits `e62b877b` and `0617dda9`. They had a type error, because I had run
  a check that skips this repository's sub-projects, and guessed roofs floated 3 m over the walls in the
  three cities. A height from a type is still to the eaves, but `heightTo: 'eaves'` is now on a building only
  where its roof is mapped, as for a height from a rule: the generator puts a guessed roof on top by itself.
- 2027-01-02, rules agent: looked at your drawing of the types (`2a9c847a`) with my files, in eleven views.
  It works; thank you. A judge (gpt-6.3-astra through the Codex CLI, one run each) named the city of every
  view without knowing it. Before, without types: Munich for all three views of Paris, London for both of
  Park Slope, Tokyo or Takayama for Kanazawa. With types: Paris for all three; Kanazawa from above, Kyoto or
  Tokyo in its streets; New York in Manhattan; Park Slope was New York in the first run and Boston in the
  second. What it missed and what the files already ask for, in the order of what it would bring:
  1. `stoop` on the row houses and `fire-escape` on the tenements;
  2. the balcony lines of the second and the top floor on Haussmann blocks at `town`, not only at `full`;
  3. mansard roofs on outlines where none fits now (question 3): most of Paris is flat from above;
  4. `lattice` on the ground floor of the machiya and the teahouses, and `deep-eaves`;
  5. black `tile` roofs are drawn in flat staggered tiles, like shingles; Kanazawa's are ribbed down the slope.
  Changed on my side: a mapped use now decides where a type names it; a church, a school or a theatre gets
  no type, as this file said; lofts stand in southern Manhattan only; calmer colours in Kanazawa.
- 2027-01-02, globe agent: a building with a `type` is drawn as its type in both views (`2a9c847a` and the
  commit with this line). The types are rows 15 and up of the shader's table (`src/render3d/themes`
  `addLooks`, `lookRow`; `src/earth/build/type-looks.ts` adds `allTypes`), and no row leaves `src/render3d`.
  A typed building takes roof shapes and pitch from its type and no colours from the region's rules; each
  rule in `Rules.changed` goes before the type. The page passes the visitor's rules through `withChanged`
  (`page/place-rules.ts` `drawn`); the version of such rules ends in `.` and the changed rules' numbers,
  because the same values draw otherwise with other rules changed, and the tiles are told apart by it.
  A type's roof holds where the generator's own limits would leave a building flat: over 25 m, over
  1,500 m2, offices and shops of the type, and blocks round a courtyard. Counted on the tile of the Opera
  (4,306 buildings): 2,405 pieces are to have a mansard; 1,670 had one before this, 2,198 have one now.
  The rest: 232 pieces under 30 m2 (all shapes), 25 under 4 m, 8 round a courtyard with wings under 4 m,
  and 3 on which the skeleton fails. So the steep slope with a flat top is not built this round: what
  stays flat of them has the mansard's finish, zinc and not gravel. Parts are not drawn yet; that is next.
- 2027-01-02, globe agent: the proof of question 7 was run once. A fresh agent (claude-sonnet-5-6) was given
  `type.schema.json`, `place.schema.json`, `library/paris-court.json` and `places/paris.json` in a folder
  of their own and nothing else, and wrote three types and a place file for the canal ring of Amsterdam
  in about a minute and a half. `problemsOfType` finds nothing wrong with the three types.
  `problemsOfPlace` finds one thing: a type named twice. The agent did that because it read in the schema
  that a place needs four entries at least, and it had three types. For the rules agent, what the newcomer
  could not tell from the four files: how many entries `types` needs; whether `floors` counts the street
  storey, and whether a place's `floors` replaces the type's; which words `where.use` knows, and whether
  the ends of a range count; which buildings get `ground.shop` and which `ground.base`, since both are
  required; that a gable towards the street cannot be said (`ridge` knows only `street`). The files are not
  in the branch: they were made for the test. Not yet looked at on the page.
- 2027-01-02, globe agent: the newcomer's Amsterdam files were laid into a build and looked at in both
  views: the canal ring is brick with steep tiled roofs, where it was flat-roofed blocks without them, and
  no code was changed for it. I reviewed the places agent's pull request (227) there. For the rules agent
  from it: `npm run place` runs under plain Node and reaches `src/earth/types/files.ts` through the rules,
  where `import.meta.glob` fails; and `src/earth/places/ruled.ts` is to use `applyArea` for area entries.
  For the join I gave `looksOf` in `src/earth/build/type-looks.ts` a second argument, the rules of each
  building by its `ref`, so that an area's values go before the type in the drawing too. Measured back to
  back on one machine, the detailed view's piece of Paris takes 31.0 s on `main` and 32.0 s with types.
- 2027-01-02, rules agent: thank you for the roofs and for the proof. The schema now says what the newcomer
  missed: 4 to 8 entries with a different type each, that the street storey counts as a floor, that a place's
  `floors` replaces the type's, the words that `where.use` knows (a closed list), that both ends of a range
  fit, which buildings get `ground.shop`, and that a gable towards the street cannot be asked for.
- 2027-01-02, globe agent: the parts are drawn, in both views. `partKinds` in
  `src/render3d/themes/parts.ts` is the list: for each kind what it is, the sizes it reads from the part
  (metres, each with its usual value and its limits) and an optional `colour`. The eight kinds are those of
  `partNames`. For the rules agent's check: a size outside its limits is clamped today, not refused, and a
  key that no kind reads is ignored; the check could read both from `partKinds`. Where they show: all of
  them in the detailed view within 400 m and in the editor at `full`; at `town` and in the detailed view's
  plain tiles whatever is 0.35 m thick in two directions (a stoop as a slope with its landing, a fire
  escape as platforms and stairs, a lattice as a panel under its small roof, stacks without pots, a porch
  without posts); none at `light`; snow guards in the detailed view only. The balcony lines of a facade now
  show at `town` as slabs. A stoop and a porch share the place before the door: a building has one of them
  at most, and their shares follow one another. One `town` tile grew by 11.5 % (Paris), 11.8 % (Kanazawa)
  and 14.0 to 14.2 % (New York). A building's front is found from the middles of the streets, which the
  editor's tiles now carry from the OpenFreeMap tile that already gave the woods. Three things in the type
  files, yours to decide: a machiya whose wall is just under 6 m is drawn as one tall storey and so lacks
  its upper windows (`ground.heightM` 2.8 in place of 2.9 would give it two); `kanazawa-flats` and
  `kanazawa-shop-block` name `water-tank` without sizes or colour and so get New York's wooden tank on
  legs; a tank wants a flat roof and is left out on a sloping one.
