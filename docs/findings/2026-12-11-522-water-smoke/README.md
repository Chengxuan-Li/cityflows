# TASK-522: water reflectivity like the reference (2026-12-11)

Owner item of 2026-12-11, on `claude/model-city-style`: "reflective water surfaces: add smoke
texture for reflectivity or resemble the living case (see ref img)". Built on `claude/water-smoke`,
cut from be6505f0. Round 2 (2026-12-11, the coordinator for the owner) follows round 1 below.

**Result.** Reflective water no longer mirrors evenly. Soft patches drift across it: calm slicks
that mirror the low sky brightly, and rippled cat's-paws that reflect duller and bluer. Reflections
of trees, walls and buildings are drawn out toward the viewer into streaks, and ripples break them
into wobbles. The low sun glitters on the ripples. This applies in Standard, Model city, diorama,
low poly and cartoon, each in its own look; Line keeps its ink. It applies with the reflected
scene off, where only the sky is mirrored, as well as with it on. Low is unchanged. See "Frame
cost" for the 10% rule.

## Round 2 (2026-12-11)

The coordinator, deciding for the owner while away, asked for four things. What was found and done:

1. **Standard's river close-up within the 10% rule at Balanced** (round 1: +17% GPU).
   - **Why the suggested fix didn't apply.** The suggestion was one streak sample at Balanced and
     three from High. But the streaks are only drawn with the reflected scene, which is off in
     every preset. At Balanced the cost was the smoke and the ripples, hashed per pixel, and on
     flowing water (every river and canal) the ripples were drawn in both of the waves' flow
     layers.
   - **Three changes, look kept:**
     - The smoke and the ripples read one baked 256 × 256 noise texture instead of hashing.
     - The ripples are drawn once, in the smoke's flow layers, which stand alone except around
       their cross-fades.
     - The waves' two flow layers (TASK-512) now stand alone except for an eighth of the cycle
       around each cross-fade, instead of being blended all the time. TASK-512's blend drew all
       four waves twice at every pixel and dulled them at mid-blend.
   - **Result:**
     - The close-up is +4.7% and +5.2% GPU in two runs at render scale 1.
     - At render scale 2 it is +0.13 ms over flat water, as the old code (+0.12 ms); round 1
       was +0.21 ms.
     - The whole place is +4% to +5%.
     - Cross-fade frames, a quarter of the time on flowing water, cost more; see "Frame cost".
2. **Standard's patches were too faint** (the canal).
   - In a cat's-paw the sky's reflection is now 0.75 as bright and comes from 0.22 higher up, the
     mirror runs 0.4 to 1.2 of itself, and the slope variance rises 0.006.
   - Far off, where Fresnel's law takes over from the raised mirror, a cat's-paw's reflectance is
     0.6 of a slick's (the reasons are under "What it changes").
   - On the canal the slicks now read as brighter patches against duller blue-grey cat's-paws.
     Near the viewer the sky overhead and the water body are of a tone, so the patches stay
     quieter there, as they do in photographs.
3. **Standard's darker region with a hard straight edge** (the canal, before and after).
   - It is the sun's shadow of a building, not the water:
     - it vanishes with shadows off;
     - of the shadow casters, the buildings alone make it;
     - it moves with the time of day, from one side of the view at 15:00 to the middle at 19:00;
     - it does not change with the shading range.
   - The water in that shadow loses its lit body colour and its glint and keeps its reflection,
     which is right. The edge is the roof line's shadow.
   - What is not right, and is outside the water: between identical runs the shadow is there in
     some shots and not in others. That points at the shadow cache (`scene.ts`, the light map
     reused while its key is unchanged) catching or missing that building. It is left as found and
     noted under "Known gaps".
4. **Model city's light diagonal bands** (the golden canal).
   - They are neither the three streak samples nor the sky's gradient. They stay with one sample
     and with the reflected scene off.
   - They are the smoke's slicks: 2.2 times longer along the wind, which there blows nearly along
     the view, and foreshortened into long bands.
   - The smoke is now 1.5 times longer along the wind, with softer edges (0.3 to 0.7). The bands
     break into patches, as the reference's do.

## The reference

The owner's picture (not copied here) is a golden-hour canal beside a quay wall, seen from low
over the water, with a row of trees and brick buildings on the far bank:

- **Smoky reflectivity.** Across the water, large soft cloud-like patches. Some mirror the warm
  evening sky brightly. Others are darker and blue-grey. The patches are stretched sideways on the
  screen and change slowly from one to the next.
- **Streaked reflections.** The trees and buildings are not mirrored crisply. Each reflection is
  a long vertical streak below its object, broken sideways by bands of ripples into a zigzag.
- **Glitter.** Fine ripple highlights catch the low sun.
- **The wall.** Just below the quay wall, its warm reflection shows softly in the water.

"The living case" is living-boston (MIT, github.com/RealMithrandir/living-boston), whose renderer
the model city already learned from. Its water shader (`web/src/engine/water.ts`) uses:

- three drifting octaves of noise for the surface slope;
- the reflection sampled three times, drawn out along the screen's vertical and shifted by the
  slope;
- lamps and lit windows stretched into broken columns after dark (the model city already has
  these);
- a broad glint plus a noise-masked sparkle;
- a very low-frequency tint on the water body.

It has no reflectivity field like the reference's. The smoke field below is this task's own.

## Method

Code: `src/render3d/water-shader.ts` (shared by every style) and `src/render3d/style-looks.ts`
(the drawn styles' water). Each rule and its reason is also in the header comments.

### The smoke field: cat's-paws and slicks

- **What it stands for.** On a lake or canal in a light wind, gusts roughen the water in patches
  ("cat's-paws"), tens of metres across, while the water between them stays calm (slicks).
  - A cat's-paw is covered in ripples. At a low view, most of its facets turn the reflected ray
    upward, so it mirrors the sky higher up: duller and bluer.
  - A slick mirrors the bright sky near the horizon.
- **The field.** Domain-warped value noise (Quilez's fbm of fbm) in the wind's frame:
  - 14 m across the wind, 1.5 times longer along it (2.2 in round 1);
  - two octaves, warped by one noise gradient;
  - mapped through a smoothstep from 0.3 to 0.7, so each patch type covers broad areas with soft
    edges between them;
  - baked once into a 256 × 256 texture that repeats every 16 noise cells, so every 224 m across
    the wind and 336 m along it (round 2; round 1 hashed it per pixel and changed its shape
    slowly, which the bake gives up: its drift carries the motion);
  - the result runs from 0 (a cat's-paw) to 1 (a slick).
- **Its drift.**
  - **With the gusts:** at 0.15 of the weather's wind speed, so 0.45 m/s on the clear day and
    1.2 m/s in rain. This is a perceptual choice: gusts travel near the wind speed, which on
    screen looks hurried.
  - **With the current, on flowing water:** in two layers of a 12 s flow-map cycle (Vlachos 2010,
    as the waves already do). The layers are unshifted, so the blend is the same field. The
    ripples ride the same layers (round 2).
  - **Cost.** Each layer stands alone except for an eighth of the cycle around each cross-fade.
    Most frames draw the field once. The weights depend only on the time, so the whole frame
    takes the same branch.
- **What it changes, in every style** (Standard's values; each drawn style has its own):
  - **Ripples.** Their slope amplitude is 0.05 in a cat's-paw against 0.014 on a slick, at 3 m/s.
    It grows with the wind, from a quarter at 0.75 m/s to double at 6 m/s.
  - **Roughness.** A cat's-paw adds 0.006 of slope variance (0.004 in round 1), of the order of
    the step between Cox and Munk's slick and clean sea surfaces at a light wind. That blurs its
    reflection and widens its glint.
  - **Reflectance.** Standard's calm-water mirror (TASK-512's 0.7 × exp(−σ²/0.03)) is taken at
    1.2 of itself on a slick and 0.4 in a cat's-paw (1.15 and 0.5 in round 1). Far off, where
    Fresnel's law gives more than the mirror, a cat's-paw's Fresnel reflectance is 0.6 of a slick's
    (round 2): its ripples turn many facets toward the viewer, where water reflects least, and hide
    others behind their crests (Smith's masking). The share is a perceptual choice.
  - **The sky's direction and brightness.** A cat's-paw mirrors the sky 0.22 higher up (added to
    the reflected ray's height; 0.12 in round 1). Its sky is also 0.75 as bright (round 2): the
    facets tilted away from the viewer turn their rays down onto the far bank and the water, which
    are darker than the sky that the sky-only reflection puts there. Where the reflected scene is
    on, it draws the bank where it has it.
  - **Rain.** Rain turns the whole surface toward a cat's-paw (the field × (1 − 0.8 × rain)).
- **A TypeScript copy** (`smokeAt`, `smokeDrift`) reads the same baked noise as the GPU does
  near by (bilinear). V522 tests it: it stays in range and repeats exactly, it is soft and longer
  along the wind, it drifts downwind, and it tiles without a seam.

### Ripples

Wind ripples 2.2 m and 0.9 m long, with crests across the wind (each 2.6 times longer than it is
wide), drifting downwind as they change. They stand in for the short wave groups that TASK-512's
four waves leave out, and they are a perceptual addition. Like the waves, a ripple shorter than
four pixels fades and its slope variance becomes roughness, and the shader skips it once it has
faded. Round 2 reads their slope from the baked texture's red and green (value noise's gradient,
as the shader's `waterNoiseGradient`, the shorter octave turned so the two do not line up), at a
mip level set by the pixel's size, and evaluates them once per pixel in the smoke's flow layers
rather than in each of the waves' two.

### Streaked reflections

- **The law.** Take r = d − 2(d·n)n. A facet tilted toward the viewer by s turns the reflected ray
  up by 2s. One tilted sideways turns it by only 2s sin(e), where e is the view's elevation over
  the water. So rough water spreads a reflection sin(e) times less across the view than along it.
  At a low view that gives long vertical streaks.
- **The tilt's shift.** TASK-512 shifted the reflected scene by the same distance on the water
  plane in both directions. Seen from a low view, that is far too little along the view. The
  shift along the view is now divided by sin(e) (clamped at 0.1).
  - Sideways, the shift is taken as equal to the shift along the view as seen on the screen,
    instead of sin(e) of it. This is a perceptual choice: by the law above, ripples would barely
    break a streak, yet the reference and photographs show strong sideways wobbles.
- **The spread.** `waterStreaks` samples the reflected scene three times along the view, at the
  shift of facets tilted 0.4σ either way. The mip level covers the remaining spread across the
  view, or at least the gap between the taps.
  - Single-sample users (low poly, cartoon) keep TASK-512's isotropic level.
- **Sky hits.** Where the reflected ray meets only sky, TASK-512 took L as the camera's distance,
  so that edges blur softly. With the streaks, that drew the scene across the whole sky. L is now
  capped at 40 m there.

### By style

- **Standard.**
  - Smoke, ripples and streaks as above.
  - The slick/cat's-paw contrast is the reflectance, Fresnel's masking share and the sky's
    direction and brightness above. The lit body colour shows through in the cat's-paws.
  - The sun's glint, TASK-512's GGX, now falls on the ripple normals, so the low sun glitters.
- **Model city** (after living-boston):
  - Its soft ripples are 1.6 times stronger in a cat's-paw and 0.7 times on a slick.
  - Its broad 21 m octave is turned down (1.3 to 0.7) and its 2.4 m octave up (0.55 to 0.9), so
    the reflections break into fine wobbles instead of large blobs.
  - Its three smear taps are replaced by the streaks.
  - Its mirror is 0.55 to 1.15 of itself by the smoke, at most 0.85.
  - A cat's-paw mirrors the sky 0.14 higher up.
  - New: a crest glitter, a sharper GGX lobe (α 0.06) where fine noise peaks in a cat's-paw. This
    follows living-boston's sparkle.
  - The night streaks of lamps and windows are unchanged.
- **Diorama:** soft streaks (its blur kept); the mirror 0.55 to 1.15 of itself; the slate body
  0.9 to 1 by the smoke, like varnish rubbed thinner in patches; cat's-paws mirror 0.1 higher.
- **Low poly:** the smoke is taken once per facet, at its centre. Slicks and cat's-paws are
  therefore runs of whole facets: a cat's-paw's facets tilt 1.5 times more, a slick's 0.6 times
  less, and the mirror runs from 0.5 to 1.2 of itself. The reflection stays one sample per facet
  normal.
- **Cartoon:** slicks are flat paler patches, the body a third of the way toward the horizon
  colour, with a hard edge anti-aliased by its screen-space width. The two-tone reflection's edges
  now wobble with the ripples.
- **Line:** unchanged (no reflective water).
- **Puddles (TASK-516)** keep their own shader and look. They are a few metres across, smaller than
  a smoke patch.

## Pictures

Not committed (comparison renders stay local). The notes describe round 2's final code. All are of Lübeck at Balanced with reduced motion,
so the waves stand still, at 1700 × 720. The bundled Munich (Donnersbergerbrücke) has no river.
Two views:

- the Trave by the Possehlstraße park, pitch 14, looking west across the river to a grassy bank
  with trees, the nearest bundled match for the reference;
- the Elbe-Lübeck canal's quay wall, pitch 12, looking east across the canal.

Each view was shot at 2026-04-15 19:00 (golden hour) and 13:00, with the reflected scene on unless
the picture is named "sky", plus a summer night at 22:30 and rain.

- **Standard, golden hour, the Trave.**
  - Before: an even blue-grey sheet. The sun's column is soft and the trees' reflections are
    soft blobs.
  - After: brighter and duller patches across the whole river. The sun's column glitters, and the
    trees' reflections are drawn down into wobbly streaks.
  - With the reflected scene off, the patches and the glitter remain.
- **Standard, golden hour, the canal.** Round 1 changed it little: the pale sky mirrored almost as
  pale as the patches. In round 2, brighter slicks and duller blue-grey cat's-paws alternate
  along the far half of the canal, and soft warm columns show under the buildings. The near half
  stays quiet. The dark patch with a straight edge in the lower half is a building's shadow, in
  the before and after pictures alike (round 2, item 3).
- **Model city, golden hour, the canal.** This is the closest to the reference.
  - Before: crisp copies of the buildings and trees, rippled into small waves.
  - After: the buildings and trees are drawn down into streaks, broken sideways into zigzags.
    The quay wall's warm reflection shows softly at its foot. Soft patches of sky lie across the
    darker water; round 1's long bands fanning toward the viewer are gone (round 2, item 4).
- **Diorama:** the slate water carries soft lighter and darker patches.
- **Low poly:** runs of flatter, paler facets beside more tilted ones; subtle.
- **Cartoon:** flat paler patches with hard edges, under the existing ripple lines.
- **Line:** unchanged.
- **Night (Model city):** the lamps' and windows' columns as before, now broken sideways by
  the ripples.
- **Rain:** the whole surface rough and dull, nearly as before, with faint patches left.

## Frame cost (the 10% rule)

Method: `bench/model-city-fx.ts` with its new water variants. Each style's reflective water is
timed against its flat water (Standard's base is its reflective water at Balanced). Standard's
variants ran on their own, and each run alternated the variant order. The setup: 3D, canvas
1920 × 1080, Chromium on the GPU (ANGLE D3D11, RTX 4070 SUPER), no vsync, reduced motion. Each
cost is the median over the rounds of each round's ratio to its flat-water twin. "Old" is the same
bench with be6505f0's `water-shader.ts` and `style-looks.ts` checked out in this tree. The figures
below are round 2's final code unless marked.

**The whole place, as the 3D view first frames it** (the rule's framing; 6 rounds of 240 frames),
reflective against flat water, GPU / frame time:

| Style | London City | Munich | Lübeck |
|---|---|---|---|
| Standard | +3.7% / +7.3% | +4.7% / +6.0% | +3.7% / +0.6% |
| Standard, round 1 | +3.4% / +7.8% | −2.8% / +9.2% | +6.6% / −4.8% |
| Standard, old code | +3.4% / +13.2% | +1.6% / +5.4% | +9.4% / +11.5% |
| Model city (AgX) | −0.4% / +2.2% | +2.1% / +5.9% | +2.0% / +1.6% |
| Model city High (AgX) | +0.9% / −0.1% | −1.0% / +8.3% | +3.4% / +3.4% |
| Diorama | +0.7% / +1.5% | +2.0% / +2.2% | +1.0% / +1.7% |
| Low poly | −0.1% / +1.8% | +1.7% / +7.1% | +2.6% / +4.2% |
| Cartoon | +4.7% / +9.7% | −1.3% / +1.8% | +3.9% / +9.0% |

At this framing the water can't be told apart from the old code's. The base frame is 0.6 to 0.8 ms
of GPU time (Standard) and about 1 ms of frame time, which the CPU bounds. Frame time moves by
±10% from run to run for every variant alike.

**A water close-up**, the worst case: the Trave view above (`--at -200,250,7,14,90`), the river
filling the lower half of the frame. Reflective against flat water, GPU / frame time:

| Style | Old code | Round 1 | Round 2 |
|---|---|---|---|
| Standard (8 rounds, two runs) | +4.5% / +17.5% | +17.2% / +7.4% | +4.7% / +3.9%, +5.2% / +5.8% |
| Model city (AgX) | +3.9% / +5.4% | +3.8% / +3.8% | +1.8% / +0.8% |
| Model city High (AgX) | +0.8% / +0.4% | +3.3% / +4.6% | +2.6% / +3.9% |
| Diorama | +4.6% / +6.9% | +3.9% / +4.9% | +3.9% / +5.2% |
| Low poly | +0.6% / +0.8% | +2.7% / +2.7% | +2.3% / +0.3% |
| Cartoon | +0.9% / +1.1% | +4.5% / +5.0% | −0.1% / −0.8% |
| Standard, reflected scene | | +21.6% / −1.4% | +13.9% / +5.4%, +4.1% / +1.9% |
| Model city, reflected scene | +4.6% / +5.9% | +4.5% / +4.2% | +3.1% / +1.6% |
| Diorama, reflected scene | +4.2% / +6.6% | +6.0% / +10.8% | +5.7% / +2.7% |
| Cartoon, reflected scene | +2.7% / +1.7% | +3.3% / +4.5% | +3.1% / +2.9% |

- **Measuring Standard's close-up.** Standard's frame there is about 0.5 to 0.6 ms of GPU time,
  and the GPU's clock state moves it by up to 0.1 ms between rounds. To measure the water's own
  cost, the view was also timed at render scale 2 (four times the pixels; temporary variants, not
  kept). GPU time over flat water, Standard, 8 rounds of 300 frames:
  - old code: +0.12 ms (+9.4%);
  - round 1, first version: +0.30 ms; as delivered: +0.21 ms (+16.5%);
  - round 2, baked noise: +0.17 ms (+13.2%); ripples in the smoke's layers: +0.17 ms (+11.3%);
    waves' layers standing alone: +0.13 ms (+9.0%), the final code.
  - Model city at render scale 2 (round 1): +4.4% (old) and +4.1% (new) of a 9 ms frame.
- **What the trims did.**
  - Round 1's first version computed the smoke field twice on every flowing water pixel, the
    flow map's two layers. The smoke was about 0.13 ms of its +0.30 at render scale 2, the
    ripples most of the rest. The streak taps and the hash cost nothing measurable: three taps
    against one, and sine against arithmetic hashes, gave the same times.
  - Round 1 gave the smoke a flow cycle of its own, in which one layer stands alone outside
    short cross-fades; round 2 baked its noise and the ripples' into a texture, drew the ripples
    in the smoke's layers, and gave the waves' layers the same plateau.
- **Reduced motion and the cross-fades.** The bench runs with reduced motion, so the time stands
  at 0, where every layer pair draws one layer. In motion, a quarter of the frames on flowing
  water draw both (each cross-fade takes an eighth of the cycle). TASK-512's code drew the waves'
  two layers in every frame.
  - To time a cross-fade frame, the layers' weights were held at a half (both layers of the
    smoke, the ripples and the waves at every pixel; a temporary edit, then restored).
  - Standard's close-up then reads +8.3% GPU / +0.4% frame at render scale 1, and +0.20 ms
    (+14.9%) at render scale 2.
  - So even those frames are within the rule at render scale 1.
- **Verdict.** Balanced is within the 10% rule in every style, at the rule's framing and at a
  river-filled close-up. Standard's close-up with the reflected scene (off in every preset)
  read +13.9% in one run and +4.1% in the other. Sources: the bench JSON files in the scratch
  folder, summarized here.

## Checks

- **Low pixel-identical.** The method: Lübeck, both views, at Low in every style, and Line at
  Balanced, on this branch and with be6505f0's two files checked out. Chromium on the GPU, dev
  server, reduced motion. All 14 pairs are identical except one pixel by one level (low poly, the
  Trave), the GPU's noise. The new code against itself is identical.
- **Places.** Places are shot at Low, and Low draws the flat water, which this task does not touch.
  Only the reflective surface's material and the drawn styles' reflective water code changed,
  so places are unaffected. Airside and traffic are untouched; no file outside `src/render3d`
  and the bench changed.
- **Tests (V522, `tests/render/V522-water-smoke.test.ts`):**
  - the smoke field stays in 0 to 1, with broad slicks, broad cat's-paws and soft ground between
    them, and repeats exactly;
  - it is soft, with patches about 14 m across, and changes more slowly along the wind than
    across it;
  - it drifts downwind at 0.15 of the wind speed, faster in rain's wind;
  - it is baked to tile without a seam, with a period over 200 m;
  - Standard's shader sets the smoke before the light and the reflection, uses it in the sky's
    reflectance and direction outside the reflected-scene branch, draws the streaks, and reads
    the smoke from the baked noise;
  - the weather's wind speed reaches the shader;
  - every drawn style with reflective water colours the smoke; low poly takes it per facet; Line
    has no water code.
  - V512's drawn-style check now accepts the streaks.
- `npm run check` (typecheck, lint, format, unit tests, build) passes.

## Known gaps

- **Contrast in Standard.** Round 2 made Standard's patches plain on the Trave and visible on the
  canal. Near the viewer, where the water mirrors the sky overhead, they stay quiet, because that
  sky and the lit water body are of a tone. The reference is still closest in Model city.
- **The sideways wobble is perceptual.** By the reflection law the ripples would move a reflection
  sideways only sin(e) as far as along the view. It is drawn as far as along the view on the
  screen, to read as the reference's zigzags.
- **The smoke's numbers are perceptual choices:** its size, stretch, contrast, drift share, the
  reflectance range, the masking share and the sky's lift and dimming. Only their direction
  (cat's-paws rougher and duller, slicks brighter) is physical.
- **The smoke repeats** every 224 m across the wind and 336 m along it, and no longer changes
  shape as it drifts (round 1 did, slowly). A long straight river seen from high up could show
  the repeat.
- **Cross-fade frames** (a quarter of the time on flowing water) cost more than the bench's
  single-layer frames: Standard's close-up +8.3% GPU against +5% (see "Frame cost").
- **A shadow that comes and goes** (Standard, the canal at golden hour): a building's shadow on the
  water appears in some runs and not in others with the same settings. It looks like the shadow
  cache (`scene.ts`), outside this task; left as found.
- **Puddles** (TASK-516) keep their own look, without the smoke.
