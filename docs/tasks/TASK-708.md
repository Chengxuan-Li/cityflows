# TASK-708: Lattice points hashed by their cells, so ground cover and crops hold still

Round 6 (lead, 2026-12-28), a main task on the shared basis (`docs/decisions/2026-12-28-shared-basis.md`).
Found by TASK-706 when Frankfurt took the refs and seeds work (TASK-593).

## Problem

TASK-593 replaced the sine hashes by `latticeUnit`, which hashes a float's exact bits. Grids that
walk by a running sum (`gx += step`) from a start that depends on the focus reach each corner a
rounding apart from one build to the next, so every point drew a new jitter: the open ground's
tufts moved at every rebuild round a new focus (4,159 of 4,159 in the new test), and crop plants
along a row moved whenever the crops were grown round a moved target (0 of 11,215 kept their place).
The sine hash had hidden both.

## Change

- `render3d/ground-cover.ts`: `latticePoint(k, m, step, salt)` hashes a cell by its indices; the
  area tufts, the shrubs and the open ground's tufts walk cells by index.
- `render3d/crops.ts`: a plant's place along its row is a product of its index (cherry-picked from
  TASK-706, 9e1922d4).
- Tests: tufts on open ground keep their places between two foci; crop plants keep theirs.

Tufts and shrubs sit at other jitters than before on main's city view (a one-time change; the
fixtures do not store them).
