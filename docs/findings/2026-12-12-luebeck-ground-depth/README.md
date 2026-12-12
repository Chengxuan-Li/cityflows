# TASK-523: the ground's depth and the water beyond the focus (Lübeck and surroundings)

Branch `claude/luebeck-ground`, cut from `claude/luebeck-region` at `bc08484f`. The 3D ground of
`luebeck-region` had three faults: its flat layers fought for depth, the far roads hid road by road,
and the water beyond the focus was a flat patch of another colour with a straight seam at the
focus's edge.

## Measured on (2026-12-12)

RTX 5070 Laptop, Chrome through ANGLE on Direct3D 11 (headed Chromium, `--use-angle=d3d11`),
1920 x 1080, `vite build --mode test`, the machine shared with other agents. The canvas's depth
buffer is 24-bit fixed point with an 8-bit stencil (`DEPTH_BITS` 24); `EXT_clip_control` is there.

## 1. The ground layers fought for depth

The flat ground is a stack of layers millimetres apart: the ground plane at -40 mm, the basemap
tiles at -30, the context ground at -25 (transparent, no depth write, drawn after the opaque
layers), the place tints at -20, the airside at -16 to -10, the far roads at -12. With the near
plane at a tenth of the camera's distance, a 24-bit buffer resolves z² / (near · 2²⁴): from 400 m
out, 6 mm at 2 km and 4 cm at 5 km. From 3 km out (near 300 m) it is about 2 cm at 8 km.

What it looked like: in the moving pass (the bearing turned 0.05° a frame, six frames), whole
greens, water areas and place tints flipped on and off from 3 km (213,689 flickering pixels in the
Standard style's `mid` view, 154,521 in Model city). One frame from 400 m over Kücknitz drew the
whole ground washed out: the 400 km ground plane, two triangles, sat a centimetre off its height
200 km out in single precision, tilting it through the layers above it (508,025 flickering pixels).

**Reversed depth was not used.** three 0.187's `reversedDepthBuffer` evens precision out only in a
floating-point depth buffer. The Standard style draws straight to the canvas, whose buffer is fixed
point, so it gains nothing there; Model city draws into a target with a 24-bit depth-stencil texture
(style-pass.ts), equally fixed point. A float depth target for every style would cost a full-screen
copy each frame and moves the stencil the water uses.

**What was done** (`src/render3d/ground-depth.ts`): each layer below the road surfaces gets a tier
of polygon offset, lower layers further back: units two a tier (whole depth steps; ANGLE's D3D11
path rounds them to an integer depth bias), factor a quarter a tier (for the slope across a pixel
of the ground seen edge-on). Tiers: plane 7, tiles 6, context ground 5, place tints 4, apron 3,
taxiways and far roads 2, runways 1. The airside was one merged mesh; it is now one mesh a kind
(`buildAirside` returns `{ kind, geometry }[]`) so each kind keeps its tier. The drawn styles' copies
of a material follow its polygon offset (style-pass.ts). The ground plane is cut into 64 x 64 cells
of 6.25 km. Offsets cost nothing measurable.

After: the `mid` flicker fell to 30,018 pixels (Standard) and 67,372 (Model city); what remains is
sub-pixel texture shimmer on the woods and road edges, the same in the A/B with the offsets on and
off. Kücknitz from 400 m: 18,174 (Standard).

## 2. The far roads

A far road was dropped when its middle was in the focus, so a long road with its middle outside
lay over the focus's surfaces, and one with its middle inside left a gap beyond the edge. It is now
cut per fragment: the far road material discards inside the focus's box (far.ts), and lies under
the focus's road surfaces by its tier where a focus road runs on past the box.

## 3. The water beyond the focus

Before: the focus's water (water.ts, banks and the reflective surface) was built from the features
that meet the focus's box, so a body's mean width, and so its level, came from the part in the box;
where two OSM areas of a river met at the focus's edge the outline closed with a bank across the
river. Beyond the focus the water was the flat context ground's: another colour, at -25 mm.

Now:
- **The focus's water is the whole place's outline cut to the focus's box** (`clippedOutline`).
  Each body keeps its whole outline's mean width, so its level is the one the bridges
  (`waterLevels`) and the far water give it. Edges along the cut are open: no bank, not rounded.
  The drawn styles' distance-to-shore grid is cut 48 m wider, so the cut is no shore to it either.
- **The far water** (`buildFarWater`): the whole place's water, made once a city from the same
  cached outline, each body at its level, in the focus's look: the same body colour, and the
  reflective surface (`waterMaterial`) with its current and fetch, so the drawn styles colour it as
  theirs. Banks are a plain drop face from the ground to the water. Its footprint marks a new
  stencil bit (`FAR_WATER_STENCIL`), which the ground, the context ground and the tiles skip as they
  skip the focus's (`skipWater` now tests both bits). All of it is cut away inside the focus's box
  on the GPU (`setFarWaterFocus`), so the two meet at the box's edge at the same level, without a
  seam. It is about 32,000 outline points, built in typed arrays (`Floats`).

## Validation

Views at pitch 20 from 400 m (airport 500 m): centre (10.6855, 53.8665), Kücknitz (10.80, 53.915),
Moisling (10.633, 53.842), Wakenitz and harbour (10.715, 53.885), the airport apron (10.70234,
53.80442); from 3 km at pitch 45: `seam3k` (10.72, 53.885) and `mid` (the centre). Before and
after, Standard and Model city. Screenshots stay outside the repository.

Moving pass, flickering pixels (a pixel that changes and changes back in consecutive frames):

| view | Standard before | after | Model city before | after |
| --- | ---: | ---: | ---: | ---: |
| centre, 400 m | 13,688 | 12,697 | 26,887 | 25,099 |
| Kücknitz, 400 m | 508,025 | 18,174 | 171,816 | 39,144 |
| `mid`, 3 km | 213,689 | 30,018 | 154,521 | 67,372 |
| `seam3k`, 3 km | 36,408 | 44,944 | 36,860 | 38,673 |

`seam3k`'s count is the woods' texture shimmer either way (its heat map shows no shape flipping).

Cold open to 3D, `luebeck-region` (one run each, the machine shared): before, ready 164.5 s with
2,500 MB of JS heap, 3D in 36.1 s at 4,388 MB; after, ready 116.3 s at 2,501 MB, 3D in 22.6 s at
4,536 MB. No crash. The load times move with the machine's other work more than with this change.

### Frame cost

GPU time per frame (the view's timer query, median of five rounds of 240 frames, vsync off), in
ms. Two runs of each; the first after-run shared the GPU with another agent's work.

| view | preset | before | before (2nd) | after | after (2nd) |
| --- | --- | ---: | ---: | ---: | ---: |
| Standard centre | Balanced | 2.60 | (busy) | 3.03 | 2.55 |
| | High | 2.85 | (busy) | 3.51 | 3.00 |
| Standard `mid` | Balanced | 3.04 | (busy) | 3.27 | 2.70 |
| | High | 3.24 | (busy) | 3.32 | 2.93 |
| Model city centre | Balanced | 4.58 | 4.61 | 5.42 | 4.93 |
| | High | 5.43 | 5.40 | 6.09 | 5.77 |
| Model city `mid` | Balanced | 5.22 | 4.84 | 5.77 | 4.96 |
| | High | 6.26 | 5.58 | 6.52 | 5.83 |

Same page, the far water and the far roads hidden and shown in turn (six rounds of 200 frames,
Balanced): with both, 2.61 / 2.79 / 4.68 / 4.94 ms (Standard centre, Standard `mid`, Model city
centre, Model city `mid`); with neither, 2.61 / 2.69 / 4.54 / 5.11. They cost at most 0.14 ms, 3 %.

## Open

- Texture shimmer: the ground's grain atlas is sampled nearest, without mipmaps, and speckles and
  crawls on grass and woods beyond a few hundred metres; the airside's thin edge lines alias. Not
  depth; the flicker that remains in the moving pass is this.
- The far water's banks are a drop face, without the focus's walls and slopes; from beyond the
  focus's 2 km they are a pixel or two.
- The far water is built once a city: a palette change builds it again.
