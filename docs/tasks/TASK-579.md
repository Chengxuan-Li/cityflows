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

  It calibrates measured fallbacks (metres per storey, median height by building type) on half the buildings and
  scores them on the other half.

## Tests

`tests/project/T579-sources.test.ts`:

- Sources on a building and a tree survive save and open, in ZIP and JSON.
- Their attribution is in the manifest.
- A building part naming an unknown source is rejected at its feature's path.
- A confidence over 1 and a field the feature kind does not have are rejected.

## Results (2026-12-21)

Median absolute error of the height drawn today and of the same order with measured fallbacks, scored on the
held-out half.

| City | Truth | Scored | Drawn today | With measured fallbacks | Within 3 m, today and measured |
| --- | --- | ---: | ---: | ---: | --- |
| Ithaca | reference heights (6,996 footprints) | 2,986 | 3.70 m (bias +3.6 m) | 1.20 m (+0.1 m) | 37% to 88% |
| Philadelphia | OSM `height` | 211 | 5.84 m | 2.74 m | 26% to 54% |
| Munich | OSM `height` | 25 | 8.00 m | 2.00 m | 20% to 64% |
| Lübeck | OSM `height` | 67 | 4.50 m | 2.00 m | 39% to 67% |
| York | OSM `height` | 83 | 1.50 m | 0.67 m | 98% to 88% |
| Freiburg | OSM `height` | 10 | 5.50 m | 4.50 m | 20% to 20% |

- **Ithaca** draws 7,866 of its 8,102 buildings at the default (2 have `height`, 235 have levels). The default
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
- **Storey height** measures 3.5 to 5 m against `height`, not 3 m:
  - Philadelphia 3.88 m (median error of levels times a storey from 12.3 to 3.1 m)
  - York 3.67 m
  - Munich and Lübeck 5 m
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

## Not in this task

- No renderer change: today's defaults stay until measured fallbacks are calibrated on LiDAR and cleared.
- The map's corner shows the import's attribution only. The first task that writes a source adds the sources'
  attributions there.
