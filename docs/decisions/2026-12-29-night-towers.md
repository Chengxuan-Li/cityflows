# Towers at night: every value picked a window fades with the window

Date: 2026-12-29. TASK-717, branch `task/717-night-towers` (from `task/722-colour-lookup-a2`
ac8c9df5). Page only: no baked attribute, no tile or format change; nothing in `src/schema` or
`docs/architecture.md`.

## The cause

Seen from 1 to 3 km at night, the bank towers' walls were a noise of single pixels, warm orange
and pale grey-white, that crawled as the camera moved. On the trial root at the Bankenviertel
(22:30, the Model style, the page's first) the towers are curtain walls (`facadeKind` 2, the
Model style's `modelFacadeKinds`), bays of 1.5 m, storeys of about 3.7 m: a bay is under two
pixels from 1 km.

The window patterns already fade as windows shrink. The Model style's `far`/`farB`
(`smoothstep(0.18, 0.42, ...)` of the storeys' and bays' size on screen, by `fwidth`) turns a
pane's edges into its area's share and a window's lit-or-not step (`step(cell, share)`) into the
share. A false-colour build (the lit share and the pane written as the colour) showed both smooth
on the towers. But the lit colour was still chosen a window: a curtain wall's pane is warm or cool
white by `step(0.62, fract(cell * 31.7))`, 38 % cool, with no fade. Where a bay is under a pixel
each pixel's hash is another bay's, so each pixel drew warm or pale at random. The same holds,
less visibly, for the plain facades' tone (`step(0.86, tone)` and the brightness and glass tone
by `tone`), the diorama's (`step(0.95, tone)`), and the works' walls (`step(0.7, cell)`). The
Standard look's lit windows (`context.ts`) mix to their average only by distance (700-1,600 m from
the eye), and their colour and brightness a window not at all.

So it is the shader, not the bake: the facade kind, the storeys, the window seed and the runs the
tiles carry are right; nothing baked needs to change.

## The change

1. **Everything picked a window fades with the lit share.** The lit colour's warm-or-cool choice
   becomes its share (`mix(step(...), share, farC)`), the tone its mean (0.5), so at full fade every
   pixel draws the windows' mean colour times the lit share times the pane share. The colour fades
   over the second half of the lit share's fade (`farC = smoothstep(0.5, 1.0, far)`: windows of
   3.3 pixels to 2.4), where it is complete too, so windows a few pixels wide (a street pose) keep
   their own colours. The glass's own tone (`winCol`, seen by day) keeps the raw tone: the day
   look is unchanged. The means are
   the ones the far layer's walls (far.ts, `CF_FAR`) already draw (14 % cool, brightness 0.925,
   busy 1.1 for the plain facades), so a near wall's average meets the far tier's.
2. **Floors fade later than windows.** The busy and quiet storeys (`busy`, a share a storey) keep
   their contrast to about three pixels a storey and fade to their mean by about 1.3 pixels
   (`smoothstep(0.35, 0.8, rowPx)`, `rowPx` storeys a pixel), so from a district pose a tower reads
   as a soft glow banded by brighter floors, and a row of pixels never flips.
3. **High-rise curtain walls get floors.** They had one share for every storey (the building's),
   so near they were an even noise of lit and unlit panes rather than rows. On walls over 30 to 45 m
   (`smoothstep(30, 45, wallH)`) their share is now times a storey's factor: 0.6 to 1.03 for six floors in seven and 2.14 for the seventh (mean 1.0005: the same
   share of lit windows as before; bright floors near 100 % lit, where the step saturates, a
   percent or so less). Terminals (`styleBits.terminal`) keep their nearly full glazing as before.
   This changes which panes are lit on a tower's curtain wall near, on purpose (the brief: rows of
   lit windows near); lower curtain walls (a street pose's offices) and other facades light as
   before.
4. **The Standard look** fades its lit windows by size as well as distance (`cellPx`, the larger of
   the storeys' and bays' size in cells a pixel, as the Model style's), and its colour and tone with
   them (over the fade's second half, `farC`); the panes' edges widen to a pixel where cells are
   small (`pe`), and are as before (0.05 of a cell) where cells are over 7.5 pixels.


Near (windows over a few pixels), the day look, the church lights and the far layer are unchanged.

## Numbers

See TASK-717's report (`a2/r2/717/report.txt`): the flicker of the facades over a camera flight
before and after, the screenshot pairs, the frame times.

## Left open

- The towers' night average is as bright as their windows' mean always was; whether the towers
  should be darker by night overall (fewer lit panes at 22:30) is a look decision, not aliasing.
- The shopfronts' lit units (6 m) and the themed walls keep their per-unit choices: units are
  large enough not to alias at the poses where their storey shows.
