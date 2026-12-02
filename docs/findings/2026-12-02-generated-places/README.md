# Generated places (TASK-462 phases 1 to 3)

Organic grid, seed 1, read with `bench/gc-probe.ts --places` on a shared machine (import times are
indicative). Density is residents a hectare inside the rim street; jobs are 0.5 a resident. The
importer is unchanged: every number below is its own reading of the generated XML.

## Pictures (9 blocks a side, 150 a hectare)

- `generated-150-2d.png`: the whole city. Homes green, offices (the centre) violet, shops orange
  with their lots, industry and school yellow, parks dotted; the rim street closes the outer
  blocks, arterials and collectors run past it to their gateways.
- `generated-150-2d-close.png`: the office core and three shop blocks, each lot with its service
  road and aisle on a side street; kerb bays on local streets only.
- `generated-150-3d.png`, `generated-150-3d-close.png`: perimeter blocks of rectangles and Ls with
  open courtyards, flat roofs, levels as written.

## Gates

| Gate | Result |
|---|---|
| No outline over a road, another outline or water (20 seeds, 7 blocks) | 0 over lanes, sidewalks or junction surfaces, 0 overlaps on every seed. Least margins: 4.1 m from a lane edge, 1.5 m from a sidewalk edge, 3.3 m from a junction surface; outlines at least 1.5 m apart. No water yet (TASK-461 phase 4 has not landed). |
| `streetBlocks` finds the faces meant (20 seeds) | Every built block's outlines make exactly one place of its use, shaped as the generator's face (area within 3%); parks and schools make none. |
| Residents and jobs within 5% (four sizes, three densities) | Within 0.1% everywhere (table below). |
| Car exit and walk route | 0 places without a car exit, 0 without a walk route, every size and density. |
| Edge traffic share | Reported below; no bar (owner: arterials and collectors cross the edge, local streets end at the rim). |

## Residents, jobs, levels, gateway share

| Blocks (roads) | Density | Residents error | Jobs error | Mean levels homes / offices | Gateway residents / residents | Import |
|---|---|---|---|---|---|---|
| 7 (240) | 80 | -0.04% | -0.03% | 4.1 / 3.3 | 25.3% | 3.2 s |
| 7 (241) | 150 | 0.03% | -0.08% | 5.4 / 5.8 | 13.5% | 4.2 s |
| 7 (241) | 250 | 0.04% | -0.09% | 6.1 / 5.7 | 8.1% | 3.7 s |
| 16 (1,125) | 80 | -0.01% | -0.01% | 4.4 / 3.2 | 10.3% | 23.9 s |
| 16 (1,125) | 150 | 0.00% | 0.00% | 5.9 / 5.7 | 5.5% | 18.2 s |
| 16 (1,124) | 250 | 0.00% | -0.01% | 6.7 / 5.3 | 3.3% | 16.6 s |
| 20 (1,738) | 80 | 0.00% | -0.02% | 4.5 / 3.2 | 8.6% | 29.6 s |
| 20 (1,737) | 150 | 0.00% | -0.01% | 6.1 / 5.7 | 4.6% | 28.6 s |
| 20 (1,736) | 250 | 0.00% | 0.00% | 7.0 / 5.4 | 2.8% | 27.7 s |
| 26 (2,905) | 80 | -0.01% | 0.02% | 4.4 / 3.4 | 6.3% | 55.0 s |
| 26 (2,905) | 150 | 0.00% | 0.01% | 6.0 / 5.9 | 3.4% | 56.6 s |
| 26 (2,904) | 250 | 0.00% | 0.01% | 6.7 / 5.7 | 2.0% | 52.5 s |

Shops and industry are one level, schools three. Shop blocks each have one lot (4, 18, 28 and 47
lots at the four sizes, 22 spaces each, all with an aisle reached from the street).

Against the bundled German cities (TASK-462's reading): Freiburg 147 people a hectare, Munich 145,
Lübeck 161; jobs a resident 0.70, 0.83, 0.22. The generated 150 matches Freiburg and Munich in
density; 0.5 jobs a resident lies between Lübeck and the other two.

## Open points

- **Import time.** Land use makes the import 1.6 to 2.4 times longer: at 16 blocks the streets
  alone imported in 10.1 s on the same loaded machine (1.8 s at 7 blocks), with land use in 16.6
  to 23.9 s (3.2 to 4.2 s). Most of it is the importer's
  repeated `compile` and walk network over the added places, kerb bays and lots
  (`compileWalk` about 10 s of 22 s at 16 blocks in a profile). TASK-465 rule 6 (against Freiburg's
  import on the same run) has not been read here.
- **Levels above 6** at 250 a hectare (homes 6.1 to 7.0), against the owner's 3
  to 6; homes at 250 already have a second row.
- **Radial and river** (TASK-461 phase 4) are not on main yet; outlines will be checked against the
  river and on the radial plan when they land.
- Blocks beside the roundabout have no simple lot line (the ring's arc folds the inset) and so are
  never parks or schools; their outlines are placed and checked as anywhere else.
