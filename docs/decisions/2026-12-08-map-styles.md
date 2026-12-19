# 2026-12-08 — Map styles: live drawn looks in the 3D view

Owner brief (chat, 2026-12-08): the diorama look made for the showcase captures is a good theme; write a
design and implement it in the `showcase-captures` worktree, not merged to `main` until the owner says so.
It must include the recent diorama (the Japanese-illustration style), the linework style, low poly and
cartoon, and be ready for more styles later. The style switches live, while a simulation runs.

## What exists

- The four drawn looks live in the capture tool only (`capture/layers/style.ts`). They patch every material's
  fragment shader from outside the app, override `renderer.render`, and add a full-frame pass (outlines over
  depth, normals and an element id; haze; lamp glow; a print grade). The diorama also adds rooftop props and
  shop signs, shrubs and flower beds, and smoothed facade normals (`rooftops.ts`, `greenery.ts`,
  `curves.ts`).
- The app already switches view settings live: `Scene3D.setVisual` (light, quality, foliage) and
  `setMapPalette` (light and dark map). Neither reaches the simulation, the project or its hashes.
- The 3D debug views (TASK-400, `src/render3d/debug-passes.ts`) draw the scene with a variant of every
  material that keeps its vertex stage and replaces its colour, swapped in for one draw and put back.

## Goals

- A **Style** view setting in 3D: Standard (today's look), Diorama, Linework, Low poly, Cartoon.
- Switching at any time, also while a run plays, with no frame stall and no effect on the run.
- One definition per style, so a new style is one entry: palette, per-element colour code, shading, night,
  and the frame pass settings, plus optional scene extras.
- The capture tool renders its drawn looks through the same code, so a capture and the app agree.

## Non-goals

- 2D styles. The Style setting shows in 3D only; 2D keeps its map palette.
- Retuning the looks. They come over as tuned for the captures; the diorama stays a dusk look at night.
- Per-project styles. Like lighting, the style is the viewer's, stored with the visual settings.

## Approaches

1. **Patch the live materials (the capture's way).** Rewrite each material's shader in place and undo it on
   the way back. Each switch recompiles every program in the scene, a stall of about 0.5 to 3 s, and every
   rebuild (an edit, a recolour) has to be patched again.
2. **Material variants per style, swapped for the draw (chosen).** As the debug views do: each material gets
   a cached copy per style, swapped in for the style's draw and put back after. Standard keeps its own
   programs, so switching back is instant; a style's programs are compiled in the background
   (`compileAsync`, parallel compile) while the old style keeps drawing, and the switch happens when they are
   ready. Costs a scene walk per frame while a drawn style is on, which the debug views already accept.
3. **One shader for all styles, picked by a uniform.** No compile at a switch, and styles could cross-fade,
   but every user pays for the heaviest style in every material all the time, and adding a style means
   touching every shader.

## Design

- **Setting.** `VisualSettings.style: MapStyle` (`src/render/lighting.ts`), `'standard'` by default, parsed
  like the other fields. The Visual quality panel shows a Style menu beside Preset in 3D.
- **Style definitions** (`src/render3d/style-looks.ts`). Per style: a palette; per scene element (ground,
  surroundings, road, walk, marking, deck, building, tree, vehicle, rail, aircraft, airside, furniture, other)
  the GLSL that picks the base colour; the shading and night code; the frame pass settings (outline weight,
  haze, ink-drawn mode, glow floor, night sky); and the night curve. Adding a style: a new id in `MapStyle`,
  an entry in `looks`, a label in the panel.
- **Style pass** (`src/render3d/style-pass.ts`). Sorts each drawn mesh into an element (by its scene
  part, then its material), keeps a variant per material and style (synced each frame with the source's
  colour, map, opacity and visibility, and disposed with it), draws the scene with the variants into a
  render target with depth, then the frame pass to the screen. Selecting a style builds the variants and
  compiles them with `compileAsync`; until that resolves the scene draws as before. `whenReady()` resolves
  once the selected style draws, for the capture tool.
- **Scene extras.** A style may add things to the scene. The diorama's rooftop props, signs and greenery are
  built in a window of 1.5 km around the camera's target and rebuilt when the target moves 500 m; they are
  seeded by each outline, so a rebuild never moves them. Its smoothed facade normals are applied to the
  buildings mesh while the diorama shows, and again after a rebuild. Greenery takes its season from the
  foliage setting.
- **Shadows.** Drawn styles fit the shadow map to what the lens sees, with one texel of filter, as the
  captures do.
- **Debug views** keep priority: with a debug view on, the scene draws as today.
- **Capture tool.** `--look` and a shot's `style` layer set the visual style; the style layer's `ink` stays a
  capture-only outline weight. The capture waits for `whenReady()` before its first frame. The capture's own
  photographic layers stay off in a drawn look, as before.

## Costs and limits

- A drawn style draws the scene into a render target and runs one full-frame pass: more GPU time per frame,
  most on high-resolution screens. Render scale still applies.
- Selection highlights, labels on the map and edit handles go through the frame pass with the rest.
- Picking is by ray, so styles do not change what a click selects.
- Programs for meshes that first appear after the switch (new vehicle models, an edit's rebuild) compile at
  their first draw, as in Standard.

## Left to the builder

- Element sorting follows the capture's rules; anything unsorted draws as "other".
- Cross-fading between styles is not part of this step: the switch is a cut once the new style is ready.

## All white

- **All white** (owner, 2026-12-19; 3D labels plan v2, step 6) is a switch over every style, not a style of
  its own. It draws ground, buildings, roads, trees and water in white or very light grey, so the data
  overlays have a plain model to colour; vehicles, people and aircraft keep their colours. Each drawn style
  keeps its own light, outlines and frame: each element's base colour goes to its white tone before the
  style shades it. Standard, which has no drawn variant, draws in the white model look (`looks.white`:
  soft sun and sky shading, ambient occlusion, a light outline) while the switch is on. Road speeds,
  parking and building use turn it on while they show.
- While All white is on, every drawn style also takes the white model's light in place of its own
  shading (owner, 2026-12-19): a sky light, cooler on the faces turned from it, and a warm sun by
  each face's angle, so colours on it read alike on every face; outlines, sky, frame and night stay
  the style's. It tone-maps as the other styles do (the shoulder on the highlights), so the model
  city's filmic curve no longer flattens its white model or pales the colours on it.
- All white is always lit by the Day light with its fixed sun, in every style, whatever the time of
  day, the clock, the date or the weather (owner, 2026-12-19); rain and snow still fall.
- Standard with All white draws the model city's geometry in white (owner, 2026-12-19): its guessed
  roofs, roof props, crowns, groves, shrubs, ground cover and pitches, without rooftop signs.
- The road speeds and bus lines draw through the style rather than over it: each is a vertex-coloured
  mesh the style shades with its plain code, as the road or marking it colours. The building use
  colours the style's own buildings, with their roofs, props, balconies and doors, by a map of the
  uses from above, so each keeps the shape and detail the style gives it.
