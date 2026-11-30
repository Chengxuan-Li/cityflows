# TASK-399 — Helicopters: duplicate pads, separation from each other, sequencing with runway traffic

Status: queued 2026-11-29, starts when TASK-398 merges (same files). Owner said "Yes, start it". Owner: Codex
(gpt-6.2-sol, high). Airside; each phase merges on the gates.

## Finding (lead, 2026-11-29, from the code and archives; no run)

- **Where they fly.** Only Heathrow (one pad, `hl:34862`, 6 scheduled movements a day) and Zurich (12 mapped pads, 20 a
  day) have helicopters. London City and Boston have no pads.
- **Duplicate pad.** Zurich's `hl:24530` (way 735443253, 176 m²) and `hl:24531` (way 766771259, 44 m²) are two outlines
  of "Helipad REGA", their centres 16 cm apart. The importer makes a pad of each, and two helicopters can be given both.
- **Separation between helicopters.** A pad takes one helicopter, but `heliClear` skips every other helicopter
  (`src/sim/aircraft.ts`), and approaches and departures are not spaced. Zurich's H1 to H10 lie in a line about 28 m
  apart, 28 to 29 m beside H01/H19 and parallel to it, so paths to one pad run along the others.
- **Runway traffic.** A helicopter's flight has no runway and no crossings (`runway: -1`, `crossings: []`), so it is not
  sequenced with approaches and departures. Heathrow's pad is 288 m from 09R/27L and paths run parallel to the flow;
  Zurich's REGA pad is 171 m from the line of 14/32 and 182 m from 10/28.

## Phase 1: duplicate pads and separation between helicopters

- One pad per place: an importer rule that merges helipads whose outlines overlap into one (keep the larger outline, the
  centre of which is the pad). No OSM edit, no per-id curation. Rebuild the archives it changes; only their `helipads`
  entries may differ.
- A helicopter does not start, or come below its hover point, while another helicopter's body or low path is in its
  footprint, and successive helicopters on one approach or departure line are spaced. Give the spacing and its source
  (for example ICAO Doc 4444, Annex 14 Volume II, CAP 493); mark it as an assumption where no source gives a number.
- No two helicopters may wait for each other for ever: a test for it.

## Phase 2: sequencing with runway traffic

First report, without behaviour changes, how often a helicopter below 300 m is within a stated distance of an approach
or departure on a runway whose line it crosses or runs beside, at Heathrow and Zurich (light runs). Then one rule: such
a helicopter waits (on its pad, or holds before its final) for a gap in the runway's bookings, or is booked as a
movement of its own, whichever the evidence supports. Fixed-wing traffic keeps its priority; a helicopter's added wait
is reported. The rule has a switch. At most one variant if the first fails.

## Scope

`src/importers/osm/airport.ts`, `src/sim/aircraft.ts`, `src/sim/aircraft-motion.ts`, `src/sim/flight-operations.ts`,
`bench/airside-delay.ts`, tests, archive rebuilds and re-pins, `docs/architecture.md`. Out of scope: city traffic,
schema, gate floors, approach paths against buildings, landing on H01/H19 with a hover-taxi to the pad (report whether
it would be the better model; do not build it), helicopter counts and types.

## Gates (per phase)

- Cities byte-identical; London City and Boston airside identical (no pads).
- Heathrow peaks seeds 1 to 3, then Heathrow days seeds 1 to 3 and Zurich days seeds 1 to 3 (`--daily 730`), all with
  `--checks`: completed and landings up or equal, go-arounds not worse, zero overlaps and real runway conflicts, no new
  gridlock or stalled queue. Every scheduled helicopter that main completes is still completed; a helicopter's mean and
  worst wait are reported.
- Zero helicopter-to-helicopter body overlaps, by a check added to `bench/airside-delay.ts` (report main's count too).
- A test per rule that fails without it.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, bundled airport startup pins.

Report after Phase 1 before starting Phase 2.
