# TASK-570: Design themes for generated towns (framework, contract, Haussmann)

Owner request (2026-12-17): bespoke design themes for building facades and roofs, and the
objects round them, for each morphology or group of morphologies in the Generation lab.

This task builds the framework and the contract, and one theme end to end (Haussmann). Four
group agents then write the other themes in parallel, each in its own file, without touching the
shader, the schema or each other's files. Their brief is at the end of this note.

## The rule

- A building carries its theme as one tag, `building:architecture=<theme id>`.
- The Model city style draws themes. Standard and the other styles never do.
- A city opts in with `context.themes: 'tagged'`. Only the Generation lab sets it, on the towns it
  generates (as TASK-565 sets `streetTrees: 'mapped'`). No import sets it, so no real city
  changes.
- Theme ids are the lab's own and none is a value real OSM uses (real values seen in the
  fixtures: gothic, baroque, modern, neo-romanesque, stalinist_neoclassicism, renaissance). The
  importer keeps a known id and drops anything else.
- Mapped tags come first: a theme's wall palette and material apply only where the map gives no
  `building:colour` or `building:material`, and its roof finishes only where there is no
  `roof:material` or `roof:colour`.
- Buildings without a theme, and themes without a facade yet, keep the Model city look.

## Theme model

One row per morphology or preset. Theme ids are in `src/schema/city.ts` `buildingThemes`.

| Group | Theme id | Morphology / preset | Places to look at | State |
| --- | --- | --- | --- | --- |
| A, continental historic | `medieval` | medieval | Regensburg Altstadt, Siena centro (fixtures/reference) | stub |
| A | `haussmann` | haussmann | Paris 8e, Paris 17e | **done (this task)** |
| B, Barcelona and the estates | `eixample` | grid / Eixample; superblock / Superilla, Eixample not calmed | Barcelona Sant Antoni, Poblenou | stub |
| B | `microdistrict` | superblock / Microdistrict, Work-unit superblock | Moscow Cheryomushki | stub |
| B | `hdb` | gated / HDB precinct | Singapore Punggol, Sengkang | stub |
| B | `condo` | gated / Singapore condominium | Singapore condominiums | stub |
| B | `xiaoqu` | gated / Chinese xiaoqu, Xiaoqu in rows | Chinese residential estates | stub |
| C, UK | `uk-terrace` | uk-terrace (by-law terraces) | Leeds Harehills, London Walthamstow | stub |
| C | `back-to-back` | uk-terrace rows back to back | Leeds Harehills | stub |
| C | `uk-postwar` | uk-postwar | London Aylesbury, Thamesmead | stub |
| D, Americas and Japan | `us-grid` | grid / US grid | Portland Pearl, Manhattan UWS, Philadelphia Point Breeze | stub |
| D | `sprawl` | sprawl | Plano subdivision, Plano West | stub |
| D | `tokyo` | japanese (default) | Tokyo Suginami | stub |
| D | `machiya` | japanese, Kyoto-like lanes | Kyoto Nishijin | stub |

The table has 14 rows. The style code has six bits for the row, so up to 63 themes fit.

### What a theme sets (`src/render3d/themes/index.ts`)

A theme is data plus an optional geometry hook.

- **Walls** (`facade.wall`): material (brick, render, stone, panel, metal, siding, glass: the
  Model city's wall textures), a list of colours (one per building, by its seed), and optional
  half-timbering drawn in the trim colour above the street storey.
- **Street storey** (`facade.ground`):
  - its height, and how many mapped levels it spans (1, or 2 for a ground floor with an
    entresol);
  - `shop` where the Model city's rules give a shop: unit width, glazing height, two fascia
    colours, frame colour, optional arched openings, and an entresol's windows over the fascia
    when there is room;
  - `base` elsewhere, of one kind:
    - `base`: windows on the bays above and a carriage door;
    - `void`: an open void deck with columns;
    - `garage`: a garage door in each unit;
    - `lattice`: timber kōshi fronts;
  - optional rustication (deep joints every 0.45 m).
- **Storeys**: `storeyM`, the pitch where the map gives no levels. Mapped levels win, within
  2.8 to 4.2 m.
- **Windows**:
  - one window centred in each bay of about `bayM`, with a whole number of bays per wall run;
  - width, sill, head drop, and a height factor for the first four storeys (for an étage noble);
  - frame width and colour, glazing bars (panes across and up);
  - French windows to the floor on the listed storeys;
  - a surround of a given width with a cap: lintel, pediment or arch.
- **Ornament**: trim colour, string courses at each floor, a cornice band at the top, quoins.
- **Balconies**:
  - balconettes (an iron rail across the French windows) on the listed storeys, drawn in the
    shader;
  - continuous balcony lines along the street walls on the listed storeys and optionally the
    top one: slab, consoles, handrail and balusters, built as geometry within 400 m.
- **Shutters**: louvred leaves beside the window, or a lattice over it, on a share of windows,
  in one of two colours.
- **Roof** (`roof`):
  - finish weights by shape (pitched, mansard, flat) and colours per finish, used where the map
    gives none (roof-finish.ts);
  - the shares of chimneys, dormers and roof windows in place of the region's, and dormers at one
    per `dormerBayM` on mansards (roof-accessories.ts).
- **Extras** (`extras(building, kit)`): the theme's own objects on each themed building within
  400 m of the camera. Examples: chimney stacks, bay windows, fire escapes, water tanks, boundary
  walls, fences, hedges, railings and gates.
  - `kit.box`, `kit.cylinder`: instanced boxes and cylinders, one draw call each for the whole
    town.
  - `kit.at(wall, u, out)`: a point along a wall.
  - `building.walls`: each wall with its kind (`street`, `party`, `court`, `back`), length, angle
    and window bay centres.
  - `building.layout`: street storey height, storeys and pitch, as the shader draws them.
  - `building.distanceM`: its distance from the camera's target. Build fine parts (balusters,
    pots, slats) only within `themeDetailM` (150 m), and a coarse stand-in beyond it. The shared
    balcony lines put a dark screen in place of their balusters beyond 150 m.

## Contract

### Data

- `src/schema/city.ts`:
  - `buildingThemes` (the ids) and `BuildingTheme`;
  - `ContextAreaFeature.architecture?: BuildingTheme`;
  - `City.context.themes?: 'tagged'`.
- `city.schema.ts` validates both (`z.enum(buildingThemes)`, `z.literal('tagged')`).
- No schema-version bump, because both fields are optional.
- Documented in docs/architecture.md, next to TASK-109's building details and in the context
  section.
- Importer (`src/importers/osm/context.ts` `architectureOf`): `building:architecture` becomes
  `architecture` on a building, only for a known id (trimmed). Parts do not carry it.

### Generator

- `src/citygen/morphology/style.ts` `themed(table, rule)` registers a morphology's theme rule
  `(role, params) => themeId | undefined` against its style table.
- `styleTags` then writes `building:architecture` last, after every drawn tag, with no random
  draws, so the other tags and other morphologies are unchanged.
- For a themed mansard or gambrel without `roof:levels`, it also writes `roof:levels`: 2 at six
  storeys or more, else 1.
- Haussmann: `themed(haussmann.styles, () => 'haussmann')`, one line at the end of
  haussmann.ts.
- A preset can pick its theme by `params`. Example for grid:
  `(role, p) => (p.chamfer ? 'eixample' : 'us-grid')`.
- The standard tags (`building:material`, `building:colour`, `roof:shape`, `roof:material`,
  `roof:colour`, `roof:levels`) stay the morphology's own style table. Keep the table's wall and
  roof values consistent with the theme's palette, or leave them out (`'-'`) so the theme's
  palette applies.
- `tests/citygen/T570-themes.test.ts` checks that every id a morphology writes is in
  `buildingThemes`. citygen cannot import the schema.

### Opt-in

- `src/ui/genlab/genlab.tsx` sets `context.themes: 'tagged'` on the town it opens.
- `window.cityflows.openOsm(xml, bbox, name, themes?)` (main.tsx, store.ts) takes the flag.
  `dev/reference/capture.ts` passes it for generated series only, so references are drawn as
  before.

### Renderer

- `src/render3d/themes/index.ts` (shared, changes only with the contract):
  - `themes`: every theme by id, merged from the four group files. TypeScript checks that each
    id is present once.
  - `themeOf(architecture, themed)`, `themeRow(id)`, `themedVerdict(verdict)`.
  - `themeLayout(facade, wallH, levels, elevated)` gives the storeys as the shader draws them.
  - `themeTexels(facade)` packs a facade into `THEME_TEXELS` (11) vec4s.
  - `themeTexture()` is the shader's table: one row per theme, row 0 and stubs empty.
- Style code (facade-style.ts):
  - `styleBits.themed` (bit 22) marks a themed wall.
  - The theme's row sits in the six bits from 14, where the new-flats, retail-box and accent
    bits otherwise go. A themed wall is none of those.
  - `wallStyle(..., theme)` sets them, except on industrial buildings and big boxes, which keep
    their own look.
- Shader (style-looks.ts):
  - `styleThemes` is the table uniform. `cfTheme(row, k)` reads it with `texelFetch`, `cfRgb`
    unpacks a colour, `cfBit` reads a storey mask.
  - Three themed blocks: `modelThemedGround` (street storey), `modelThemed` (the storeys above)
    and `modelThemedWall` (cornice, quoins, half-timbering), plus a themed branch in
    `modelStoreys`.
  - Group agents never edit the shader. A new kind of facade element is a contract change for
    the lead.
- Context (context.ts): `buildContext(..., themed)` gives `RoofSource.theme`, the themed verdict
  (no new-flats facade, guessed roofs pitched), the theme's roof finish and wall style.
  geometry.ts passes `context.themes === 'tagged'`.
- Roofs:
  - `roofFinish(..., theme)` (roof-finish.ts) and `guessed-roofs.ts` (`finishOf`, `modelRoof`)
    take the theme's finishes.
  - `roofAccessories` takes `theme` shares and `dormerBayM`.
- balconies.ts skips themed walls: their balconies are the theme's.
- Extras: `src/render3d/themes/extras.ts` `themeExtras(roofs, roads, focus, 400)`.
  - It builds the shared balcony lines, then each theme's `extras` hook, into two instanced
    batches.
  - scene.ts adds it to the Model city's style extras when the city is themed. It is rebuilt
    with the other extras and disposed with them.
- No new draw call per building: the walls are the same merged meshes, and extras are two
  instanced meshes for the whole town.

### How a group adds a theme

1. In its own file (`continental.ts`, `estates.ts`, `uk.ts` or `americas-japan.ts`), replace
   the stub `{}` with a `Theme`: `facade`, `roof`, and optionally `extras`.
2. In the morphology's file, add one line, `themed(<morphology>.styles, rule)`, if it is not
   there yet. Check the morphology's style table against the palette.
3. Look at it:
   - in the lab (`?lab=generation`, Model city);
   - with `dev/reference/capture.ts --generated <morphology>:1 --refs <its references>
     --only oblique,street`;
   - judged against its written description:
     `npm run judge -- --series <dir> --morphology <id> --rubric facade --describe <theme id>
     --describe <a control's id> --runs 1`.

## Haussmann (group A, worked example)

Each parameter in `src/render3d/themes/continental.ts`, with its sources (references only; no
image is stored anywhere in the repo):

| Parameter | Value | Source |
| --- | --- | --- |
| Wall | stone ashlar, cream to grey-buff (`#e4d9c0`, `#ddd1b6`, `#e8dfca`, `#d6c9ab`, `#cfc3a6`) | Lutetian limestone: Galeries Lafayette, "Haussmannian architecture" (haussmann.galerieslafayette.com/en/haussmannian-architecture); Paris Property Group, "How to spot a Haussmannian building" (parispropertygroup.com, 2019); street views of boulevard Malesherbes and rue de Lévis (8e, 17e) |
| Street storey | 5.4 m, ground floor plus entresol (2 mapped levels), rusticated; shops where the rules give one, otherwise a stone base with windows and a carriage door | Rez-de-chaussée and entresol in refends/bossages: maverickframe.com "Le style haussmannien"; Paris 8e street views (rue de Rome, boulevard Haussmann shopfronts) |
| Storeys | 3.1 m pitch; mapped levels win | Étage noble ceilings about 3.2-3.5 m, upper storeys lower: Paris Property Group; overall 12-20 m to the cornice, six storeys at most: mymodernmet.com "Haussmann's Paris architecture" |
| Windows | 1.2 m French windows on 2.7 m travées, on every storey; 2 × 4 panes; height factor 1.0 (étage noble), 0.97, 0.95, 0.9; cream frames; moulded surround with a lintel cap | Tall porte-fenêtres in regular travées: Galeries Lafayette; mymodernmet; street views of avenue de Villiers (17e) |
| Ornament | string courses 0.2 m at each floor, cornice 0.7 m | Bandeaux and corniche: Galeries Lafayette; Paris Property Group |
| Balconies | continuous wrought-iron balcony lines on the 2nd and 5th étages (in the code: the first storey above the entresol and the top storey), 0.75 m deep; balconettes on the floors between | Balcon filant at the 2e and 5e: pariszigzag.fr "Immeubles haussmanniens"; Galeries Lafayette; railing height of at least 1 m (handrail at 0.92 m above the slab): service-public.gouv.fr F481 |
| Roof | zinc 80 %, slate 20 % on the mansard's brisis; zinc greys `#8a9196`, `#7d858b`, `#949ba0`, `#868c8f` | Brisis in slate or zinc, terrasson in zinc: culture.gouv.fr, "Les savoir-faire du couvreur-zingueur parisien" (inventaire du PCI); 45° brisis: mymodernmet |
| Roof objects | one dormer (lucarne) per travée on mansards, roof windows 15 %, no region chimneys | Lucarnes on each travée: Galeries Lafayette; aerial views of the 8e and 17e |
| Extras | chimney stacks (souches) on each party wall, 1-1.6 m above the ridge, rendered (70 %) or brick, with a row of terracotta pots | Aerial and oblique views of Paris roofs (8e, 17e); couvreur-zingueur page above |

## Validation

- **Captures.**
  - `dev/reference/capture.ts` opens generated towns with their themes and references without
    them.
  - Haussmann, seed 1 at the default size (600 m), oblique and street, before (main ab0af029)
    and after, next to Paris 8e and 17e: D:/cityflows-wt/570-shots (not in the repo).
- **Judge.**
  - `npm run judge -- ... --rubric facade` uses `bench/judge/brief-facade.txt`: nine facade
    dimensions (wallFinish, windows, groundStorey, ornament, balconies, roofs, roofObjects,
    relatedObjects, character) from the oblique and street views only.
  - Without `--rubric`, the judge is unchanged.
  - Haussmann, one run per pair (gpt-6.3-astra, medium). Similarity, before then after:
    17e 3.78 then 2.44, 8e 3.44 then 2.56. The judge picked the reference in every run.
  - The references are real cities, drawn without themes: the Model city's generic guesses
    (glass, pink render, brick, terracotta and flat roofs). The after findings say the generated
    town is "uniformly pale stone with balconies, mansards and dormers" and the reference is
    not. So a facade judge against these references measures distance from the renderer's
    guess, not from Paris (owner question 5).
- **Judge against a written description** (lead, 2026-12-18; owner question 5's default).
  - `npm run judge -- --rubric facade --describe <id or file> [--describe ...]` scores the
    morphology's generated series (oblique and street views only) against
    `bench/judge/places/<id>.txt`. It uses `bench/judge/brief-describe.txt`, the same nine
    dimensions, scored 1 (contradicts) to 5 (matches), plus mismatches stated as rules.
  - No rendered reference and no image of the place.
  - A description file is the text the judge reads, then a line `---`, then its sources, which
    stay out of the prompt.
  - The first `--describe` is the theme's own. Any further one is a control and must score
    clearly lower, which shows the judge reads the description.
  - Code: `bench/judge/describe.ts`. Tests: `tests/bench/judge-describe.test.ts`.
  - Haussmann, seed 1, one run each (gpt-6.3-astra, medium):

    | Town | Own description (Haussmann) | Control (Tokyo) |
    | --- | --- | --- |
    | before (main) | 2.56 | 1.89 |
    | after | **3.56** | 1.33 |

    After, the dimensions score: wallFinish 5, windows 4, balconies 4, character 4, and 3 for
    the rest.
  - The remaining mismatches, for group A:
    - flat roofs where mansards are expected;
    - the entresol not read as its own row;
    - no distinct carriage door;
    - the noble floor too little distinguished;
    - plain consoles;
    - a green strip between the shops and the pavement, which comes from the generator, not
      the theme.
- **Frame time.**
  - `bench/model-city-fx.ts` opens a generated town as `gen-<morphology>-<seed>-<size>-<themes|plain>`.
  - The same 1,000 m Haussmann town, timed with themes on and off (Model city, Balanced,
    1920 × 1080):
    - close oblique: 2.06 ms against 2.09 ms frame time, 2.04 ms against 2.08 ms GPU;
    - whole town: 0.74 ms against 0.77 ms;
    - extras build: 217 ms against 194 ms.
  - Theme instances: 70,752 with the 150 m detail limit, 203,223 without it (about +1 ms a
    frame).

## Brief template for the group agents

> **TASK-57x: design themes, group <A|B|C|D>.** Read docs/tasks/TASK-570.md (contract,
> Haussmann worked example) and AGENTS.md.
>
> **Your files.**
>
> | Group | Theme file | Morphology files |
> | --- | --- | --- |
> | A | `src/render3d/themes/continental.ts` | medieval.ts, haussmann.ts |
> | B | `src/render3d/themes/estates.ts` | grid.ts (Eixample preset), superblock.ts, gated.ts |
> | C | `src/render3d/themes/uk.ts` | uk-terrace.ts, uk-postwar.ts |
> | D | `src/render3d/themes/americas-japan.ts` | grid.ts (US grid preset), sprawl.ts, japanese.ts |
>
> Group B and D share grid.ts: B adds the `themed(grid.styles, ...)` line with both presets'
> rule (`p.chamfer ? 'eixample' : 'us-grid'`), and D does not touch it. Your tests go in
> `tests/render/T57x-*` and `tests/citygen/T57x-*`.
>
> **Not yours.**
> - `themes/index.ts`, `themes/extras.ts`, style-looks.ts, facade-style.ts, context.ts, the
>   schema, and the other groups' files.
> - If a theme needs a facade element the table cannot express, stop and report it to the lead
>   as a contract change. Do not edit the shader.
>
> **Image references (owner rule, 2026-12-17).**
> - Search the web for street view, aerial or satellite imagery and scenic photography of each
>   theme's places, and use it to ground the palette, window rhythm, balconies, roofs and
>   related objects.
> - Use images as references only. Never download them into the repo, never commit them, and
>   never copy them into screenshots or docs.
> - In the task note, cite the source (URL or a short description) next to the parameter it
>   informed.
> - Prefer several sources over one photo, and note the place each one shows.
> - Keep it proportionate: a few minutes per theme.
>
> **First, the descriptions.** Before any theme code, write each theme's description of its
> place in `bench/judge/places/<theme id>.txt`. The description says what the buildings are:
> walls, storeys, windows, street storey, ornament, balconies, roofs, roof objects, and what
> stands round the buildings. Follow it with a line `---` and the sources, with the place each
> one shows. The description is what the judge scores your theme against, so write it from the
> sources, not from your theme. Commit it before the theme. `places/haussmann.txt` is the
> example. `places/tokyo.txt` is a short control for group D to extend into `tokyo` and
> `machiya`.
>
> **Checklist per theme.**
> 1. Wall material and 3-6 colours, plus half-timbering if any.
> 2. Street storey: height, levels spanned, shop (unit, glazing, fascia, frame, arches) and base
>    kind (base, void, garage, lattice), rustication.
> 3. Storey pitch; windows: width, bay, sill, head, height by storey, frame, panes, French
>    windows, surround and cap.
> 4. Ornament: trim colour, string courses, cornice, quoins.
> 5. Balconies: balconettes, balcony lines (storeys, depth, rail, slab).
> 6. Shutters or lattices: kind, share, colours.
> 7. Roof: finish weights per shape, colours, chimney, dormer and roof-window shares, dormer bay.
> 8. Extras (optional, `kit.box` and `kit.cylinder`): bay windows, fire escapes, chimney stacks,
>    water tanks, boundary walls, fences, hedges, railings, gates. Fine parts only within
>    `themeDetailM` (`building.distanceM`). Count the instances in a 1,000 m town (the canvas's
>    `data-style-extras` `themes`) and keep them bounded: Haussmann's are about 71,000.
> 9. The morphology's `themed(...)` line, and its style table consistent with the palette.
> 10. Before/after street and oblique captures (`capture.ts --generated <m>:1 --refs none
>     --only oblique,street`). One description-judge run before and after
>     (`--rubric facade --describe <theme> --describe <another group's place>`): the own
>     description should score higher after, and the control clearly lower than the own. Frame
>     time with `gen-<m>-1-1000-themes` against `-plain`.
> 11. Real cities unchanged: test:city hashes and the screenshot e2e.
> 12. Light tiers, `npm run check`, and a PR that ends with the parameter table and its sources.

## Owner questions

1. **Real cities.** *Decided 2026-12-19 (owner): generated towns only.* Should real cities use themes by their own tags, for example
   `building:architecture` values mapped to themes, or a whole city opting in?
   *Default: no.* Themes stay a Generation lab feature until the four groups are done and
   judged.
2. **Mapped tags against the theme palette.** *Default: mapped first*, as the Model city does
   elsewhere. A generated town writes no colour or material where it wants the theme's.
3. **Theme ids.** The ids are the lab's own, not real OSM `building:architecture` values, so no
   real map collides. *Default: keep.* If real cities ever opt in, map real values onto ids
   then.
4. **Haussmann railings.** Balusters every 0.3 m within 150 m of the target, and a dark screen
   out to 400 m. *Default: keep.*
5. **References for the facade judge.** The rendered references do not show real facades.
   *Default: a reference-free facade rubric*, which scores a town against the written, sourced
   description of its place. The alternative is real photos shown to the judge at run time
   from outside the repo, which needs the owner's word under the image rule.

The lead took all five defaults on 2026-12-18. The description judge (question 5) is built: see
Validation.
