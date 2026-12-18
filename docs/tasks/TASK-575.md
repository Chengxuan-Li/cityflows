# TASK-575: The lab's Reference panel reads a preset's own targets, as the gate does

Follow-up of TASK-569 (lead, 2026-12-18).

## Problem

- **The lab scored presets against the wrong targets.** The Generation lab's Reference panel checked every town against its morphology's targets. The gate (`dev/reference/gate.ts`) checks a preset with targets of its own against those. On the same town, the lab showed "7 of 21, fails the gate" for the Microdistrict while the gate passed it 19/21 against `superblock/microdistrict`.
- **The gate could not run some presets.** `gate.ts --only` split on every comma, so it could not run a preset whose name has one (`superblock:Eixample, not calmed`).

## Change

- **One rule for the target key**, `townTargetKey` in `src/importers/reference/targets.ts`: the preset's own key (`<morphology>/<preset slug>`, as `superblock/microdistrict`) where `targets.json` has it, else the morphology's. The gate and the lab both call it. The slug rule is the gate's, unchanged.
- **The lab knows its preset.** `presetOf` in `src/ui/genlab/settings.ts` returns the preset the settings' parameters are, or null. It is the Preset control's old matching rule, moved out of `genlab.tsx`; the control now uses it.
- **The panel uses the preset's targets.** `targetsOf(morphology, preset)` in `src/ui/genlab/reference.ts` gives the panel that preset's targets. The panel's footnote names the key it reads ("Ranges (superblock/microdistrict): …").
- **The gate keeps commas in preset names.** `parseRuns` in `src/ui/genlab/gate.ts` reads `--only`:
  - It splits on '|' where the list has one.
  - Otherwise it splits on ',' and keeps the longest following pieces that make up one of the morphology's preset names.
  - A preset that the morphology does not have is an error. Before, the gate quietly ran that morphology's defaults instead.

## Tests

`tests/citygen/T575-preset-targets.test.ts`:

- For every preset of every built morphology, choosing the preset in the lab gives `presetOf` that preset, and the lab's key equals the gate's key.
- Microdistrict reads `superblock/microdistrict` and Kyoto machiya reads `japanese/kyoto-machiya`.
- A morphology at its defaults reads the morphology's key in both the lab and the gate. Several morphologies' defaults are one of their presets (the Superilla, US grid, Through terraces, HDB precinct, Tokyo residential), and none of those presets has targets of its own.
- `parseRuns` keeps `Eixample, not calmed` whole, splits on '|', reads every preset back from one comma-separated list, and refuses an unknown preset.

## Parked

Work-unit superblock (China) is parked for the next generator round. It has no target key of its own, its median building has 1 storey and its ground coverage is 3 % (see TASK-569).
