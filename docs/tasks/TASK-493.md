# TASK-493 — Generated cities: default size and one Firefox reading

Owner decisions, 2026-12-05. Follows TASK-461, TASK-463, TASK-464 and the TASK-465 run report.

- Adopt 15 blocks only if the median of three Chromium runs from **Create city** to the first
  frame is at most 15 s. Use the dialog's worker path with the default organic grid, river and
  density, and read 9 blocks for comparison.
- Read the TASK-461 browser hash cases once in Firefox against Chromium, for information only.
  No repeatability guarantee for Firefox and no CI change.
- Keep the largest size at 19 blocks and record the owner's 70% bus coverage bar in TASK-463.

## Results

15 blocks (992 roads) becomes the default: 10.99, 11.32 and 11.68 s, median 11.32 s. The 9-block
baseline (380 roads) took 4.20 s. All other form defaults are unchanged.

Firefox matched Chromium's XML and 0.1 mm-rounded `City` hashes in all four cases. The exact
`City` hashes differed in all four. The 19-block maximum and 70% bus coverage bar are unchanged.

[Measurements and default-dialog screenshot](../findings/2026-12-05-gen-defaults/README.md).
Verification: `npm run check`, `npm run test:city` and `npm run test:e2e:light`, including the
TASK-461 and TASK-464 browser specs.
