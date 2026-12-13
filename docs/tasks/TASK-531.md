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

A quality preset sets the fields it lists in `src/render/lighting.ts` (unchanged), as before: Low keeps the look
before the effects (TASK-510). Look › Quality shows the preset whose fields the settings match; a field the style's
own look sets (the model city's tone curve, soft edges, occlusion and foliage) matches while it holds that look's
value, so a first visit reads as Balanced. Otherwise it shows the preset chosen last (stored in
`cityflows.quality`) or the nearest one, "modified", with the fields that differ and Reset. Advanced shows "Set by
quality: …" and a Modified tag on each setting that differs.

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

## Result (2026-12-13)

Built as specified, with these differences from the mockup and `inventory.html`:

- The details panel floats at the map's left as in the mockup, so it can cover the city's western edge; the map
  does not move when it opens. Under 1000 px the details (280 px) and the panel (300 px) narrow.
- A preview build's top bar holds the project, history and tools too: its page tabs show glyphs from 1480 px and
  the city's name gives way to the mark (still read out) from 1320 px, so a 1280 px window keeps every edit control
  in the bar; the tools become a pop-up under 1240 px, the file actions and history go into » under 1080 and
  1000 px. Between 601 and 800 px the Preview badge gives way to the map corner's note and the bar tightens, so
  the » button stays on screen.
- The old sidebar's 3D view boxes moved into Show: See below ground in Transit (shown in 3D even where a city has
  no transit layer) and Buildings in Buildings and nature.
- Windows lit and Window brightness stay two sliders (row 92 asks for one); the clock keeps its tenths, small.
- The map keeps its light palette: the interface switch never changes the city (the old dark map palette is not
  reachable from the UI).
- The public build has no New button (Cities goes back to the front page); the flight board still shows in the
  details at an airport on a computer, and Data › Flights opens it.
- The layer once called "Shadows" (grade shading) reads "Grade shading"; Fixed time is a switch under More › Sun
  and place.
- The Data plots are compact (38 units high) and refresh every 3 s; there is no Refresh button.
- T62's 3D rail frame budget (rail on within 10 % of rail off) fails on this machine on main (68045917) too:
  on/off 1.34 on main, 1.20 on this branch; the budget is unchanged.
