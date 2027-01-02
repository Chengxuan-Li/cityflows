# Building types on the Earth page: the contract

Status: **draft 1, by the rules agent. Not agreed yet: nobody writes code.**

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
  roof: ThemeRoof & { shapes: Partial<Record<RuleRoof, number>>; pitchDeg: number };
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

For 2 the rules agent writes the names of the changed rules into `Rules` and into the link. Churches,
halls, works, sheds and the like get no type and stay as they are.

## What each side gives the other

```ts
// contract.ts, CONTRACT 10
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
/** All types of all files in a fixed order, for the shader's table. */
export const allTypes: readonly BuildingType[];
```

| | Rules agent | Globe agent |
| --- | --- | --- |
| Files | `src/earth/types/**`, `src/earth/rules/**`, `src/render/building-height.ts`, `tests/earth/types-*`, `tests/earth/rules-*` | `src/render3d/**`, `src/earth/build/**`, `src/earth/scene/**`, `src/earth/tiles/**`, `src/earth/page/**` |
| Does | facts, choice, heights, the three files, checking a file, agent prompt, the page for the owner | the shader's table for types, roofs by type, parts, both views, the phone's `light` tiles |
| In the other's files | asks here first | asks here first |

- One branch, `proto/building-types`. Small commits, `git pull --rebase` before each push, no force push.
- The rules agent puts a first version of all three files there as its first step, so that the drawing has
  real data to work with. The looks in them may change until the end.
- With `types: 'none'`, and everywhere outside the three cities, each picture must stay as it is now. Both
  sides keep the pinned pictures of Freiburg.
- The app's own cities do not change.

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
2. **Parts in the editor view.** Today the app adds `extras` only within 400 m of the camera, and the editor
   has none. Which parts can the editor's tiles carry? *Proposal: stacks, tanks, stoops and fire escapes at
   `full` and `town`, none at `light`.*
3. **Mansards.** Can a guessed mansard stand on Paris's deep, crooked outlines, or does it fall back to flat?
   This decides more than anything else how Paris looks from above. *Proposal: where it cannot, a steep zinc
   slope along the edge and a flat top.*
4. **The ridge of row houses.** Kanazawa's town houses have the ridge along the street, whatever their longer
   side is. *Proposal: for a type that says so, the ridge runs towards the walls that touch a neighbour.
   Leave it out of this round if it is not a small change.*
5. **The reader.** `measure` needs one call in `tiles/overture.ts`, where the cut pieces are still known. Do
   you add the call, or may I? *Proposal: I do, in one commit that you look at.*

## Log

- 2027-01-02, rules agent: draft 1.
