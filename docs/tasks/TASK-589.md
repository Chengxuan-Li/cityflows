# TASK-589: Runways and airfield lights read from far off

Round 4 of the Frankfurt A2 tiled view (lead, 2026-12-26). The owner asked: "Make runway texture and
lights visible from distance".

## Problem

Measured at FRA (pictures in `a2/r2/589/shots/before`, 1600 x 900, pitch 60, 12:00, 19:00, 22:30):

- **The runways have no paint at any distance.** The airport layer's markings lie at 0 m above sea
  level, about 100 m under FRA's paving. `buildMarkingsSteps` (render3d/markings.ts) gives the
  airside's paint the height -0.027 m and drapes it relative to the terrain (`drapeSteps(...,
  relative)`), which keeps the absolute height. On a flat place 0 m is the ground; on terrain it is
  not. The near view at 500 m shows bare grey runways.
- **The runway lights are never lit.** The layer's lights were tinted once at build time with no
  airfield state (`AirfieldLights3D.update(undefined, [])`), and `airfieldLightColors` gives every
  runway light (edge, centreline, threshold, end, approach, PAPI) colour 0 without a runway in use.
  Only the taxiway lights, stop bars and stand floodlights show.
- **The airport drops out where the coarse levels take over.** The airport layer (18 tiles, 12.8
  MB gzip, 41 MB of geometry and 1.5 M triangles at FRA) is on the ground grid, wanted only where
  the coarse quad tree gives way to the detailed levels, and its archive opens with a pack's
  detailed group. From about 12-15 km at pitch 60 (and on a low approach from 12 km) the coarse
  levels draw FRA alone: their picture holds the ground's classes, water, roads and roofs, no
  airside, so the runways are the aerodrome's grass and every light is gone.

## Change

- **The airport layer, format 3.** Its markings stand on the ground (the terrain's surface added to
  the airside's paint, as its paving is draped), and it holds no lights: they move to `airfield`.
  The stands' floodlight pools stay.
- **A new layer `airfield`** (format 1, ground grid, decision note
  `docs/decisions/2026-12-26-airfield-far.md`): an airport's runways (each end's threshold,
  designator and the runway's width, centreline and heights), its taxiways (centrelines and widths)
  and every airfield light (place, size, kind, and its colour under each runway configuration of
  the airport's day). One tile an airport, some tens of kB. Its archive opens with a pack's coarse
  levels, and the view wants its tiles at every level, so it is drawn from as far as the camera
  goes.
- **The page draws it** (`src/tiled/layers/airfield/view.ts`):
  - The runways as ribbons on the ground with their paint drawn in the shader (threshold bars,
    designators, touchdown zone and aiming point marks, side stripes, centreline dashes), the
    layout of `runwayEndPaint`. Each mark is box-filtered by the pixel's footprint, so it greys
    into the surface with distance instead of breaking up or vanishing. The ribbons fade in past
    the near view's paint and are lifted toward the camera by a share of their distance, so the
    coarse ground's heights never bury them. The taxiways likewise, without paint.
  - The lights as camera-facing points, at least 1.8 px across their radius, after dark at the
    light's level (`SceneLight.airfieldLights`, which follows the day clock since TASK-583). Their
    colours follow the airport's runway configuration at the day's time (FRA: westerly operation
    05:00 to 23:00, runway lights off in the curfew).

## Tests

`tests/tiled/T589-airfield-far.test.ts`: see the file.
