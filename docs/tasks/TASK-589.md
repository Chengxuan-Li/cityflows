# TASK-589: Runways and airfield lights read from far off

Round 4 of the Frankfurt A2 tiled view (lead, 2026-12-26). The owner asked: "Make runway texture and
lights visible from distance".

## Problem

Measured at FRA, 1600 x 900, at 12:00, 19:00 and 22:30 (pictures in `a2/r2/589/shots/before`,
side by side with the new ones in `a2/r2/589/shots/compare-<time>.png`):

- **The runways had no paint at any distance.** The airport layer's markings lay at about 0 m above
  sea level, 104 m (median) under FRA's paving. `buildMarkingsSteps` (render3d/markings.ts) gives
  the airside's paint the height -0.027 m and drapes it relative to the terrain
  (`drapeSteps(..., relative)`), which keeps the absolute height. On a flat place 0 m is the
  ground; on terrain it is not. At 500 m the runways were bare grey.
- **The runway lights were never lit.** The layer's lights were tinted once at build time with no
  airfield state (`AirfieldLights3D.update(undefined, [])`). Without a runway in use,
  `airfieldLightColors` gives every runway light colour 0: edge, centreline, threshold, end,
  approach and PAPI. Only the taxiway lights, stop bars and stand floodlights showed.
- **The airport dropped out where the coarse levels take over.** The airport layer is on the
  ground grid: 18 tiles, 12.8 MB gzip, 41 MB of geometry and 1.5 M triangles at FRA. Its tiles are
  wanted only where the coarse quad tree gives way to the detailed levels, and its archive opens
  with a pack's detailed group. At pitch 60 all 15 of FRA's paved tiles showed at 10 km, 9 of them
  (the near half) from 12 to 16 km, and none at 20 or 40 km. On a low approach to 25C none showed
  from 12 km. The coarse levels' picture holds the ground's classes, water, roads and roofs but no
  airside, so the runways became the aerodrome's grass and every light went out.

## Change

- **The airport layer, format 3** (`airport@3`). Its paint is raised by the terrain's surface under
  each vertex (`liftOntoGround` in transit/prepare.ts), so it lies 8 mm over the runways as the
  paving is draped. The layer holds no lights now; they move to `airfield`. The stands' floodlight
  pools stay. A format 2 tile still draws its halos as before.
- **A new layer `airfield`** (format 1, ground grid; decision note
  `docs/decisions/2026-12-26-airfield-far.md`). It holds an airport's runways, its taxiways and
  every airfield light:
  - runways: each centreline sampled every 50 m with the ground's height, the width, and each end's
    designator and threshold;
  - taxiways: centrelines and widths;
  - lights: place, glow size, kind, and colour under each runway configuration of the airport's
    day. The configurations are the sim's timeline at its prevailing wind. FRA has westerly
    operation from 05:00 to 23:00 and is closed in the curfew.

  A place's airfield is cut into cells of 4 by 4 ground tiles. Each piece goes to the cell of its
  middle, and the ground tile at the cell's corner holds the cell. FRA has 4 tiles, 203 kB in all.
  `archiveGroup` opens the archive with a pack's coarse levels. `LayerViewModule.everyLevel` (new,
  optional) makes the view want and show its tiles at every level, in view or not, first in the
  ground budget.
- **The page draws it** (`src/tiled/layers/airfield/view.ts`):
  - **Runways** are ribbons with their paint drawn in the shader, in the layout of
    `runwayEndPaint`: threshold bars, designators (the airside lettering's strokes in a mipmapped
    atlas), aiming point and touchdown zone marks, side stripes and centreline dashes. Each mark is
    box-filtered over the pixel's footprint along and across the runway, and made brighter with
    distance, up to four times its share of the pixel. Far off, the threshold blocks and edges stay
    light marks on the grey strip instead of breaking up or vanishing.
  - **Taxiways** are ribbons without paint.
  - **Fade-in and lift.** The ribbons fade in by a screen door from 600 to 1,000 m, where the near
    view's 15-45 cm lines are gone. Every piece is lifted toward the camera by 0.0008 of its
    distance, so the coarse ground's heights (cells of 150 to 600 m) do not bury it. The ribbons
    have vertex colours like the paving, so the drawn styles read them as airside.
  - **Lights** are camera-facing glows, at least 1.8 px in radius. They come on after dark at the
    light's level (`SceneLight.airfieldLights`, which follows the day clock since TASK-583) and are
    off by day. Their colours come from the configuration in use at the day's time.

## Results

Pictures before and after: `a2/r2/589/shots/{before,after}/<pose>-<time>.png`. Poses: d05 and d1
(500 m and 1 km), d2, t3 (3 km, pitch 25, from the east), d5, t6 (6 km, pitch 30), d10, d20, d40 (pitch
60), app4 and app12 (on the 25C approach at pitch 10).

- **Near (500 m to 2 km):** the runways and taxiways have their paint: designators, threshold bars,
  touchdown zone, centreline, the taxiways' yellow lines and hold markings. At night there are edge
  and centreline lights, green thresholds, approach lights, PAPI and red end lights.
- **3 to 10 km:** the threshold bars, touchdown zone marks and centreline read as light marks, and
  the side stripes as faint lines.
- **20 and 40 km by day:** the runway and taxiway network is a grey pattern over the aerodrome's
  grass, with light dots at the thresholds. It is faint at 40 km and in the haze of a low view
  from 12 km.
- **20 and 40 km at dusk and night:** the runways and taxiways are lines of light (white runways,
  green and blue taxiways, red stop bars). Before, nothing showed there.
- **Cost at FRA:**
  - airfield: 203 kB gzip, 1.8 MB of geometry, 19 k triangles and 10.5 k light instances;
  - 9 draw calls at night, 6 by day;
  - airport@3: 16 tiles, 13.2 MB gzip, against 12.85 MB before (draped paint gzips less well).
- **Frame times**, back to back at 22:30 with the frame cap off, 4 rounds alternating base and new:

  | Pose  | Base: draw calls | New: draw calls | Base: rAF interval median, ms | New: rAF interval median, ms |
  | ----- | ---------------- | --------------- | ----------------------------- | ---------------------------- |
  | d10   | 509              | 504             | 16.0-16.9                     | 16.0-17.0                    |
  | d20   | 96               | 105             | 14.9-16.0                     | 8.7-9.3                      |
  | d40   | 104              | 113             | 15.6-17.1                     | 9.7-10.1                     |
  | app12 | 398              | 407             | 15.4-16.2                     | 14.9-16.4                    |

  The page's CPU time per frame was not slower either (median 9.3-10.4 ms against 9.3-10.4 ms at d10
  and app12). It was lower at d20 and d40, for a reason not isolated: the new page on the base data
  measured in between. The longest frame was 45.9 ms (new, d20), under the 50 ms rule.

## Tests

`tests/tiled/T589-airfield-far.test.ts`:

- `airfield` opens with the coarse levels, and the other groups are unchanged. Its view is the one
  view wanted at every level.
- An airport with its own table (westerly 05:00 to 23:00, closed after): the slots are `west` and
  `closed`, the timeline gives each time of day its slot across midnight, and the runway lights
  are lit in one slot and dark in the other. An airport without a table takes the configuration the
  prevailing wind picks (27 on the synthetic airport): green thresholds at 27's end only.
- A tile keeps a colour per slot, and the page takes the slot in use, converted to linear.
- Designators become glyphs. The runway ribbon carries its stations and its offsets right of the
  way to `ends[1]`. The ribbons face up, and taxiways read back from a tile's sets.
- The airport layer's paint is raised by the terrain's surface.

## Left open

- The lights follow the sim's timeline at the prevailing wind, not the replayed day's runway
  changes, and no stop bar is ever cleared.
- The same paint bug is in the city's 3D view (render3d/markings.ts), which this task does not
  change.
- Only FRA's unit was rebuilt. The region's other airports get the layer when their units'
  `airport` and `airfield` layers are built.
