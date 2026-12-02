# TASK-466 phase 1: the synthetic airport as OSM, round trip

Read and measure only, at `96a35003`. `bench/airport-round-trip.ts` writes `syntheticAirport(1, layout)`
for both layouts as OSM XML, imports it with `importOsm`, and compares the imported `Airport` with
the builder's, element by element; then it runs an hour of flights on both.

```
node --experimental-strip-types --import ./bench/register.ts bench/airport-round-trip.ts OUTDIR
```

It writes `OUTDIR/<layout>.osm`, `differences.md` (the tables below), `summary.json` (counts,
diagnostics, the flight hour) and `airports.svg`. No file of `src` changed.

![The builder's airport and the imported one, both layouts; edges and stands coloured by code](airports.png)

## What was written

- **Graph:** every airside node as an OSM node; one way per runway (`aeroway=runway`, `ref=09/27`,
  `width=45`, `surface`), one per taxiway or taxilane ref (`aeroway=taxiway|taxilane`, `ref`,
  `width` 23 or 15, `surface`), one `aeroway=parking_position` way per lead-in (root to stop,
  `ref`, `surface`, no width).
- **Nodes:** holds as `aeroway=holding_position`, `holding_position:type=runway`, `ref`; the
  backtrack runway ends as `aeroway=turn_pad`; gates as `aeroway=gate`, `ref`.
- **Areas:** `aeroway=aerodrome` (name, boundary), `aeroway=apron` with the builder's names,
  `aeroway=turn_pad` + `area=yes` + `ref`, `aeroway=terminal` + `building=terminal`,
  `aeroway=hangar` + `building=hangar` (name, ref), `aeroway=helipad` outline with `ref`.
- **Landside:** the access loop as four `highway=service` ways (the importer refuses an extract
  without drivable roads). The place and the car park are not written.
- Coordinates at OSM precision (7 decimals); positions compared within 5 cm.

## Result

Both layouts load with no airport diagnostic. Counts are identical: parallel 34 nodes, 36 edges
(3 runway, 19 taxiway, 5 taxilane, 9 lead-in); backtrack 25 nodes, 24 edges; 9 stands, 6 gates,
holds 4 and 1, 1 helipad, 1 hangar, 1 terminal, turn pads 0 and 2, crossings 0 and 0.

Identical: every node position, every edge's ends, kind, ref, width (taxi edges), surface,
layer and stand link; the runway's ref, length (2,800.007 m), width, ends, designators,
headings and thresholds (no displacement); every hold's ref, kind, runway, side and `toward`
edge; every gate's position and terminal; every stand's kind (contact by gate ref, remote,
maintenance by the hangar), position, heading, gate and lead-in; helipad, hangar, aprons, turn
pads, terminal and aerodrome outline and name.

**Only codes differ** (and the lead-in widths, which the importer takes from the stand code):

| What | syntheticAirport() | Importer | Why (the importer's rule) | Classification |
|---|---|---|---|---|
| Runway 09/27 | E | F | `runwayWidthM` is 45 m for D, E and F; the largest is taken | Expected (1) |
| Stands 1, 2, 3 (contact) | E | D | Nose 11 m from the terminal; E needs 3.575 m (fuselage radius) + 7.5 m clearance = 11.075 m: short by 7.5 cm | Generator geometry (2) |
| Stands 4, 5, 6 (contact) | C | D | 60 m apart; D (52 m span) keeps 8 m ≥ 7.5 m | Expected (3) |
| Stand M1 (maintenance) | C | D | Clear of 4 to 6; E fails on the hangar as 1 to 3 on the terminal | Expected (3) |
| Stands R1, R2 (remote) | C | F | 90 m apart and nothing near: F (80 m span) keeps 10 m | Expected (3) |
| Taxiways A, A1 to A4, B, C | E | E | from `width=23` (without it: F) | Expected (4) |
| Taxilane T | C | C | from `width=15` (without it: F) | Expected (4) |
| Lead-in widths | 23 / 15 m | 18 / 25 m | from the stand's code | Expected (5) |

Without `width` tags every taxiway and taxilane comes out F (the start code is the runway's,
F, and every separation in the layout is wider than F's). So **C and E come out of the widths,
not out of the gaps**; the gaps only lower a code.

### Flights, 07:00 to 08:00, seed 1, the default schedule (60 movements a day)

| Layout | Airport | Landed | Departed | Completed | Mean delay | Worst delay | Wall time |
|---|---|---|---|---|---|---|---|
| parallel | builder | 3 | 4 | 7 | 195 s | 511 s | 0.26 s |
| parallel | imported | 3 | 4 | 7 | 236 s | 511 s | 0.16 s |
| backtrack | builder | 3 | 4 | 7 | 213 s | 511 s | 0.14 s |
| backtrack | imported | 3 | 4 | 7 | 253 s | 511 s | 0.11 s |

Both load and run; the same movements complete. The mean delay is 40 s higher on the imported
airports: not traced (6).

## Classification

From the airside lead's review of 2026-12-02 (of `5090e5ae`). The numbers are the ones in the
tables' Classification column. A lead-in's code row takes the class of its stand's code row.

1. **Runway E to F: expected.** `runwayWidthM` (`network/airside-codes.ts`) gives 45 m for D, E
   and F (Annex 14 since 2018: 45 m serves an outer main gear wheel span up to 15 m), so the
   width cannot say E. Note: `clearHold` and `lineUpHoldTouches` (`src/sim/aircraft.ts`, about
   lines 1335 and 1355) set holds back for the widest type of the runway's code, so an F runway
   moves its holds back for an 80 m span. Generator: accept F.
2. **Stands 1 to 3 E to D: generator geometry.** The builder's nose is 11.000 m from the
   terminal; E needs 11.075 m. The generator places the nose 11.1 m or more from the terminal.
   The fixture stays as it is in this task.
3. **Stands 4 to 6 and M1 C to D, R1 and R2 C to F: expected.** The importer takes the largest
   code that keeps the clearance; the generator places stands under 59.5 m apart for C. R1 and
   R2 at F do no harm: `standsFor` keeps only stands with a route, and the E taxiways bar an
   A380.
4. **Taxiways and taxilane: expected.** Equal with width tags, else F; the generator writes
   `width` on every taxi way.
5. **Lead-in widths: expected.**
6. **Mean delay +40 s: not traced** (by either). One hour of one seed is not a gate. Candidates:
   stands 1 to 3 at D push E types off the contact stands; the F runway moves the holds back.

## Recommendation

**OSM tags.** The importer gives the builder's airport back in everything but codes, and the
codes follow from the geometry by the same rules a real airport meets, so a generated airport
written as OSM is judged as real ones are and needs no second path into the city. The generator
then states its codes through what the importer reads: `width` on every runway and taxi way
(23 m for E, 15 m for C), stands placed so the intended code is the largest that fits (stop at
least 11.1 m from a building for E; side-by-side stands under 59.5 m apart to stay at C), and it
accepts code F for a 45 m runway. A built `Airport` gives the exact codes, but stated, not
derived: it skips the rules every imported airport meets, and the generator has to keep its
geometry and its codes consistent by hand (the fixture's stated codes already disagree with its geometry on the runway and all nine
stands).

## Not verified

- The landside: roads (the importer makes 8 directed roads and a `disconnected_component`
  diagnostic for the loop), the place and the car park; context buildings not compared.
- Road crossings: the builder has none; the crossing path is not exercised.
- Jet bridges, windsocks, approach aids: none in the builder.
- Edge geometry is compared by end nodes and length (all straight); stand headings within 0.001 rad.
- One seed and one hour; no day run.
- Annex 14 3.13.6 allows the nose-to-terminal clearance at nose-in contact stands to be reduced
  where docking guidance is provided; `standCode` applies the full 7.5 m, so real contact stands
  may be under-coded. A candidate airside rule gap, unmeasured; the airside lead will scope it.
  `standCode` is not changed here.

## Differences, one row per element and field

Generated by the bench. Kinds: runway, taxiway/taxilane, lead-in (a stand's edge), stand, gate,
holding position, helipad, hangar, apron, crossing, threshold/turn pad. Ids are the builder's.
The classification column is the airside lead's review of 2026-12-02 (see Classification).

### parallel

| Element | Id | syntheticAirport() | Importer | Field | Classification |
|---|---|---|---|---|---|
| runway | ae:19 09/27 (0.00, 0.00)–(800.0, 0.00) | E | F | code | Expected (1) |
| runway | ae:20 09/27 (800.0, 0.00)–(2000.0, 0.00) | E | F | code | Expected (1) |
| runway | ae:21 09/27 (2000.0, 0.00)–(2800.0, 0.00) | E | F | code | Expected (1) |
| lead-in | ae:54 3 (1140.0, 320.0)–(1140.0, 449.0) | 23 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:54 3 (1140.0, 320.0)–(1140.0, 449.0) | E | D | code | Generator geometry (2) |
| lead-in | ae:60 2 (1050.0, 320.0)–(1050.0, 449.0) | 23 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:60 2 (1050.0, 320.0)–(1050.0, 449.0) | E | D | code | Generator geometry (2) |
| lead-in | ae:66 1 (960.0, 320.0)–(960.0, 449.0) | 23 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:66 1 (960.0, 320.0)–(960.0, 449.0) | E | D | code | Generator geometry (2) |
| lead-in | ae:72 R2 (765.0, 320.0)–(765.0, 449.0) | 15 m | 25 m (inferred) | width | Expected (5) |
| lead-in | ae:72 R2 (765.0, 320.0)–(765.0, 449.0) | C | F | code | Expected (3) |
| lead-in | ae:77 R1 (675.0, 320.0)–(675.0, 449.0) | 15 m | 25 m (inferred) | width | Expected (5) |
| lead-in | ae:77 R1 (675.0, 320.0)–(675.0, 449.0) | C | F | code | Expected (3) |
| lead-in | ae:84 4 (1600.0, 320.0)–(1600.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:84 4 (1600.0, 320.0)–(1600.0, 449.0) | C | D | code | Expected (3) |
| lead-in | ae:90 5 (1660.0, 320.0)–(1660.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:90 5 (1660.0, 320.0)–(1660.0, 449.0) | C | D | code | Expected (3) |
| lead-in | ae:96 6 (1720.0, 320.0)–(1720.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:96 6 (1720.0, 320.0)–(1720.0, 449.0) | C | D | code | Expected (3) |
| lead-in | ae:102 M1 (2000.0, 320.0)–(2000.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:102 M1 (2000.0, 320.0)–(2000.0, 449.0) | C | D | code | Expected (3) |
| runway | rw:14 09/27 | E | F | code | Expected (1) |
| stand | st:52 3 | E | D | code | Generator geometry (2) |
| stand | st:58 2 | E | D | code | Generator geometry (2) |
| stand | st:64 1 | E | D | code | Generator geometry (2) |
| stand | st:70 R2 | C | F | code | Expected (3) |
| stand | st:75 R1 | C | F | code | Expected (3) |
| stand | st:82 4 | C | D | code | Expected (3) |
| stand | st:88 5 | C | D | code | Expected (3) |
| stand | st:94 6 | C | D | code | Expected (3) |
| stand | st:100 M1 | C | D | code | Expected (3) |

#### parallel, code differences without width tags

| Element | Id | syntheticAirport() | Importer | Field | Classification |
|---|---|---|---|---|---|
| runway | ae:19 09/27 (0.00, 0.00)–(800.0, 0.00) | E | F | code | Expected (1) |
| runway | ae:20 09/27 (800.0, 0.00)–(2000.0, 0.00) | E | F | code | Expected (1) |
| runway | ae:21 09/27 (2000.0, 0.00)–(2800.0, 0.00) | E | F | code | Expected (1) |
| taxiway/taxilane | ae:28 A (0.00, 180.0)–(510.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:29 A (510.0, 180.0)–(1400.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:30 A (1400.0, 180.0)–(2290.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:31 A (2290.0, 180.0)–(2800.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:33 A1 (0.00, 0.00)–(0.00, 100.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:34 A1 (0.00, 100.0)–(0.00, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:37 A2 (800.0, 0.00)–(638.9, 100.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:38 A2 (638.9, 100.0)–(510.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:41 A3 (2000.0, 0.00)–(2161.1, 100.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:42 A3 (2161.1, 100.0)–(2290.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:45 A4 (2800.0, 0.00)–(2800.0, 100.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:46 A4 (2800.0, 100.0)–(2800.0, 180.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:48 B (1400.0, 180.0)–(1400.0, 320.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:51 C (1400.0, 320.0)–(1140.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:54 3 (1140.0, 320.0)–(1140.0, 449.0) | E | D | code | Generator geometry (2) |
| taxiway/taxilane | ae:57 C (1140.0, 320.0)–(1050.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:60 2 (1050.0, 320.0)–(1050.0, 449.0) | E | D | code | Generator geometry (2) |
| taxiway/taxilane | ae:63 C (1050.0, 320.0)–(960.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:66 1 (960.0, 320.0)–(960.0, 449.0) | E | D | code | Generator geometry (2) |
| taxiway/taxilane | ae:69 C (960.0, 320.0)–(765.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:72 R2 (765.0, 320.0)–(765.0, 449.0) | C | F | code | Expected (3) |
| taxiway/taxilane | ae:74 C (765.0, 320.0)–(675.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:77 R1 (675.0, 320.0)–(675.0, 449.0) | C | F | code | Expected (3) |
| taxiway/taxilane | ae:79 C (675.0, 320.0)–(580.0, 320.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:81 T (1400.0, 320.0)–(1600.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:84 4 (1600.0, 320.0)–(1600.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:87 T (1600.0, 320.0)–(1660.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:90 5 (1660.0, 320.0)–(1660.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:93 T (1660.0, 320.0)–(1720.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:96 6 (1720.0, 320.0)–(1720.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:99 T (1720.0, 320.0)–(2000.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:102 M1 (2000.0, 320.0)–(2000.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:104 T (2000.0, 320.0)–(2100.0, 320.0) | C | F | code | Expected (4) |
| runway | rw:14 09/27 | E | F | code | Expected (1) |
| stand | st:52 3 | E | D | code | Generator geometry (2) |
| stand | st:58 2 | E | D | code | Generator geometry (2) |
| stand | st:64 1 | E | D | code | Generator geometry (2) |
| stand | st:70 R2 | C | F | code | Expected (3) |
| stand | st:75 R1 | C | F | code | Expected (3) |
| stand | st:82 4 | C | D | code | Expected (3) |
| stand | st:88 5 | C | D | code | Expected (3) |
| stand | st:94 6 | C | D | code | Expected (3) |
| stand | st:100 M1 | C | D | code | Expected (3) |

### backtrack

| Element | Id | syntheticAirport() | Importer | Field | Classification |
|---|---|---|---|---|---|
| runway | ae:18 09/27 (0.00, 0.00)–(1400.0, 0.00) | E | F | code | Expected (1) |
| runway | ae:19 09/27 (1400.0, 0.00)–(2800.0, 0.00) | E | F | code | Expected (1) |
| lead-in | ae:30 3 (1140.0, 320.0)–(1140.0, 449.0) | 23 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:30 3 (1140.0, 320.0)–(1140.0, 449.0) | E | D | code | Generator geometry (2) |
| lead-in | ae:36 2 (1050.0, 320.0)–(1050.0, 449.0) | 23 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:36 2 (1050.0, 320.0)–(1050.0, 449.0) | E | D | code | Generator geometry (2) |
| lead-in | ae:42 1 (960.0, 320.0)–(960.0, 449.0) | 23 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:42 1 (960.0, 320.0)–(960.0, 449.0) | E | D | code | Generator geometry (2) |
| lead-in | ae:48 R2 (765.0, 320.0)–(765.0, 449.0) | 15 m | 25 m (inferred) | width | Expected (5) |
| lead-in | ae:48 R2 (765.0, 320.0)–(765.0, 449.0) | C | F | code | Expected (3) |
| lead-in | ae:53 R1 (675.0, 320.0)–(675.0, 449.0) | 15 m | 25 m (inferred) | width | Expected (5) |
| lead-in | ae:53 R1 (675.0, 320.0)–(675.0, 449.0) | C | F | code | Expected (3) |
| lead-in | ae:60 4 (1600.0, 320.0)–(1600.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:60 4 (1600.0, 320.0)–(1600.0, 449.0) | C | D | code | Expected (3) |
| lead-in | ae:66 5 (1660.0, 320.0)–(1660.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:66 5 (1660.0, 320.0)–(1660.0, 449.0) | C | D | code | Expected (3) |
| lead-in | ae:72 6 (1720.0, 320.0)–(1720.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:72 6 (1720.0, 320.0)–(1720.0, 449.0) | C | D | code | Expected (3) |
| lead-in | ae:78 M1 (2000.0, 320.0)–(2000.0, 449.0) | 15 m | 18 m (inferred) | width | Expected (5) |
| lead-in | ae:78 M1 (2000.0, 320.0)–(2000.0, 449.0) | C | D | code | Expected (3) |
| runway | rw:14 09/27 | E | F | code | Expected (1) |
| stand | st:28 3 | E | D | code | Generator geometry (2) |
| stand | st:34 2 | E | D | code | Generator geometry (2) |
| stand | st:40 1 | E | D | code | Generator geometry (2) |
| stand | st:46 R2 | C | F | code | Expected (3) |
| stand | st:51 R1 | C | F | code | Expected (3) |
| stand | st:58 4 | C | D | code | Expected (3) |
| stand | st:64 5 | C | D | code | Expected (3) |
| stand | st:70 6 | C | D | code | Expected (3) |
| stand | st:76 M1 | C | D | code | Expected (3) |

#### backtrack, code differences without width tags

| Element | Id | syntheticAirport() | Importer | Field | Classification |
|---|---|---|---|---|---|
| runway | ae:18 09/27 (0.00, 0.00)–(1400.0, 0.00) | E | F | code | Expected (1) |
| runway | ae:19 09/27 (1400.0, 0.00)–(2800.0, 0.00) | E | F | code | Expected (1) |
| taxiway/taxilane | ae:22 B (1400.0, 0.00)–(1400.0, 100.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:23 B (1400.0, 100.0)–(1400.0, 320.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:27 C (1400.0, 320.0)–(1140.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:30 3 (1140.0, 320.0)–(1140.0, 449.0) | E | D | code | Generator geometry (2) |
| taxiway/taxilane | ae:33 C (1140.0, 320.0)–(1050.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:36 2 (1050.0, 320.0)–(1050.0, 449.0) | E | D | code | Generator geometry (2) |
| taxiway/taxilane | ae:39 C (1050.0, 320.0)–(960.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:42 1 (960.0, 320.0)–(960.0, 449.0) | E | D | code | Generator geometry (2) |
| taxiway/taxilane | ae:45 C (960.0, 320.0)–(765.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:48 R2 (765.0, 320.0)–(765.0, 449.0) | C | F | code | Expected (3) |
| taxiway/taxilane | ae:50 C (765.0, 320.0)–(675.0, 320.0) | E | F | code | Expected (4) |
| lead-in | ae:53 R1 (675.0, 320.0)–(675.0, 449.0) | C | F | code | Expected (3) |
| taxiway/taxilane | ae:55 C (675.0, 320.0)–(580.0, 320.0) | E | F | code | Expected (4) |
| taxiway/taxilane | ae:57 T (1400.0, 320.0)–(1600.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:60 4 (1600.0, 320.0)–(1600.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:63 T (1600.0, 320.0)–(1660.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:66 5 (1660.0, 320.0)–(1660.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:69 T (1660.0, 320.0)–(1720.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:72 6 (1720.0, 320.0)–(1720.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:75 T (1720.0, 320.0)–(2000.0, 320.0) | C | F | code | Expected (4) |
| lead-in | ae:78 M1 (2000.0, 320.0)–(2000.0, 449.0) | C | D | code | Expected (3) |
| taxiway/taxilane | ae:80 T (2000.0, 320.0)–(2100.0, 320.0) | C | F | code | Expected (4) |
| runway | rw:14 09/27 | E | F | code | Expected (1) |
| stand | st:28 3 | E | D | code | Generator geometry (2) |
| stand | st:34 2 | E | D | code | Generator geometry (2) |
| stand | st:40 1 | E | D | code | Generator geometry (2) |
| stand | st:46 R2 | C | F | code | Expected (3) |
| stand | st:51 R1 | C | F | code | Expected (3) |
| stand | st:58 4 | C | D | code | Expected (3) |
| stand | st:64 5 | C | D | code | Expected (3) |
| stand | st:70 6 | C | D | code | Expected (3) |
| stand | st:76 M1 | C | D | code | Expected (3) |
