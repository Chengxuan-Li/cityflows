# TASK-533 — Realistic car, van, bus and truck geometry

Status: built 2026-12-13 (Claude subagent), branch `task/533-vehicle-geometry` from main `db3b7722`; not merged (the
lead reviews). Owner request 2026-12-13: "start a new branch working on realistic cars / buses / trucks geometries".

## Finding

TASK-335 gave road vehicles six generic models of 150 to 400 triangles: an extruded side profile with a shader painting
windows and lamps. From a few metres they read as shapes, not vehicles: no separate wheels or arches, one body section
for every car, every truck a box truck and every bus the same, in every country.

## Goal

Near the camera, vehicles read as real at the class's existing length, width and height (`style.vehicleClasses`,
unchanged), country by rule, colours as today, and the default camera costs what it does on main.

## Decisions

1. **Models (all geometry is code, `vehicle-kit.ts`, `vehicle-bodies.ts`).** Bodies are lofted along the length from a
   section (sill, tumblehome, belt, glasshouse, roof crown) with plan taper at the ends, then dressed: separate tyres and
   rims (spoke windows, hub), wheel-arch liners, bumpers, door seams, mirrors, plate, head and tail lamps where TASK-163
   lights them, roof rails, glass as its own paint.

   | Model | Class | Near triangles | Mid triangles |
   |---|---|---|---|
   | sedan | car | 1,856 | 582 |
   | hatchback | car | 1,868 | 634 |
   | estate | car | 1,868 | 674 |
   | SUV | car | 1,888 | 674 |
   | pickup (tonneau-covered bed) | car | 1,720 | 586 |
   | panel van (sliding-door line on the kerb side, rear doors) | van | 1,966 | 648 |
   | truck, EU cab-over, box body | truck | 1,702 | 736 |
   | truck, EU cab-over, curtain body | truck | 1,762 | 796 |
   | truck, NA conventional (bonnet, fenders, metal bumper, roll-up door) | truck | 1,524 | 658 |
   | low-floor single-deck bus (doors on the kerb side, window band, roof pod) | bus | 2,464 | 850 |
   | double-decker | bus | 2,728 | 1,060 |

   Three axles on trucks (front and tandem duals), two on buses (rear duals), two on cars and vans.
2. **Country by rule, never per id.** `vehicleRegion(source)` reads the city's marking theme (TASK-333/334's rule:
   the theme set or the place's bounding box): `de` → `eu`, `uk` → `uk`, `us` → `na`. Per region, a body-style mix per
   class picked by the vehicle's id hash (the hash TASK-335 used), stable over time, reloads and parking:

   | Region | Cars | Trucks | Buses |
   |---|---|---|---|
   | eu | hatchback 34%, SUV 26%, sedan 20%, estate 20% | cab-over box 50%, curtain 50% | single-deck |
   | uk | hatchback 38%, SUV 32%, sedan 16%, estate 14% | as eu | double-deck 65%, single-deck 35% |
   | na | SUV 42%, sedan 30%, pickup 20%, hatchback 8% | conventional | single-deck |

   Shares are round figures for the fleets' make-up (European new-car registrations by body style, the UK's double-deck
   share of urban buses, US light-truck share), cited from memory; they are a picture rule, not data.
3. **Kerb-side parts.** Bus doors and the van's sliding door are built on both sides with a kerb tag; the shader drops the
   ones on the far side by the city's driving side (`kerbSide`), so one model serves left- and right-hand traffic.
4. **Double-deckers drawn 4.3 m tall.** The bus class is 3.2 m in `style.vehicleClasses`; a 3.2 m double-decker cannot be
   drawn. The height is the model's (`vehicleModelHeights`), applied to the near, mid and far box and the shadow box of
   that vehicle only: render only, the class size, the simulation and `src/schema` unchanged. Its extents test uses 4.3 m.
5. **Not built.**
   - Small city car: a 4.5 m class cannot hold a 3.6 m car without breaking the extents gate; left out.
   - Articulated bus: the bus class is 12 m; left out.
6. **Levels.** Near (at least 18 px/m on screen) draws the near models, the old model band (6 to 18 px/m) the mid models,
   beyond it the box, below `detailZoom` the dots, unchanged. One `InstancedMesh` per model per level (22 + box), filled
   from the existing pose loop; shadows stay the box (TASK-335's proxy). Parked cars use the same models, mix and hash.
7. **Colours and light.** Body = the vehicle's colour (and the by-class colour); glass, tyres, rims, trim, plates fixed
   paints; head, tail and amber lamps glow by TASK-163's night factor; the beams unchanged. Drawn styles keep the body
   colour (`keepsColour`), checked in Model city.

## Gates

- Tests (`tests/render/vehicle-models.test.ts`): extents within 2% at both levels (mirrors outside the width, as on a
  real vehicle), budgets (near cars, vans, trucks ≤ 2,000, buses ≤ 2,800; mid ≤ 700 / 900 / 1,100), mid under half of
  near, unit normals, stable choice and region mixes, region rule, windscreen and backlight rakes per body style, kerb
  tags, levels.
- Performance: 3D render p95 (`cityflows:render3d`, 150 frames, median of 5 interleaved rounds, both orders),
  main `db3b7722` against the branch, production builds, Chromium d3d11, 1440x900, Standard, full demand (TASK-335's
  recipe) at 07:30; tool `D:\cityflows-wt\533-shots\perf.mjs`, samples `perf.jsonl` and `perf-busy.jsonl` beside it.

  | City, camera | p95 main / branch (ms) | Draw calls | Triangles main → branch |
  |---|---|---|---|
  | Munich, default | 6.8 / 7.0 | 146 / 146 | 1,486,969 → 1,486,969 |
  | Munich, close (TASK-335's junction) | 6.6 / 6.8 | 107 / 108 | 1,529,809 → 1,540,525 |
  | Munich, street (zoom 24) | 6.8 / 6.6 | 102 / 104 | 1,523,033 → 1,527,539 |
  | Munich, busiest 30 m (37 vehicles, zoom 30) | 4.1 / 3.5 | 83 / 84 | 1,465,991 → 1,513,549 (+3.2%) |
  | Sindelfingen, default | 7.0 / 6.8 | 160 / 160 | 903,180 → 903,180 |
  | Sindelfingen, close | 5.0 / 4.9 | 59 / 58 | 944,643 → 946,163 |
  | Sindelfingen, street | 4.9 / 4.4 | 54 / 54 | 927,372 → 930,384 |
  | Sindelfingen, busiest 30 m (6 vehicles) | 2.0 / 2.0 | 62 / 62 | 945,222 → 951,174 |

  The default cameras draw the same frame (vehicles are boxes there). Close, the near models add triangles (about
  1,300 per near vehicle over TASK-335's) and one draw call per model in view; every p95 is within the round-to-round
  spread (0.5 to 1.5 ms).
- Simulation and 2D: the perf bench checks the simulation hash of main and branch at the same step (identical); the
  2D layer is not touched.
- Pictures: `D:\cityflows-wt\533-shots\before-2` (main) and `after-3` (branch), York again in `before-2y` and `after-3y`
  (the camera along the street, a bus the branch draws as a double-decker), Munich Standard day again in `before-3` and
  `after-4` after the door-mirror fix (wedge housings on arms at the beltline, lead review 2026-12-13); Munich, York, Philadelphia, Lübeck;
  Standard and Model city; day and night (Philadelphia day). Bus and truck close-ups use a picture-only demand with
  14% trucks and 14% buses (`classShares`), the same for both.

In scope: `src/render3d/vehicle-models.ts`, `vehicle-kit.ts`, `vehicle-bodies.ts` (new), `vehicle-detail.ts`,
`vehicles.ts`, `parked-cars.ts`, `scene.ts` (three lines: the region for vehicles and parked cars), tests. Also
touched: `tests/render/V103-parking.test.ts` (the model set's new constructor).

## Open

- Mid models are 580 to 1,060 triangles, about twice TASK-335's; the cost is within noise above, so they were left.
- No right-hand-drive cue in the UK (the cab interior is not modelled); the kerb-side doors follow the driving side.
- Picture-only demand: the bus and truck close-ups set `classShares` to 14% trucks and 14% buses; the default demand has no
  road buses and few trucks at 07:30 in these cities.
