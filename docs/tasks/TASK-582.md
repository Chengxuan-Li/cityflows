# TASK-582: Clouds in the tiled view

Owner request (2026-12-26), Frankfurt's tiled view (`?city=a2&tiled`): make the clouds more visible and realistic.

## Problem

- **The tiled view draws no clouds.** Under cloud only the sky greys (style-pass.ts, the cover) and the light dims (weather.ts `weatherLight`). The city mode's volumetric layer (render3d/clouds.ts) is never made there.
- **The city's layer does not scale to a region.** Its coverage tiles every 12 km, its cumulus cells are 1 to 2 km, its march stops at 30 km or the haze, and it marches the whole slab at one level of detail. The tiled camera reaches 200 km out, where the pattern repeats, the cells are specks and the layer is cut off.
- **No cloud shadows** in either mode.

## Change

- **A regional cloud field** (`src/tiled/clouds.ts`): gradient noise in six octaves from 25.6 km to 800 m, domain warped, baked once on the GPU into a 2048² half-float texture over 204.8 km (100 m a texel, mipmapped), read twice: as it is, and turned and stretched 2.7 times as a slower envelope, so the field does not repeat within the region's reach and changes slowly as the two parts drift apart. A TypeScript twin of the same noise gives the field's quantiles (the threshold for each cover) and the tests.
- **The layer by weather** (`tiledLayer`): clear has a few fair-weather cumulus (1/10 of the sky, base 1,300 m, 400 m deep); partly cloudy, overcast, rain and snow take weather.ts's layers (the stratocumulus deck with breaks over the field's lowest tenth); fog is a low stratus deck over the fog (100 to 400 m) with breaks. The wind carries the field at twice the weather's surface wind (the wind at the layer's height), in simulated time, eased between the traffic's snapshots.
- **One march after the scene, in the drawn style's frame** (style-pass.ts `skyClouds`, as the plumes): at half resolution, from the frame's depth, so buildings in front cut the cloud and the march stops at the ground. Within 5 km (fading out to 8 km) it is the city's volumetric march (its shape, billows and three light samples toward the sun, render3d/clouds.ts `cloudBodyGlsl`); beyond, the same field and shape in at most 14 longer steps a ray (refined to fifths where they meet cloud) with two light samples: the far layer. The two cross-fade by distance, so there is no edge between them. Where its texels span pixels the field is read as a cubic B-spline. The march is skipped where no ray of the view can meet the layer. The frame pass composites the clouds (depth-tested only where a surface stands in front of them) and gives them the frame's own height fog at their own distance, so they meet the haze and the sky as the ground does. The colours are the city's `cloudColors`, white by day, the low sun's colour kept whole, in the model city's high dynamic range.
- **What the camera sees through** (`viewClearing`): in the layer the clouds clear past the subject; seen from far above, a deck's opacity falls to a veil (nimbostratus 0.3, stratocumulus 0.55, the fog's deck 0), so the region shows through a rainy deck.
- **Cloud shadows** (style-pass.ts `cloudShade`): every lit material of the drawn style multiplies its sunlight by the cloud's transmittance where the sun's ray through the material's point crosses the layer, from the same field and drift (shared uniforms; one program key, `-cs`). Where the weather's light already counts the clouds (all but clear) the sunlit ground takes back the share the shadows take, so the mean light stays the light model's. The Look's clouds setting turns clouds and shadows off.
- **City mode unchanged**: the city's layer keeps its shader (the body's GLSL moved into an exported string, the same text), and the style pass's hooks are off unless the tiled look sets them; the city's post shader compiles as before (the clouds' code is under `CF_SKY_CLOUDS`).
- **For the weather task**: `look.clouds.field` exposes the field's texture, uniforms and GLSL (`cloudCoverAt`), the layer and the wind aloft.

## Tests

`tests/tiled/T582-clouds.test.ts`: the field does not repeat within 100 km; each weather gives its cover, base and thickness, and the cover is the share of the field above its threshold; the wind carries the field; the near and far weights sum to one and change smoothly; the shadow factor stays in range.

## Follow-up (lead's review)

- **Cumulus that look like cumulus**: flat grey bases at one level, turreted cauliflower tops, clusters of many sizes in streets along the wind, frayed bases, stronger self-shadowing (`cumulusAt`; decisions D11, D12).
- **Decks in relief**: a lumpy, blue-grey top shaded by its troughs; from above the crests stay opaque and the troughs thin; sunlit ground in the breaks, the rest in the deck's shadow (`deckBreakGain`; D13).
- **Looking up from the street**: the camera tips to 88 degrees from the vertical close to the ground (`polarLimit` in view3d.ts; D14).
