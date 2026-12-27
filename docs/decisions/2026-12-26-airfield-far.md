# 2026-12-26: The airfield layer, drawn at every level (TASK-589)

Status: adopted for the Frankfurt A2 tiled pilot, round 4. Additive: a new layer, a new optional
field on `LayerViewModule`, and the airport layer's format 3.

## Context

The owner asked for the runways and their lights to read from far off. At FRA they did not read
from anywhere: the airport layer's paint lay at sea level under the paving (a bug of the airside's
paint on terrain), its runway lights were stored unlit (tinted once with no runway in use), and the
whole layer (18 tiles, 12.8 MB gzip, 41 MB of geometry at FRA) is wanted only where the detailed
levels show and opens with a pack's detailed group. From some 12-15 km the coarse levels draw the
airport as its grass.

The coarse levels cannot carry it: their picture is painted by the join from the packs' ground
classes, water, roads and roofs, and a change there means a new join, not one unit. Loading the
airport layer from far would cost its 12.8 MB and its apron's thousand meshes for a few lines.

## Decision

- **A new layer `airfield`** (`src/tiled/layers/airfield`, format 1, ground grid). What an airport
  needs to read from far: each runway (its centreline sampled every 50 m with the ground's height,
  its width, its ends' designators and thresholds), each taxiway (centreline and width), and every
  airfield light (place, glow size, kind and its colour under each runway configuration of the
  airport's day). `tile.ts` gives the layout. A place's airfield is cut into cells of 4 by 4 ground
  tiles (z12 on the global grid), each piece in the cell of its middle and held by the ground tile
  at the cell's corner, so an airport across two shards is cut once and never drawn twice.
- **The lights' colours follow the day.** The builder runs the sim's runway timeline
  (`runwayConfigurationChanges`, the airport's own table or its code's, else the configurations
  derived from its runways, at the sim's prevailing wind) and stores each light's colour in every
  configuration used, then `closed`. The page takes the slot of the day's time. FRA: westerly
  operation 05:00 to 23:00, runway lights off in the curfew; taxiway lights, stop bars and
  floodlights on whenever the light says night.
- **It opens with the coarse levels.** `archiveGroup` puts `airfield` with `coarse`, so a pack's
  coarse opening bundle holds it and the page knows an airport's tiles wherever the coarse levels
  reach. `LayerViewModule.everyLevel` (new, optional) makes the view want and show such a layer's
  tiles at every level, in view or not, and first in the ground budget.
- **The page draws it** as ribbons with the runway paint in the shader (box-filtered marks, the
  layout of `runwayEndPaint`), taxiway ribbons and camera-facing light glows of at least 1.8 px.
  The ribbons fade in from 600 to 1,000 m, where the airport layer's own paint has gone; every
  piece is lifted toward the camera by 0.0008 of its distance.
- **The airport layer, format 3** (`airport@3` in the build cache): its paint is raised onto the
  terrain's surface, and it no longer holds the lights (the instance set `halos`); the floodlight
  pools stay. A page reading a format 2 tile still draws its halos as before.

## Costs (FRA)

- **airfield:** 4 tiles, 203 kB gzip in the pack's coarse group. In the page: 1.8 MB of geometry,
  19 k triangles and 10.5 k light instances. One draw call each for the runways, the taxiways and
  the lights of a tile that has them: 9 at night, 6 by day.
- **airport@3:** 16 tiles, 13.2 MB gzip, against 18 tiles and 12.85 MB before. The draped paint
  gzips less well, and the two tiles that held only lights are gone.
- **Frame times** at far poses were not slower, measured back to back against the base
  (TASK-589.md).

## Left open

- The lights follow the sim's timeline at the prevailing wind, not the replayed day's runway
  changes, and no stop bar is ever cleared. The airport's replay (layers/aircraft) could give the
  ends in use hour by hour.
- The same paint bug (airside paint at sea level on terrain) is in the city's 3D view
  (render3d/markings.ts `buildMarkingsSteps`). TASK-589 fixed it in the tiled builder only; the
  shared fix is to give the airside's paint the terrain's surface as its height there.
- Other airports of the region (Egelsbach, Mainz-Finthen, ...) get the layer when their units'
  `airport` and `airfield` layers are built.
- No approach strobes.
