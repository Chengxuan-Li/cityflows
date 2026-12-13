# TASK-531 — Panels and presets in the redesign's look

Status: built 2026-12-13 (Claude subagent), branch `task/531-panels` from `task/529-loading` (`f1e08c99`) with
`task/527-channels` and `task/530-landing` merged in; not merged (the lead reviews). Step 5 of the owner-approved UI
redesign TASK-526 (mockups rev 2 in `D:/cityflows-wt/526-mockups`: `app.html`, `inventory.html`, `STYLE.txt`).

**Goal.** The app's chrome in the approved mockup's look, with a hierarchy: the most used controls first, the rest
one level down, and presets that show and set their parameters. The owner's problems: the panels grew without
hierarchy; the most-used controls were not first; changing a parameter did not show that the preset changed, and
choosing a preset did not show what it set.

## Decisions (owner, through the mockup; not reopened here)

1. One floating panel with the pages Look, Show, Data and Advanced (Look's glyph is an eye); a preview build adds
   Develop for the unfinished features (TASK-527's list). The time of day is part of Look.
2. A light/dark switch for the interface only (sun/moon, in the top bar before Help). It never changes the city.
   A first visit follows the system; the choice is stored in `citywright.ui-theme`, shared with the front page
   through `src/site/theme.ts`. The old "Match lighting" is an opt-in "Follow the city's light instead" under
   Advanced › Interface, off by default.
3. Top bar: the Cities link, the mark, the city's name over "Citywright" (`siteName`, `src/site/pages.ts`), the
   Preview badge, Play/Pause, the Speed menu (speeds, Step, Restart), the clock, 2D|3D, the pages, the switch and
   Help (Show hints, Keyboard shortcuts, Command menu, How it works).
4. TASK-527's gates stay authoritative: what the public site hides stays hidden; on a preview build it sits where
   `inventory.html` puts it (Develop page, preview-only top-bar groups).
5. Every control stays reachable at the place `inventory.html` gives it; no behaviour is removed. Specs follow
   moved controls.
6. On a phone the panel is a bottom sheet (the full phone pass and the new tour are TASK-526 step 6).
7. Style (owner, 2026-12-13): the wiki-ui-alignment look (EnergyAtlas palette, Geist, Geist Mono labels, square,
   flat, inverted active tabs with a thin accent outline, red only for errors, amber for warnings) without its grid
   lines.

## Preset links

A quality preset sets detail and speed only: shadows, their range, resolution and casters, render scale, occlusion,
bloom, water and its reflected scene, clouds, rain and snow, wet surfaces and seasonal trees. The style owns its
look: tone curve, sky, haze, focal blur, the trees' species and colours, and the model city's soft shadow edges.
Look › Quality shows the preset whose fields the settings match; otherwise the preset chosen last (stored in
`cityflows.quality`) or the nearest one, "modified", with the fields that differ and Reset. Advanced shows "Set by
quality: …" and a Modified tag on each setting that differs. `src/render/lighting.ts` is unchanged: choosing a
preset in the UI applies its quality fields only.

## Scope

In scope: `src/ui/**` (top bar, run controls, side panel and its pages, details panel, onboarding pointers,
commands, shortcuts, store, app.css), `src/site/theme.ts` (shared switch logic), `index.html` (the theme before the
first paint), unit tests in `src/ui` and `tests/ui`, `tests/render/V166-appearance.test.ts`, and the e2e specs that
address moved controls (`tests/e2e/helpers.ts` gains `panelTab`, `openPage`, `toggleLayers`, `look`, `data`,
`runAction`, `setSpeed`). Out of scope: the simulation, `src/schema`, drawing in `src/render*` (the city looks the
same; state hashes unchanged).

## Gates

`npm run check`; `test:e2e:light`; `test:city`; `test:traffic:light`; `qa-production`, `freiburg-landing`,
`qa-framing`, `qa-mobile`, `qa-phone-sheet`, the T527 case and `T530-landing`. Screenshots in
`D:/cityflows-wt/531-shots/`.
