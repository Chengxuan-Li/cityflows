# Generated-city defaults (TASK-493)

## Create city to first frame

Playwright 1.64.1, headless Chromium 156.0.8078.4, Windows 11 on an Intel Core i7-14700F. The app
was built with `npm run build -- --mode test` and served by Vite preview. Each reading used a
fresh browser context on `?city=grid5x5` and a 1440 × 1000 viewport. From **New → Generate a city…**,
only Size changed: organic grid, seed 1, river on, 150 residents per hectare, Germany, bus plan on.
The elapsed time is from the DOM click on **Create city** to the app's `cityflows:first-frame`
mark for the generated map. It includes worker generation and import plus the first map draw,
but ends before the simulation is ready to play.

| Blocks | Imported roads | Run 1 | Run 2 | Run 3 | Median |
| --- | --- | --- | --- | --- | --- |
| 15 | 992 | 10.99 s | 11.32 s | 11.68 s | 11.32 s |
| 9 | 380 | 4.20 s | — | — | — |

The 15-block median is below the 15 s gate, so the default is now 15. The maximum stays at 19
blocks. The owner confirmed the 70% bus coverage bar in TASK-463.

[Default Generate a city dialog (PNG)](dialog-default.png).

## Firefox engine reading

Ran the same four cases and `window.cityflows.generatedHashes` helper as
[`T461-engine.spec.ts`](../../../tests/e2e/T461-engine.spec.ts), once in headless Playwright Firefox
157.0 (`en-US`) and compared with Chromium 156.0.8078.4 in the same locale. XML and `City` rounded
to 0.1 mm matched in all four cases. Exact imported `City` hashes differed in all four.

| Pattern | Seed | Blocks | River | XML (both) | Exact `City`, Chromium | Exact `City`, Firefox | Rounded `City` (both) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Organic | 5 | 7 | Off | `9d00ab901c40` | `4b9ec7caeb48` | `51cfca435f6e` | `7fe57b61d5d9` |
| Radial | 1 | 7 | Off | `8bc5c29dd637` | `7c27e11714d3` | `891c27cc8756` | `4ac4f5a6d691` |
| Organic | 2 | 7 | On | `4dd460fdd52e` | `576b29a35e0c` | `6582a56d31b1` | `2ef6c2e8c273` |
| Radial | 3 | 7 | On | `6b6e862a2c1c` | `8e96cd79da49` | `b7f5bc97a6cd` | `31172740da25` |

The table shows SHA-256 prefixes. Full hashes were compared. The installed Firefox build ran
from a local copy after Windows failed to launch it from the default browser cache. No Firefox
gate or CI project was added.
