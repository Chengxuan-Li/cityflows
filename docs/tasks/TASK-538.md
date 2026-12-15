# TASK-538 — Quality presets stay within a style; water reflection and Model city by default

Status: built 2026-12-14 on `task/538-presets` from main `de1a8313` (Claude subagent for the lead); owner request of
2026-12-14.

**Owner request (2026-12-14).** "visual quality preset will override theme/style settings, creating weird hybrid.
visual quality should adjust quality within a theme, not overriding it with some global settings / also water
reflection should be by default on / switch to model city theme by default if not already."

**Goal.** A quality preset changes quality, never the chosen style's look. The reflected scene is on by default.
Viewers who saved settings before this task move to the Model city once.

## In scope

`src/render/lighting.ts`, `src/ui/lighting-store.ts`, `src/ui/visual-quality.tsx`, their tests
(`tests/render/V341-visual.test.ts`, `V510-effects`, `V511-weather`, `V512-water`, new `V538-style-presets`), the
specs that store settings (`tests/e2e/standard-look.ts`, `V510`–`V513`, `V524`, `V525`), `bench/geometry-shots.ts`.

## The rule

`presetFor(style, preset)` in `lighting.ts` is the preset for a style: the quality preset, with the style's look
(`styleLooks[style]`) winning on every preset field the look sets. The panel (selection, Reset, the "differs from
preset" list, the Modified tags), `currentPreset`, `parseVisual`'s fallback for missing fields and the style switch
(`restyle`) all use it.

- **Look fields** (the style's when its look sets them): tone mapping, sky, haze, soft-shadow edges, bloom, focal
  blur, foliage colour. Only the Model city's look sets any; Standard, Diorama, Linework, Low poly and Cartoon set
  only light and colour values outside the presets, so their presets are `qualityPresets` unchanged.
- **Quality fields** (always the preset's): shadows, shadow range and resolution, casters, render scale, ambient
  occlusion, water, reflected scene, clouds, rain and snow, wet and snowy surfaces, seasonal trees, species mix.
  The Model city's look no longer turns shadows and occlusion on when chosen; the preset does (on from Balanced).
- **Model city's identity at Low, by cost.** AgX tone mapping, sky and haze stay on at Low: together they cost the GPU
  at most 6% (TASK-510, `docs/findings/2026-12-09-510-visual-fx`), and AgX against Highlights measured within noise
  (`docs/decisions/2026-12-09-model-city-style.md`). With the tone curve on, the Model city keeps its mild
  tilt-shift, which is TASK-517's blur (about 0%, `docs/findings/2026-12-10-517-focal-blur`). Soft edges stay on (they
  were part of the Model city's Balanced, which measured no more than the Diorama's); at Low they draw nothing
  because the shadows are off. Natural foliage costs nothing.
- **Bloom in the Model city.** Its look sets bloom off, so the Model city has no bloom at any preset (before, High and
  up turned it on: part of the hybrid). Bloom stays on from High in the other styles.

### Per style, per preset

Standard, Diorama, Linework, Low poly and Cartoon (as before but for the reflected scene):

| Field | Low | Balanced | High | Ultra | Cinematic |
| --- | --- | --- | --- | --- | --- |
| Shadows, range, resolution | off, near, 1024 | on, near, 2048 | on, medium, 4096 | on, far, 4096 | on, far, 8192 |
| Edges | hard | hard | soft | soft | soft |
| Casters | map | map | all | all | all |
| Species mix, foliage colour | map, map | map, map | auto, natural | auto, natural | auto, natural |
| Render scale | 1 | 1 | 1 | 1.5 | 2 |
| Ambient occlusion, bloom | off, off | on, off | on, on | on, on | on, on |
| Tone mapping, sky, haze | off, off, off | Highlights, on, on | Highlights, on, on | Highlights, on, on | Highlights, on, on |
| Water, **reflected scene** | flat, off | reflective, **on** | reflective, **on** | reflective, **on** | reflective, **on** |
| Rain and snow, wet surfaces, seasonal trees | off | on | on | on | on |
| Clouds, focal blur | off | off | off | off | off |

Model city (bold: differs from the table above):

| Field | Low | Balanced | High | Ultra | Cinematic |
| --- | --- | --- | --- | --- | --- |
| Shadows, range, resolution | off, near, 1024 | on, near, 2048 | on, medium, 4096 | on, far, 4096 | on, far, 8192 |
| Edges | **soft** | **soft** | soft | soft | soft |
| Casters | map | map | all | all | all |
| Species mix, foliage colour | map, **natural** | map, **natural** | auto, natural | auto, natural | auto, natural |
| Render scale | 1 | 1 | 1 | 1.5 | 2 |
| Ambient occlusion, bloom | off, off | on, off | on, **off** | on, **off** | on, **off** |
| Tone mapping, sky, haze | **AgX, on, on** | **AgX**, on, on | **AgX**, on, on | **AgX**, on, on | **AgX**, on, on |
| Water, reflected scene | flat, off | reflective, on | reflective, on | reflective, on | reflective, on |
| Rain and snow, wet surfaces, seasonal trees | off | on | on | on | on |
| Clouds, focal blur | off | off | off | off | off |

## Reflected scene on by default

On from Balanced in every style, and in `defaultVisual` and `firstVisual`, by owner decision past the 10% rule: it
costs about 1% while the camera stands (cached) but 12.1% of the frame at London City while it moves
(`docs/findings/2026-12-09-512-water`), and +26% frame (+17% GPU) in the Model city at Balanced turning over the
Trave (`docs/decisions/2026-12-09-model-city-style.md`). Reflective water is unchanged (Low flat, Balanced and up
reflective).

## Switching style

`restyle(settings, style, chosen)` (the store's `setVisual` on a style change): the new style's look, then the
viewer's preset for the new style: the preset the settings match exactly, else the one chosen last (TASK-531's
`cityflows.quality`). A preset field the viewer changed from the preset keeps its value unless the new style's look
sets it, so "High, modified (render scale 2×)" stays so. With no preset to go by (custom, nothing chosen), the look
alone, as before. The chosen preset is never changed by a style switch.

## Model city by default, and the move

- New visitors: `firstVisual` (TASK-525) opens in the Model city. No feature gate (`src/ui/features.ts`) hides a
  style on either channel; checked on the public build (`VITE_CITYFLOWS_CHANNEL=public`) and the preview build with
  empty storage (Evidence).
- **The move, once.** Stored settings now carry `version: 1` (`visualVersion`, `lighting-store.ts`); `saveVisual`
  writes it. `loadVisual` moves settings without it (under `cityflows.visual`, or the older `cityflows.lighting`) to
  the Model city with `toModelCity` and saves them at once:
  - the Model city's look (a viewer already in it keeps their own look values);
  - the reflected scene of their preset: on with reflective water (Balanced and up in every preset), off with flat
    water (Low); for custom settings, the same rule by their Water setting;
  - everything else stays the viewer's: quality fields, light, mode, date, time, place, time zone, weather.
  A viewer who then picks Standard keeps it: the stored version stops the move.
- `tests/e2e/standard-look.ts` stores `{"version":1}`, so specs and review tools written for Standard stay in it;
  the specs that store a Standard Low by hand (V510–V513, V524) and V301's night add `version: 1`, and so does
  `bench/geometry-shots.ts`'s `CITYFLOWS_SHOTS_QUALITY`.

## Tests

- New `tests/render/V538-style-presets.test.ts`: every style × preset keeps every look field the style sets;
  Standard's presets equal the old table but for the reflected scene, and the other non-model styles equal
  Standard's; `currentPreset` round-trips for every style × preset (and `firstVisual` reads Balanced); switching
  between every pair of styles keeps the preset (exact, modified with a chosen preset, and custom), also through the
  store; the move runs once, keeps quality, time, date, place and weather, takes each preset's reflected scene,
  keeps a Model city viewer's look, and passes `standardLook`'s storage by.
- `tests/e2e/V525-first-look.spec.ts` adds V538: a stored Standard Low from before opens in the Model city at Low
  with AgX, sky and haze; High keeps AgX; Standard keeps High; after a reload Standard stays.
- Changed, with the reason:
  - `V341-visual.test.ts`: the stored JSON carries the version; lighting stored before TASK-341 now also moves to the
    Model city; TASK-525's "stored settings without a style stay Standard" became "move once; stored at this version,
    Standard stays".
  - `V510-effects.test.ts`, `V511-weather.test.ts`: the stored JSON carries the version.
  - `V512-water.test.ts` and `tests/e2e/V512-water.spec.ts`: the reflected scene is on from Balanced.
  - `tests/e2e/V510`–`V513`, `V524`: their stored Standard Low carries `version: 1`, so it stays Standard.
  - `tests/e2e/V301-airfield-lights.spec.ts`: its night lighting from before TASK-341 carries `version: 1`, so it
    stays Standard (moved to the Model city, its `data-airfield-lights` read only `{"on":true}`, without the counts
    the spec checks).

## Evidence

Screenshots in `D:/cityflows-wt/538-shots` (local, not in git), 1440×900, plain Node scripts in its `scripts`
folder (`shots.mjs`, `reflect.mjs`, `first-visit.mjs`) against a dev server on port 5538: `before/` is main
`de1a8313`, `after/` this branch, same camera and Day light. Each picks the style, then the preset, in the panel.

- **Freiburg in 3D, over the Dreisam** (`centre 560,470`, zoom 3.5, pitch 28), Model city at Low, Balanced and
  High (`model-low.png`, `model-balanced.png`, `model-high.png`). Before: Low drew the Model city with no tone
  curve, sky or haze (bright, flat, vivid greens: the hybrid); Balanced with Highlights and hard shadows; High with
  Highlights and bloom (washed out). After: all three keep the Model city's AgX grade, sky, haze and soft edges;
  Low has no shadows or occlusion and flat water, Balanced and High show the reflected scene on the Dreisam.
- **Standard at Balanced** (`standard-balanced.png`): the same picture but for the reflected scene on the river.
- **Close over the Dreisam** (`model-balanced-close.png`, Model city at Balanced): before, the water shows the sky
  only; after, it shows the bank, its trees and the wall reflected.
- **Buildings reflected** (`after/river-model-balanced-reflected-scene-on.png` and `-off.png`): the generated river
  city (organic, seed 1, 6 blocks), Model city at Balanced looking across the river; the far bank's brick blocks show
  in the water with the reflected scene on (the new default) and not with it off.
- **Panel** (`model-balanced-panel.png`): Model city at Balanced reads "Balanced", not modified, before and after.
- **First visit, nothing stored**: the public build (`VITE_CITYFLOWS_CHANNEL=public`) and the preview build both open
  Freiburg's 3D view in the Model city (`after/first-visit-public.png`, `first-visit-preview.png`); the public one
  reports reflective water with the scene on.

Gates (2026-12-14, this machine):

- `npm run check`: typecheck, lint, format, unit tier (`Test Files 425 passed | 1 skipped (426)`, `Tests 3072 passed
  | 5 skipped (3077)`), build (`✓ built`); exit 0.
- `npm run test:e2e:light`: `86 passed (9.3m)`, `1 skipped` (T464 worker heap, skipped by the spec); gate1-save, the
  known flake, passed.
- `npm run test:city`: `Test Files 105 passed (105)`, `Tests 500 passed | 8 skipped (508)`.
- `npm run test:traffic:light`: `Test Files 2 passed (2)`, `Tests 5 passed | 1 expected fail (6)`.
- The specs touching presets and styles: V163, V184, V183, V301, V341, V510, V511, V512, V513, V524, V525, V538, V536
  all pass (V301 and V538 after the fixes above, rerun: `3 passed`).
