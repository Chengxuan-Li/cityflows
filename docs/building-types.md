# Building types on the Earth page: the contract

Status: **agreed on 2027-01-02. Code may start.**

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
- Outlines of an old town are not mapped as such. A place's file brings its own.

## How a building gets its type

```
tile reader          facts of each building, measured once in the tile's own frame
   |
ruledBuildings       chooses the type, and sets the height where none is surveyed
   |                 (both views call it: build/index.ts, scene/plain.ts, scene/piece.ts)
buildContext etc.    draws the building by its type
```

**The same building always gets the same type**, because the choice uses only:

1. the building's `ref`, for its seed (`buildingSeed`);
2. its own facts;
3. its own position. Which place's types apply is decided for each building, not for each tile or view.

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
  /** How much of the ground round it is built on, 0 to 1. */
  built: number;
  /** Its middle, degrees. */
  lon: number;
  lat: number;
}
```

## A type is data

One file for each place, `src/earth/types/places/<place>.json`. The page finds the files by itself, so a
contributor adds a file or a type and changes no code. A test reads every file and says what is wrong
with it in plain words.

```ts
interface PlaceTypes {
  name: string;
  /** Where these types are used: a ring of [lon, lat]. */
  outline: [number, number][];
  /** Smaller areas that `where.inside` may name, such as an old town, and where each is known from. */
  areas?: Record<string, { ring: [number, number][]; source: string }>;
  /** 4 to 8. The first whose `where` is empty is for all that fits no other. */
  types: BuildingType[];
}

interface BuildingType {
  /** Unique over all files, such as `nyc-brownstone`. */
  id: string;
  name: string;
  /** Where its look is known from. */
  source: string;
  /** One of the 14 themes, whose look it starts from; `facade`, `roof` and `parts` then hold only what
   * is different. */
  like?: BuildingTheme;

  // The choice: the rules agent's code reads these.
  where: Where;
  /** How common it is among the types that fit a building equally well. */
  share: number;
  /** Floors over the ground where neither height nor floors are mapped, with their shares. */
  floors: [number, number][];

  // The look: the globe agent's code reads these.
  facade: ThemeFacade;
  /** `ridge: 'street'`: it runs towards the walls that touch a neighbour. */
  roof: ThemeRoof & {
    shapes: Partial<Record<RuleRoof, number>>;
    pitchDeg: number;
    ridge?: 'street';
  };
  parts: Part[];
}

/** All that are given must hold. A fact that the map does not have rules nothing out. */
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
type Range = [from: number | null, to: number | null];
```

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

In a file, colours are `"#rrggbb"`. With `like`, objects are merged field by field at every depth, a list
replaces the whole list, and `null` takes an optional field away. Without `like`, the facade and the roof
must be whole. `typeOf` and `allTypes` give types with all of that done, the files sorted by name and the
types in the order of their file. The format is also a JSON Schema beside the files,
`src/earth/types/place-types.schema.json`, with one small example.

An unknown `kind` is an error in the file's test, not on the page: the page leaves it out.

## Heights

- **A surveyed height never changes.** With a mapped `heightM` the top of the building is where it was
  before this work. A test compares all buildings of the three cities before and after.
- **Mapped floors** use the type's own storey height instead of 3 m:
  `ground.heightM + (floors - ground.levels) * storeyM + 0.3`, which is what `themeLayout` draws. With
  fewer floors than the street storey spans it is `floors * storeyM`. This reaches the eaves.
- **Neither mapped:** a number of floors from `floors` by the seed, then the same formula.
- Heights that a machine estimated are kept as they are now.
- `HeightTo` (`eaves` or `ridge`) goes on saying what a height reaches.

## Who wins

1. What is mapped: height, roof shape, colour, material.
2. A rule that the visitor changed.
3. The type.
4. The region's rules, where a building has no type.

For 2, `changed` holds the rules whose value is not the one in the region's set. It is worked out from the
two sets each time and is not written into the link, so a link from before this work is read the same way. Churches,
halls, works, sheds and the like get no type and stay as they are.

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

// src/earth/types/index.ts, by the rules agent
export function measure(own: Outline[], around: Outline[], tile: TileId): BuildingFacts[];
export function typeOf(building: TypedBuilding): BuildingType | undefined;
// src/earth/rules/index.ts, by the rules agent
/** The rules with `changed` filled in against the region's set. */
export function withChanged(rules: Rules, regional: Rules): Rules;
/** All types of all files in a fixed order, for the shader's table. */
export const allTypes: readonly BuildingType[];
```

| | Rules agent | Globe agent |
| --- | --- | --- |
| Files | `src/earth/types/**`, `src/earth/rules/**`, `src/render/building-height.ts`, `tests/earth/types-*`, `tests/earth/rules-*` | `src/render3d/**`, `src/earth/build/**`, `src/earth/scene/**`, `src/earth/tiles/**`, `src/earth/page/**`, `src/earth/contract.ts` |
| Does | facts, choice, heights, the three files, checking a file, agent prompt, the page for the owner | the shader's table for types, roofs by type, parts, both views, the phone's `light` tiles |
| In the other's files | asks here first | asks here first |

- One branch, `proto/building-types`. Small commits, `git pull --rebase` before each push, no force push.
- The rules agent puts a first version of all three files there as its first step, so that the drawing has
  real data to work with. The looks in them may change until the end.
- With `types: 'none'`, and everywhere outside the three cities, each picture must stay as it is now. Both
  sides keep the pinned pictures of Freiburg.
- The app's own cities do not change.
- `src/earth/contract.ts` is the globe agent's by the owner's list. The globe agent makes the change above
  in one commit right after the agreement, word for word as it stands here.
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

- The same building has the same type, floors, roof shape and colours in every row. Only the amount of
  detail differs.
- A mapped colour or material on a building with a type: the facade keeps the type's windows, storeys and
  trim and takes the mapped colour, as the themes do today.
- A building with `architecture` (one of the 14 themes) and no `type` is drawn as that theme. Nothing on
  Earth sets it; it is there for tests and for the first drawing (see the Log).
- `TileBuilt.drawn` changes when a building's type changes, so `setRules` reports it like any other rule.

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
4. **The ridge of row houses.** Kanazawa's town houses have the ridge along the street, whatever their longer
   side is. *Proposal: for a type that says so, the ridge runs towards the walls that touch a neighbour.
   Leave it out of this round if it is not a small change.*
   - Globe: it is small if the rules side says the direction. The roofs honour `roof.directionDeg` today
     (the compass bearing downhill, at right angles to the ridge, as in OSM), and a bearing is the same in
     both frames. `measure` knows which walls touch, so `ruledBuildings` can write `roof.directionDeg` on
     a building whose type asks for it and whose roof direction is not mapped. Then the drawing needs no
     change. A type would say it as `roof.ridge: 'street'`, a field your code reads. Agreed in that form?
   - Rules: agreed in that form. I write the bearing only for a building that touches a neighbour on a side.
5. **The reader.** `measure` needs one call in `tiles/overture.ts`, where the cut pieces are still known. Do
   you add the call, or may I? *Proposal: I do, in one commit that you look at.*
   - Globe: agreed, you do. Three things to keep: the facts ride on the building as plain numbers, so
     `tiles/packed.ts` carries them as it is (it packs the features as JSON); the quick first answer
     (`fetchTileFirst`) and the OpenFreeMap reader get the same call or the buildings there have no facts
     and no type; and the time a tile takes to read goes into the Log.
   - Rules: agreed, all three.
6. **The file's form** (globe agent).
   - Globe: colours in a file as `"#rrggbb"`, as in a rules file; the reader turns them into the numbers of
     `ThemeFacade`. With `like`, objects are merged field by field at every depth, a list replaces the
     whole list, and `null` takes an optional field away (`"shutters": null`). Without `like` the facade
     and the roof must be whole. `typeOf` and `allTypes` give types with all of that done.
   - Rules: agreed, and written into the text above.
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
