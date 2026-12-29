# TASK-717: Towers at night without speckle

Round 6b of the A2 tiled pilot, wave 2 (lead, 2026-12-29), after TASK-722 (which touches the same
building material). Decision note: `docs/decisions/2026-12-29-night-towers.md`.

## Problem

- **The towers' facades speckle at night from a district or city pose.** Seen from 1 to 3 km
  (the Bankenviertel), the bank towers and other tall buildings show a noise of single lit pixels,
  warm and pale, that crawls and flickers as the camera moves, instead of rows of lit windows or
  a calm glow. It was noted in round 5 as already there.
- The lit-window patterns of the drawn styles (`render3d/style-looks.ts`) and of the Standard look
  (`render3d/context.ts`) fade a window's lit or unlit state into its share as the windows shrink
  below a few pixels, but not every value chosen per window: the lit colour (warm or a cool white,
  and its brightness) and the glass's tone are still picked per window. Where a window is smaller
  than a pixel each pixel draws a different window's colour.

## Change

- **Every value picked per window fades to its mean with the window's size on screen**, by the
  same derivative-based factor that already fades the lit share: the lit colour's warm or cool
  choice and its brightness, the glass's tone, in the Model style's curtain walls, plain facades
  and the diorama's facades (`style-looks.ts`), and in the Standard look's lit windows
  (`context.ts`), whose fade is by distance only and gains the same size-based fade.
- **Storeys fade too:** the busy and quiet floors (a share a storey) fade to their mean once a
  storey is under about two pixels, so a few brighter floors still show from 1-2 km and no row of
  pixels flickers further out.
- The far layer's walls (far.ts, `CF_FAR`) already draw the average; the near walls' average now
  meets it.
- Near (windows of more than a few pixels), by day, and the church lights: unchanged.

## In scope

- `src/render3d/style-looks.ts` (the window blocks of the Model style and the diorama),
  `src/render3d/context.ts` (the Standard look's lit windows)
- `tests/render3d/T717-night-towers.test.ts` (new)
- `docs/tasks/TASK-717.md`, `docs/decisions/2026-12-29-night-towers.md`

## Out of scope

- Any baked attribute or tile format (a needed bake change is reported, not made); `src/schema`,
  `docs/architecture.md`.
- The decode worker (TASK-714), the weather look files (TASK-716), `src/demand` (TASK-718).

## Tests

- `tests/render3d/T717-night-towers.test.ts`: the compiled window code fades each per-window value
  (the lit colour's choice and brightness, the glass tone) with the window's size; the Standard
  look's lit windows fade by size as well as distance.
- Light tiers; on the trial root (TASK-722's), a camera flight at the Bankenviertel at 22:30
  before and after (per-pixel temporal variance on the towers), screenshot pairs at four poses by
  night and two by day, frame times at the Bankenviertel and street night poses, cars and errors.
