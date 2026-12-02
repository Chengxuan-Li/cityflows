# TASK-464 — New-city dialog for generated cities (GC-4)

Status: approved by the owner 2026-12-01 (second version, after an independent review), recommended values as written. Size M (the preview, the
cancel and the stored options make it more than the stage plan's S). Needs 461 phase 3; the largest size needs 465 phase 4.

## Finding (read at `f3f65573`, cited lines checked at `6bc7c51e`)

- **The sheet exists.** "New city" (`src/ui/top-bar.tsx:169`) lists "Real places" (`ui/bundled-projects.ts:33`) and "Test
  layouts" (`fixtures/scenarios.ts`); a button calls `open(entry.id)` with a fixed seed. No seed field.
- **The path for a made city exists.** `ImportWizard` sends `{ xml, options }` to `importers/worker.ts`, shows progress,
  cancels by `terminate`, shows diagnostics, then `loadProject`. Generated text fits it with no new worker.
- **Time and memory.** Owner's probe, Node: 992 roads at 150 m blocks 6.5 s; RSS 0.35 GiB at 240 roads, 0.77 GiB at 992 (100 m
  blocks). The browser worker was not measured. No partial result exists, so a preview must not import.
- **No path asks before replacing.** `loadProject` and `open` replace the session; the wizard only prints "The current city
  will be replaced" (`wizard.tsx:313`); Real places and Test layouts replace at once. The store has no unsaved flag, only
  `undoStack`.
- **Import options.** The wizard sends `context`, `terrain`, `bbox`, `drivingSide` (`wizard.tsx:118-123`). A generated city
  needs `terrain: false`, `busStops: true`, its bounds and the label: 461's `generatedImportOptions`, the same function 465's
  gates use.
- **Country.** Theme, driving side and country all follow the place the city lies (461): a separate side field could
  contradict the theme.
- **Demand:** the wizard sets `personsPerResident` 0.15 (`wizard.tsx:138`).

## Goal

"New city" offers "Generate a city": size, pattern, density, water, country, transit, seed, a preview, and a project that can
be edited, saved and opened again.

## Scope

In: `src/ui/new-city/` (new: form, preview), `top-bar.tsx` (a third section), `store.ts` (one action), `app.css`, the worker
call of `importGenerated` (461) and `generate` (463), e2e, the shortcut list. With decision 5: the one question before every
path that replaces the session. Out: the generator, the import options (461's function), the wizard's behaviour, the project
format beyond 461, presets and links.

## Phases

1. **Form and preview.** Fields with limits from 465's ladder; the preview is the skeleton drawn on a canvas, no import; a seed
   field with a dice button; roads and people expected. *Gate:* preview under 300 ms at the largest size; keyboard and contrast.
2. **Create.** Generate and import in the worker with progress and cancel; diagnostics on errors; `loadProject`. *Gate:* same
   seed twice, same city hash; cancel keeps the old city; the create button is off above the limit, with the reason; the
   worker's JS heap at the largest size read through Playwright's CDP session and reported.
3. **Replace rule** (decision 5). An edited generated project is never regenerated in place: "Generate again" makes a new
   project with a new id.
4. **Reopen.** An opened generated city shows its options and seed in the inspector and can fill the form.

## Tests that fail without it

- `src/ui/new-city/form.test.ts` (unit): "limits follow the ladder"; "same form, same options"; "one Country sets theme and side".
- `tests/e2e/T464-new-city.spec.ts` (added to the light list in `playwright.config.ts`; the smallest size): "generate, run one
  minute, save, reopen: the same hash"; "cancel keeps the old city"; "the credit line says generated"; "no tile request".
- `src/ui/contrast.test.ts` (existing): the new controls in both appearances.
- `tests/host/T464-worker.city.test.ts`: "the worker's city equals `importGenerated`'s".

## Identical

Bundled cities, the wizard, saved projects, the ten archives; the sheet's two sections, unless decision 5 adds the question.

## Risks

- **Time:** 6.5 s in Node for 1,000 roads may be 15 s or more in a laptop's worker; the progress text is one string.
- **Memory:** 0.77 GiB in Node at 992 roads; a crash shows as "Import worker failed".
- The dialog must not offer what 462 and 463 do not yet write (no dead control).

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| 1. Fields | Size, pattern, density, water, Country, transit, seed | TASK-425's list; Country replaces driving side |
| 2. Country | Germany, United Kingdom, United States; sets theme, side and country together | They follow one place by the importer's rule (461) |
| 3. Default | Organic grid, about 1,000 roads (5.8 km² at 150 m blocks), 150 a hectare, river, bus plan on, seed 1 | Inside the 15 s gate at 6.5 s |
| 4. Largest size offered | The largest that passes 465 rule 4 (a morning drains) and rule 6, and whose worker heap reading fits a 4 GiB tab | A size that imports but jams or crashes is not a size to offer |
| 5. Unsaved work | One question on every path that replaces the session (Real places, Test layouts, Generate, Import, Open) when the undo stack is not empty | All paths or none; on one path only it would be a surprise elsewhere |
| 6. Preview | Skeleton only, no import | An import cannot be previewed in time |
| 7. City name | Invented from the word list, editable | TASK-425 rule 7 |

Not known: import time and heap in the browser worker; the largest size until 465 phase 4.

Parallel with: 462, 463, 465 phase 1. Not on the critical path.

## Changes from the first draft

- The largest size offered must also pass 465 rule 4 and a Chromium worker memory reading, not only an import time.
- One Country field (theme, side, country) instead of "driving side".
- Import options come from 461's shared `generatedImportOptions`, used by 465 too.
- The replace question on all paths that replace the session, or on none (decision 5).
- Times from the owner's 150 m probe; the worker test renamed `*.city.test.ts`; the e2e added to the light list.
