# TASK-464 — New-city dialog for generated cities (GC-4)

Status: draft contract 2026-12-01, waits for the owner. Size M (stage plan: S; the preview, the cancel and the stored
options make it M). Needs 461 phase 2; full options after 462 and 463.

## Finding (read from code at `f3f65573`)

- **The sheet exists.** "New city" (`src/ui/top-bar.tsx:169`) is two lists of buttons, "Real places" (`realPlaces`,
  `ui/bundled-projects.ts:33`) and "Test layouts" (`scenarios`, `src/fixtures/scenarios.ts`). A test layout opens by
  `open(entry.id)` and a seed fixed in the scenario; there is no field for a seed.
- **The path for a made city exists too.** `ImportWizard` (`src/ui/import/wizard.tsx`) sends `{ xml, options }` to
  `importers/worker.ts`, shows progress, cancels by `terminate`, shows diagnostics, then calls `loadProject`
  (`store.ts:815`). An OSM text from the generator fits it with no new worker.
- **Import takes 10 s for 1,000 roads and 63 s for 3,784** (461, P), then the app compiles and makes the population
  again at load. No partial result exists, so a preview must not import.
- **Nothing asks before replacing.** `loadProject` replaces the session; the wizard only prints a sentence
  (`wizard.tsx`, "The current city will be replaced"). The store has no flag for unsaved work, only `undoStack`.
- **Import options that matter:** the wizard sends `context`, `terrain`, `bbox`, `drivingSide`. A generated city needs
  `terrain: false`, `busStops: true`, its `<bounds>` and the source label (461). `terrain` on would download the real
  ground of the sea.
- **Demand:** the wizard sets `personsPerResident` 0.15 (`wizard.tsx`); the other scenario fields are
  `defaultScenario`'s.
- **Layout rules** (AGENTS "Design direction"): sheet, existing controls only, keyboard, AA contrast, both
  appearances.
- **Nothing stores how a city was made.** With 461 the source label carries options and version.

## Goal

"New city" offers "Generate a city": size, pattern, density, water, driving side, transit, seed, a preview, and a
project that can be edited, saved and opened again.

## Scope

In: `src/ui/new-city/` (new: form, preview), `src/ui/top-bar.tsx` (third section), `store.ts` (one action), `app.css`,
the generated options in `Project`'s city (461's field), `importers/worker.ts` (accept the generator's options so the
text need not be copied, if measured useful), e2e, docs of the shortcut list. Out: the generator, the wizard's
behaviour, the project format beyond 461, presets and sharing links.

## Phases

1. **Form and preview.** Fields with limits from 461's ladder; the preview is the street skeleton drawn by the
   generator on a canvas, no import; a seed field with a dice button; the number of roads and people expected. *Gate:*
   preview under 300 ms at the largest size; keyboard and contrast checks.
2. **Create.** Generate in a worker, import with progress and cancel, diagnostics if there are errors, then
   `loadProject`. *Gate:* same seed twice gives the same city hash; cancel leaves the old city untouched; the create
   button is off while the size is above the limit, with the reason.
3. **Replace rule.** A question when the undo stack is not empty; a generated project that was edited is never
   regenerated in place: "Generate again" makes a new project with a new id. *Gate:* e2e below.
4. **Reopen.** An opened generated city shows its options and seed in the inspector and can be used to fill the form.

## Tests that fail without it

- `src/ui/new-city/form.test.ts`: "limits follow the ladder"; "same form, same options".
- `tests/e2e/T464-new-city.spec.ts` (light): "generate, run one minute, save, reopen: the same hash"; "cancel keeps
  the old city"; "an edited city asks first"; "the same seed gives the same roads twice"; "the credit line says
  generated"; "no tile request while a generated city is open".
- `src/ui/contrast.test.ts` (existing): the new controls in both appearances.
- `tests/host/T464-worker.test.ts`: "the worker's city equals the direct call".

## Identical

Bundled cities, the import wizard, saved projects and the ten archives. The first two sections of the sheet.

## Risks

- **Time:** 10 s on this machine for 1,000 roads is at least 20 s on a slow laptop. The progress text is one string; a
  real bar needs hooks in the importer, which is out of scope.
- **Size promises** made in the form must follow 461's ladder, not a constant.
- **Memory:** 3,784 roads used a worker for a minute; nothing measured it. A crash shows as "Import worker failed".
- The dialog must not offer what 462 and 463 do not yet write (no dead control).

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Fields | Size, pattern, density, water, driving side, transit, seed | TASK-425's list |
| Default | Organic grid, 2 km², 150 a hectare, river, buses on, seed 1 | Fits the 15 s gate |
| Largest size offered | What 461 phase 4 imports in 30 s on the test machine | Unknown until the ladder; about 1,500 roads by the two points known |
| Preview | Skeleton only, no import | An import cannot be previewed in time |
| Unsaved work | Ask when the undo stack is not empty | The wizard's sentence is not enough for edits |
| Names | Invented city name from the list, editable | TASK-425 rule 7 |

Not known: import time in the browser worker (numbers are Node's); worker memory at 4,000 roads; whether Chromium and
Node give the same `City` hash (461 phase 1 answers).

Parallel with: 462, 463, 465 phase 1. Not on the critical path.
