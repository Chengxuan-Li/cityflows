# TASK-579: Sources beyond OSM: the contract, and a withholding test for building heights

Owner request 2026-12-21 ("Yes, start there"), after the discussion in
`docs/decisions/2026-12-21-data-sources.md`. Lead task.

## Change

- **Decision note** `docs/decisions/2026-12-21-data-sources.md`: an order of sources per attribute, with fallbacks;
  every value names its source; fallbacks measured where the best data exists and tested by withholding; dates;
  licences.
- **Contract** (`src/schema/city.ts`, `city.schema.ts`, `docs/architecture.md`):
  - `City.sources`: the sources other than the import, by key (`name`, `licence`, `attribution`, optional ISO
    `date`).
  - `sources` on a context area, on each building part, and on a point: which fields came from which source, with
    an optional confidence in [0, 1]. A field not listed is the import's.
  - The boundary rejects a feature that names a source the city lacks.
  - The project manifest's attribution lists each source's attribution after the import's and the terrain's.
  - No schema-version bump; old files omit both fields. Nothing writes them yet: the first writers are the
    LiDAR and Overture tasks.
- **Withholding test** `bench/withhold.ts`: scores today's height fallbacks against a better height withheld from
  them:
  - with a reference file (GeoJSON in lon/lat with a height property), against measured heights;
  - without one, against the buildings' own OSM `height`.

  It calibrates measured fallbacks (metres per storey at the eaves, median top by building type) on half the
  buildings and scores them on the other half.

## Tests

`tests/project/T579-sources.test.ts`:

- Sources on a building and a tree survive save and open, in ZIP and JSON.
- Their attribution is in the manifest.
- A building part naming an unknown source is rejected at its feature's path.
- A confidence over 1 and a field the feature kind does not have are rejected.

## Results (2026-12-21, corrected 2026-12-25)

The first run divided OSM `height` by `building:levels` and called the result a storey. `height` is the top of
the building with its roof, and the levels are the storeys under the roof (`roofPlan`, TASK-554), so that figure
counted the roof into the storeys (owner's correction, 2026-12-25). The test now scores a storey at the eaves,
on buildings whose eaves are known (a top and a mapped `roof:height`), and scores the 10 m default and a height
by type at the top, since the roof fits under them. "Drawn today" is the top the 3D view builds: the walls and
the mapped roof.

Median absolute error at the top, scored on the held-out half.

| City | Truth | Scored | Drawn today | With measured fallbacks | Within 3 m, today and measured |
| --- | --- | ---: | ---: | ---: | --- |
| Philadelphia | OSM `height` | 211 | 5.84 m | 3.72 m | 26% to 40% |
| Munich | OSM `height` | 25 | 8.00 m | 3.00 m | 24% to 56% |
| Lübeck | OSM `height` | 67 | 4.00 m | 2.00 m | 45% to 66% |
| York | OSM `height` | 83 | 1.00 m | 0.50 m | 98% to 92% |
| Freiburg | OSM `height` | 10 | 6.00 m | 6.00 m | 20% to 20% |

Ithaca was not run again: its reference stays on the owner's disk. Its first-run figures stand for the default
(scored at the top) and are repeated below; its levels rung (235 buildings) needs a rerun before it is used.

- **Ithaca** (first run: reference heights, 6,996 footprints, 2,986 scored) draws 7,866 of its 8,102 buildings at the default (2 have `height`, 235 have levels). The default
  10 m is 3.6 m too tall at the median.
  - Measured medians by type:
    - house 6.9 m
    - detached 6.6 m
    - untyped (`yes`) 6.0 m
    - apartments 9.7 m
    - university 14.3 m
    - static caravan 3.2 m
  - The reference is Gheospatial's `IthacaFootprintData.geojson` (`BldgHeight_M_ESL`). It stays on the owner's
    disk: its redistribution is unreviewed, and whether its height is the ridge or a mean is not documented.
- **Storey height at the eaves** is measurable in two of the bundled cities:
  - York 2.50 m (111 buildings with levels, a top and a roof height). Levels times 3 m is 1.0 m too tall at the
    median; times 2.5 m it is within 1.5 m for 98%.
  - Lübeck 3.00 m (16 buildings).
  - Philadelphia, Munich, Freiburg and Zurich Airport have at most one building with a mapped roof height: no
    storey is fitted there.
  - For comparison, the top over the levels is 3.5 m in York, 3.88 m in Philadelphia, 4.2 m in Freiburg and 5 m
    in Munich and Lübeck. These are not storey heights.
- **Caveat:** the OSM-tagged sample is small and leans to tall and landmark buildings. Freiburg's 10 decide nothing,
  and York's tail is worse with type medians. These numbers do not yet support shipping measured fallbacks for
  German or UK cities. Ithaca's do for US small towns, once the reference's terms are cleared. The LiDAR tasks give
  every city a large, unbiased sample.

Run:

```
node --experimental-strip-types --import ./bench/register.ts bench/withhold.ts munich
node --experimental-strip-types --import ./bench/register.ts bench/withhold.ts \
  <ithaca.cityflows.json> C:\github\Gheospatial\Examples\IthacaFootprintData.geojson BldgHeight_M_ESL
```

A last argument `eaves` says the reference measures the eaves and not the top (IGN's BD TOPO `hauteur`).

## Not in this task

- No renderer change: today's defaults stay until measured fallbacks are calibrated on LiDAR and cleared.
- The map's corner shows the import's attribution only. The first task that writes a source adds the sources'
  attributions there.
