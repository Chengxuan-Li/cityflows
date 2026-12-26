# TASK-576: A thinner white outline on the tiled view's labels

Owner request (2026-12-26): the labels' white outline should be thinner.

## Problem

- **The halo grows with the label.** The 3D labels cut their halo from a distance field at `style.label.haloPx` (2) at the font's own size, so it scales with the label: the tiled place names (24, 19, 16 and 15 px) wore halos of up to about 4 px.

## Change

- **`Labels3D` takes `{ haloScreenPx }`** (off by default; the city 3D mode and the 2D map are untouched). With it, the shader puts the halo's edge that many pixels out on screen, from the field's own change per pixel, so it is the same width whatever the label's size or tilt. The smoothing is unchanged (about a pixel).
- **The tiled labels layer asks for 1.25 px (1 px read thin over forest at the region view; 1.25 is the most the owner allowed).**
- `haloEdgeOf(px, scale)` gives the field value of the edge where the label faces the camera, for the tests.

## Tests

`tests/tiled/T576-label-halo.test.ts`: the default halo's edge is as before; the screen halo reaches 1.25 px out for every em size the place names use; the edge stays inside the field.
