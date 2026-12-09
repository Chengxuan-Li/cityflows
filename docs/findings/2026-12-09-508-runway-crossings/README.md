# TASK-508 — Runway intersection markings and geometry: findings

Branch `task/508-runway-crossings` from main `2d9c910d` (owner item 6, 2026-12-09). Drawing only: `src/render/airside-markings.ts`
and `src/render/airside-geometry.ts`, shared by the 2D and 3D renderers. The airside simulation, its compiled graph and
the archives are unchanged. Every image here is one file: main on the left, the branch on the right, same camera.

## Rules

1. **The longer runway is the more important one.** At an intersection the markings of the more important runway are
   displayed and the other runway's are interrupted (ICAO Annex 14 Vol I 5.2.1.4; FAA AC 150/5340-1 2.2). ICAO 5.2.1.5
   ranks runways by approach category (precision, then non-precision, then non-instrument). OSM has no tag for that
   category, and approach aids are mapped unevenly (Boston maps no PAPI or approach lights on 4R/22L, its main
   instrument runway), so the main runway is taken to be the longer one (`lengthM`). Tie-breaks: the wider runway,
   then the lower `ref` string, only so the result is deterministic. No id lists. Two runways cross where their
   pavements between their ends overlap by more than 1 m²; stopways do not count (rule 4).
2. **The more important runway's markings run through.** Its centreline, aiming point and touchdown zone marks are
   unchanged. Its side stripes stop only where the other runway's pavement continues past its edge: across the mouth
   at an X, and on one side only at a T. Side stripes "delineate the width of suitable paved area for runway
   operations" (AC 150/5340-1 2.8b); where the other runway's usable pavement continues, that edge is not the edge of
   usable pavement. ICAO 5.2.1.4 allows interrupting them or carrying them across. The stripe stops at the other
   runway's side stripe, not at its pavement edge, so the two stripes close the corner (no notch).
3. **None of the other runway's paint lies on the more important runway's pavement.**
   - Centreline dashes are interrupted (ICAO 5.2.1.4). Whole dashes are left out, never cut into slivers.
   - Side stripes stop at the more important runway's pavement edge, meeting its side stripe at the corner.
   - The aiming point marks move along the runway, up to 61 m either way, until they are clear (FAA AC 150/5340-1
     2.5b(1): a 200 ft tolerance to shift them off an intersection). Past 61 m they are left out.
   - Touchdown zone, threshold, designation and displaced-threshold marks are interrupted (ICAO 5.2.1.4). Each is left
     out whole, never cut. FAA moves a threshold that falls in an intersection by displacing it, which changes where
     aircraft land. That is a simulation change, so this task leaves it out. No bundled threshold or designation lies
     on another runway.
4. **A stopway that starts at a runway end continues the runway's path** (geometry). Before, the stopway and the
   runway were inflated separately with square ends. Their headings differ by 0.1 to 0.5 degrees, so a hairline notch
   reached into the pavement up to the end node. The notch is visible beside the 4R stopway at Boston (`bos-4R-14`).
   Runway markings outrank a stopway, so a runway's paint runs on over a stopway that crosses it (Boston 4R's stopway
   across 14/32).

Each rule is tested in `tests/render/airside-markings.test.ts` ("runway intersection paint (TASK-508)"), on a synthetic
3,000 m × 45 m runway crossed by a 2,000 m × 30 m runway at 60 degrees, as an X and as a T. On main the shorter
runway puts 562 m² of paint on the longer runway's pavement; on the branch it puts 0. The longer runway's centreline
dashes are identical with and without the crossing runway, its side stripes stop only across the other runway's mouth,
and the moved aiming point marks are present. Both tests fail on main.

**Attempts.** Rules 1, 3 and 4 held at the first attempt. Rule 2 took two:
- First, the more important runway's side stripes stopped at the other runway's pavement edge. That left an
  uncovered 1 m corner notch where the two stripes met.
- Second, they stop at the other runway's side stripe instead (`inside`).

Two drawing details. A clipped stripe is cut only on the segments that meet the other pavement, and the rest stays
the same line as on main, so kilometres of edge are drawn exactly as before. The pieces are cut at micrometre
precision, so their outer edge stays on the pavement edge rather than rounded to Clipper's default centimetres.

## Crossings in the bundled airports

London City has one runway. Heathrow's two runways are parallel. Neither has a crossing. Zurich has one crossing and
Boston six, plus 4R's stopway across 14/32. Each was shot at 160 m and 400 m in 2D, and four were shot in 3D (pitch
50 degrees).

| Crossing | More important | Result | What changed |
| --- | --- | --- | --- |
| Zurich 10/28 × 16/34 | 16/34 (3,702 m vs 2,495 m) | fixed | 10/28's touchdown pair, centreline dashes and side stripes are off 16/34. 16/34's centreline runs through, and its stripes break only across 10/28's mouth. |
| Boston 15R/33L × 09/27 | 15R/33L (3,075 vs 2,130) | fixed | 09/27's dashes and stripes are off 15R/33L, whose aiming marks stay in the crossing. |
| Boston 15R/33L × 4R/22L | 15R/33L (3,075 vs 3,056) | fixed | 4R/22L's dashes and stripes are off 15R/33L. This is the closest call: 19 m of length decides it. |
| Boston 15R/33L × 4L/22R | 15R/33L (3,075 vs 2,441) | fixed | 4L/22R's dashes and stripes are off 15R/33L. |
| Boston 09/27 × 4R/22L | 4R/22L (3,056 vs 2,130) | fixed | 09's aiming marks moved 48 m down the runway, clear of 4R/22L. 09/27's dashes and stripes are off 4R/22L. |
| Boston 4R/22L × 15L/33R | 4R/22L (3,056 vs 824) | fixed | 15L/33R's touchdown pair in the crossing is left out. Its dashes and stripes are off 4R/22L. |
| Boston 4L/22R × 15L/33R | 4L/22R (2,441 vs 824) | fixed | 33R's aiming marks moved 20 m, clear of 4L/22R. 15L/33R's dashes and stripes are off 4L/22R. |
| Boston 4R stopway × 14/32 | — (a stopway) | better | The hairline notch at 4R's end node is gone (2D and 3D). 14/32's paint is unchanged. |

![Zurich](zurich-airport-zrh-10-16-160.png)
![Zurich 3D](zurich-airport-zrh-10-16-3d.png)
![Boston 09/27 x 4R/22L](boston-logan-bos-09-4R-160.png)
![Boston 09/27 x 4R/22L 3D](boston-logan-bos-09-4R-3d.png)
![Boston 15R/33L x 09/27](boston-logan-bos-15R-09-160.png)
![Boston 15R/33L x 4R/22L](boston-logan-bos-15R-4R-160.png)
![Boston 15R/33L x 4L/22R](boston-logan-bos-15R-4L-160.png)
![Boston 4R/22L x 15L/33R](boston-logan-bos-4R-15L-160.png)
![Boston 4L/22R x 15L/33R](boston-logan-bos-4L-15L-160.png)
![Boston 4R stopway x 14/32](boston-logan-bos-4R-14-160.png)

**Damage looked for in each frame.** No new defect was found. Three things were left as they are:
- **3D z-fighting.** At pitch 50, small light-grey wedges of taxiway surface show through the runway in Zurich's and
  Boston's 3D frames, on main as on the branch. They move with the runway's triangulation and are as many as before.
  This is not changed here: the surface heights are in `src/render3d/geometry.ts`.
- **Antialiasing fringe.** Where a stripe piece now ends at the crossing, the 2D pavement's antialiasing shows in
  single pixels along its outer edge. It is visible only when zoomed in pixel by pixel.
- **Boston 14/32's aiming marks.** In the `bos-4R-14` frame they sit up to 2 m off the bent centreline: the south bar
  reaches the side stripe. Main has the same. End marks follow the end's heading, not the centreline's bends, so this
  task does not change it.

## Places lists

The 12-05 and 12-06 `places.json` lists (`recheck`, `screen`, `new`) give 345 distinct airport places (London City 65,
Heathrow 110, Zurich 85, Boston 85). All 345 were shot on main and on the branch with `bench/geometry-shots.ts`, and
all 345 are pixel-identical: fixed 0, better 0, unchanged 345, worse 0. None lies within a frame of a runway crossing.
The nearest are:
- Boston `x01`: 128 m from the 4R/22L × 15L/33R crossing, in a 60 m frame.
- Zurich `s23`: 215 m from the Zurich crossing.

None lies within a frame of a stopway joint either. The nearest is Boston `x01` at 133 m. The other six bundled places
have no airport, so this code does not run there.

## Airside identical

`bench/airside-delay.ts --checks --vehicles` was run for LCY d1, ZRH d1 (`--daily 730`), LHR p1 (`--from 6 --to 8`)
and BOS d1, as in `D:/cityflows-wt/330-pilot/R/roads1204m/run.sh`. Against the 984ebfb8 references in that folder,
every JSON field and every log line is identical except `wallS`. The simulation imports nothing from `src/render`. No
archive was rebuilt.
