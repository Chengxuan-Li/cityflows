# TASK-706: Frankfurt takes the shared schema basis (refs, seeds from refs, sources)

Round 6, batch B2 part 1 of the A2 tiled pilot (lead, 2026-12-28). Spec:
`docs/decisions/2026-12-28-shared-basis.md` (branch `task/700-shared-basis`). Decision note for the
conflicts: `docs/decisions/2026-12-28-a2-takes-refs.md`.

## Problem

- **Two lines change the same generators.** `claude/basis-base` (main `d64f124f` plus the globe
  line's TASK-579 and TASK-593) gives city features stable `ref`s, seeds every generator from
  them through `mix32` streams (`src/geo/seed.ts`) and records a source per field. Frankfurt
  (`claude/a2-round2`) has its own changes to the same files: tile-placed trees keyed by their
  index in the whole place, the tiled build steps, the far tier (`render3d/far.ts`), the tuft
  packs (`ground-cover.ts` `hash2`), the clumps view. A merge conflicts in nine files and breaks
  Frankfurt-only callers of `buildingSeed(ring)` and `buildingRingHash`.
- **Sine hashes are left.** After the merge the basis's T593 test flags the CPU sine hashes in the
  clumps layer and the season mirror.

## Change

- Merge `claude/basis-base` into the Frankfurt line; resolve each conflict so both intents hold
  (the note): tile-placed trees seeded by ref and still identical from both sides of a tile edge,
  `buildingSeed(feature)` in the far tier and the tiled builders, the tuft hash switched at bake
  and view together, the clumps layer on `mix32` streams at bake and view together.
- Frankfurt's FRA aircraft note moves to `docs/tasks/TASK-579-fra-aircraft.md`; the basis keeps
  `docs/tasks/TASK-579.md`.
- The heathrow and zurich-airport fixtures rebuilt once with both lines' changes (refs and the
  stand rules), pins moved.
- A trial: one central Frankfurt unit rebuilt with the merged code, compared layer by layer with
  the live pack, served and pictured beside live. A plan for the full A2 rebuild (outside the
  repository).

## Tests

- The basis's T593 tests (hash, refs, seeds) pass on the merged code; the tiled vegetation and
  clumps tests pin seam-exact placement across a tile edge.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, with the known failures
  of the bases only.
