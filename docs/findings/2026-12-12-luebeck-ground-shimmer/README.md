# TASK-523: ground shimmer, airside lines and the far water's banks (Lübeck and surroundings)

Branch `claude/luebeck-ground`, after `7e0f58ad` (findings `2026-12-12-luebeck-ground-depth`).
With the ground's depth fixed, what still crawled on `luebeck-region` as the camera moved was
texture and thin paint, not depth.

## 1. The ground's grain

The context ground's grains (grass, meadow, forest and pavement: white noise, 64 texels repeating
every 2.56 m, so 4 cm a texel) sat in one 320 x 64 atlas sampled nearest, without mipmaps. From
a few hundred meters a pixel spans several texels and picks one at random, so the woods and paved
squares speckled and the speckle crawled as the camera turned. The road surfaces' asphalt grain
(`surfaceTexture`, vegetation.ts, also on tram paving) was the same: 64 x 64, nearest, no mipmaps.
Grass and meadow are procedural (grass.ts) and already fade their detail by `fwidth`; the model
city's own grains (style-looks.ts) do too.

What was done:

- **A texture array** (`groundGrains`, context.ts): one 64 x 64 layer per surface, layer 0 plain.
  Each layer is mipmapped on its own and repeats on its own, so nothing bleeds between surfaces,
  with no padding or per-tile LOD clamping. The surfaces are a list (`GRAIN_SURFACES`); a surface
  added to it gets its layer and mipmaps with no other change (the `surfaceIndex` it draws with
  must be its place in the list). Shared by every ground, made once.
- **Close up as before.** Magnification stays nearest. Minification is `NearestMipmapLinear`
  (texel by texel within a level, blended between levels), and the gradients are halved
  (`textureGrad`, taken outside the surface branch), so up to two texels a pixel the grain is
  drawn exactly as before and the mipmaps take over only beyond. The atlas's 63-of-64-texel
  lookup is kept, so close up the same texels land on the same spots. Anisotropic filtering is not
  available here: three turns it off with nearest magnification.
- The asphalt texture: mipmapped, `NearestMipmapLinear`, nearest close up.
- The context ground's `uv` attribute is gone: the grain is laid by world position.

## 2. Airside lines

A taxiway's edge line is 15 cm wide; from 400 m it is a fraction of a pixel and broke into dashes
that crawled. Each airside line's vertex now carries its step across the line and its half width
(`paintLine`, markings.ts). Where the line would be narrower than 1.5 pixels (`thinPaint`), the
vertex shader widens it to 1.5 pixels and the fragment covers that much less of the pixel, by alpha
to coverage over the frame's multisampling (blending kept so the canvas's own alpha stays, as
rail-paint-cache.ts does). Wider than that, it is drawn as before. The drawn styles keep the width
and not the fade (style-pass.ts): their alpha carries the element. Road markings and draped paint
are unchanged (`paintLine` none).

## 3. The far water's banks

The far water's banks were a vertical drop of 0.3 to 2 m. The focus's banks are mostly grass
slopes `min(8, max(0.8, 0.3 W))` meters wide (W the body's mean width), reaching into the water, so
a river was up to 16 m wider on the far side of the focus's edge. The far banks are now a plain
slope as wide (capped at 0.4 W), grass at the top and wet earth at the foot, each corner's foot
stepped in along its mitered normal, no new triangles. Quay walls and beaches are not told apart
beyond the focus.

## Validation (2026-12-12)

RTX 5070 Laptop, Chrome through ANGLE on Direct3D 11, headed, 1920 x 1080, `vite build --mode
test`, `luebeck-region`, the machine shared with other agents. Before: `7e0f58ad`. Views as in the
depth findings, plus close views: the center from 80 m (pitch 12), the airport apron from 120 m
(pitch 12) and the woods east of the center (10.75, 53.875) from 60 m (pitch 25). The moving pass turns the bearing 0.05° a
frame over six frames; a flickering pixel changes and changes back.

| view | Standard before | after | Model city before | after |
| --- | ---: | ---: | ---: | ---: |
| center, 400 m | 12,697 | 11,437 | 25,099 | 25,128 |
| Kücknitz, 400 m | 18,173 | 7,098 | 39,144 | 39,182 |
| airport apron, 500 m | 8,823 | 3,243 | 25,273 | 22,546 |
| `mid`, 3 km | 30,018 | 33,029 | 66,909 | 66,912 |
| `seam3k`, 3 km | 44,944 | 22,895 | 38,673 | 38,675 |

What remains is geometry: building edges and roofs, tree crowns and far road edges (their heat
maps). The model city draws its own ground and was not crawling from the grain; its airside lines
no longer break up (its apron count falls by a tenth).

Close up: the center from 80 m changes no pixel by more than 30 (of 765); the woods from 60 m
keep their grain, texel for texel at the foot of the frame; the airport from 120 m changes only
where the thin lines are.

Cold open to 3D (one run): ready 98.0 s at 2,495 MB of JS heap, 3D in 20.0 s at 4,578 MB (before,
the same day: 94.2 s, 2,518 MB; 19.0 s, 4,584 MB). No crash.

### Frame cost

GPU time per frame (the view's timer query, median of five rounds of 240 frames, vsync off), in
ms. The machine was shared and busy: each build was timed in two runs. A third pair of runs, timed
alternately after these, read 10 to 35 ms for both builds (something else had the GPU) and is left
out.

| view | preset | before | before (2nd) | after | after (2nd) |
| --- | --- | ---: | ---: | ---: | ---: |
| Standard center | Balanced | 2.81 | 3.58 | 3.50 | 3.45 |
| | High | 2.95 | 4.12 | 3.62 | 3.67 |
| Standard `mid` | Balanced | 3.11 | 3.80 | 3.14 | 3.35 |
| | High | 3.02 | 4.16 | 3.22 | 3.40 |
| Model city center | Balanced | 4.72 | 5.01 | 4.44 | 4.48 |
| | High | 5.38 | 5.90 | 5.15 | 5.19 |
| Model city `mid` | Balanced | 5.35 | 5.40 | 6.18 | 4.99 |
| | High | 6.07 | 5.70 | 6.77 | 6.22 |

The spread between runs of one build (up to 0.8 ms) is larger than any difference between the
builds; in the second pair, timed back to back, the new build is the faster in seven of eight.
Mipmapped sampling reads less memory than nearest sampling far off, and the airside lines add no
triangles.

## Open

- The flicker that is left is geometry: building edges and roofs, tree crowns, far road edges.
  Multisampling covers edges only where the frame is multisampled; the drawn styles' frame is.
- The model city's airside lines are widened but not faded (its alpha carries the element), so
  far off they read a little heavier than in Standard.
- The far banks do not tell quay walls or beaches from grass slopes.
