# TASK-569: Junction clusters in the fingerprint

Round 2 of the Generation lab. TASK-567 found that the fingerprint (TASK-562) counted every OSM
node where three or more block streets meet. OSM maps many real crossings as several such nodes:

- dual carriageways and ramblas, drawn as two one-way ways;
- side roads, such as the Gran Via's `(lateral mar)` and `(lateral muntanya)`;
- offset crossings;
- slip roads.

This inflated the references' junction density. The gate then made generated towns over-build
junctions; for example, the Eixample preset needed a passatge share of 0.45, where the real
share is 0.14.

## Rule (`src/importers/reference/fingerprint.ts`, `junctionMix` and `junctionsOf`)

The same rules read the references and the generated towns.

- **Links.** A link (`*_link`, a slip road or ramp) is left out of the junction count. It is a
  turning lane of a junction, and each slip road added two junction nodes to its crossing.
- **Streets.** A street is a way's name (or ref), less a bracketed part. An unnamed way is a
  street of its own.
- **Merging.** Two junction nodes within 30 m of each other are one junction when:
  - both have two streets or more, and
  - the streets at one are among the streets at the other.

  This covers the carriageways of a street crossed by another, and the two sides of an offset
  crossing. Junctions of different streets stay apart even a few metres apart, as in a medieval
  lane or an unnamed Japanese block.
- **One-street nodes.** Some junction nodes have only one street, such as a dual carriageway
  parting or a square's ways meeting. Within 30 m of a junction node of that street and others,
  such a node is part of that junction. Elsewhere it is a junction of its own degree.
- **Degree.** A merged junction is counted at the centre of its nodes. Its degree is the number of
  arms that leave it:
  - legs are followed through plain nodes to 30 m from the centre;
  - legs of one street within 60°, or of any streets within 20°, are one arm.

  A group with fewer than three arms is not a junction. An example is a median opening between
  two carriageways.
- **Shares.** The four-way and dead-end shares use these junctions.
- **Version.** The fingerprint is now version 3. `fixtures/reference/fingerprints.json` and
  `targets.json` were re-measured with `dev/reference/measure.ts`.

### Choosing the distance

Densities below are junctions per km² for 0 / 15 / 20 / 30 / 40 m. The first column (0 m) is the
old count, before the link rule.

| Reference | 0 m | 15 m | 20 m | 30 m | 40 m |
| --------- | --: | ---: | ---: | ---: | ---: |
| Sant Antoni | 128 | 127 | 119 | 95 | 92 |
| Poblenou | 158 | 141 | 124 | 124 | 119 |
| Regensburg | 281 | 264 | 259 | 248 | 239 |
| Siena | 471 | 449 | 432 | 423 | 423 |
| Tokyo | 215 | 207 | 207 | 207 | 207 |
| Kyoto | 84 | 80 | 76 | 72 | 72 |

The distance is 30 m:

- The Gran Via's side roads lie 20-30 m from its main carriageways, so 20 m leaves most of them
  apart.
- 40 m adds little.

### What merges

Merging nodes by distance alone at 30 m (Sant Antoni 128 → 91, Poblenou 158 → 108) also joins
separate junctions. At 15 m it already takes Regensburg from 281 to 228 and Siena from 471 to 368,
mostly lanes meeting one street a few metres apart. The street rule keeps those apart.

What still merges at 30 m:

- **Regensburg and Siena:**
  - two two-node crossings each;
  - single-street nodes next to a junction of the same street. Most are squares: Haidplatz,
    Neupfarrplatz and Domplatz in Regensburg, Piazza del Mercato in Siena.
  - **Limit:** a street that forks into two branches of the same name within 30 m of its own
    junction loses the fork. These are about ten nodes in Regensburg.
- **Kyoto:** Horikawa-dōri's carriageways at three crossings.
- **Tokyo:** Ōme-kaidō's carriageways at two crossings.
- **Poblenou:** the Rambla del Poblenou's crossovers. What stays apart is the offset junctions of
  Pere IV, a diagonal, and the passatges along Bilbao, 15-24 m apart.
- **Punggol and Sengkang:** each avenue crossing (four nodes and eight slip-road nodes) is now one
  junction. Punggol's study square has only avenues among its block streets, so it falls from 97
  to 11 per km². This is the rule working, not streets missed: of the 62 old junction nodes, 38
  were slip-road ends and the rest belong to the four-node avenue crossings, while the estate's
  access roads are `highway=service` (2.4 km/km²) and footways (17 km/km²), which no fingerprint
  version has counted as block streets (counted with the service roads, Punggol would read 45).

Maps are in `D:/cityflows-wt/569-shots`. Black rings are the old junction nodes, blue dots
single-node junctions, and red dots merged junctions.

### References, before → after

| Reference | junctions/km² | four-way share | dead-end share |
| --------- | ------------: | -------------: | -------------: |
| regensburg-altstadt | 281.03 → 247.64 | 0.10 → 0.11 | 0.15 → 0.17 |
| siena-centro | 470.84 → 423.48 | 0.17 → 0.17 | 0.18 → 0.20 |
| portland-pearl | 197.42 → 175.18 | 0.77 → 0.90 | 0.05 → 0.06 |
| manhattan-uws | 77.9 → 58.43 | 0.89 → 0.86 | 0 → 0 |
| philadelphia-point-breeze | 206.2 → 203.42 | 0.51 → 0.55 | 0 → 0 |
| barcelona-sant-antoni | 128.21 → 95.37 | 0.52 → 0.54 | 0.16 → 0.21 |
| moscow-cheryomushki | 43.82 → 25.04 | 0.32 → 0.44 | 0 → 0 |
| barcelona-poblenou | 157.97 → 123.56 | 0.31 → 0.39 | 0.24 → 0.29 |
| paris-8e | 139.06 → 122.37 | 0.24 → 0.20 | 0 → 0 |
| paris-17e | 136.3 → 116.83 | 0.24 → 0.26 | 0.02 → 0.02 |
| leeds-harehills | 191.81 → 179.82 | 0.27 → 0.27 | 0.23 → 0.24 |
| london-walthamstow | 127.9 → 111.91 | 0.09 → 0.11 | 0.14 → 0.15 |
| london-thamesmead | 110.36 → 75.62 | 0.02 → 0 | 0.38 → 0.47 |
| london-aylesbury | 110.33 → 81.72 | 0.09 → 0.05 | 0.26 → 0.32 |
| plano-subdivision | 42 → 42 | 0.21 → 0.21 | 0.22 → 0.22 |
| plano-west | 55.02 → 34.01 | 0.35 → 0.26 | 0.17 → 0.24 |
| singapore-punggol | 97.08 → 10.96 | 0.32 → 0.57 | 0 → 0 |
| singapore-sengkang | 126.83 → 40.71 | 0.30 → 0.31 | 0 → 0 |
| tokyo-suginami | 215.24 → 207.27 | 0.13 → 0.10 | 0.17 → 0.17 |
| kyoto-nishijin | 83.92 → 71.93 | 0.48 → 0.39 | 0.05 → 0.05 |

### Generated towns

Generated streets carry names, so the rule reads them too. Only gated changes: 87.5 → 45.3
junctions per km² at seeds 1 and 2. Its spines are dual carriageways with median openings about
200 m apart. Each opening had counted as two three-way junctions, and each crossing as two to four
junctions.

The other eight morphologies have no dual carriageways, and their junction counts are unchanged.

## Gate, all nine morphologies at seeds 1 and 2

`dev/reference/gate.ts`, main `ab0af029` before, this branch after.

| Morphology | before (seed 1, seed 2) | after (seed 1, seed 2) |
| ---------- | ----------------------- | ---------------------- |
| medieval | 20/21, 20/21 PASS | 20/21, 20/21 PASS |
| grid | 21/21, 21/21 PASS | 21/21, 21/21 PASS |
| superblock | 19/21, 20/21 PASS | 19/21, 19/21 PASS |
| haussmann | 20/21, 18/21 PASS | 20/21, 19/21 PASS |
| uk-terrace | 20/20, 19/20 PASS | 20/20, 19/20 PASS |
| uk-postwar | 19/20, 19/20 PASS | 19/20, 19/20 PASS |
| sprawl | 17/19, 17/19 PASS | **16/19, 16/19 FAIL** |
| gated | 18/21, 18/21 PASS | 18/21, 18/21 PASS |
| japanese | 20/20, 20/20 PASS | 20/20, 20/20 PASS |

**Sprawl** drops below the gate only because of this change. Its rules were not recalibrated (566
owns sprawl), and `tests/citygen/T564-calibration.test.ts` (sprawl, seed 1) fails on this branch
alone. With 566's branch (PR 180) merged in, sprawl passes at 18/19 on both seeds (only the
four-way share, 0.415, is out) and medieval at 21/21 and 20/21. The generated town is unchanged at 37 and 38 junctions per km². The target ranges
moved:

- **Four-way share.** Plano West's dual-carriageway crossings and slip roads had counted as
  several four-way nodes; its four-way share fell from 0.35 to 0.26. The sprawl range is now
  [0.11, 0.36], was [0.11, 0.45]. The town reads 0.405 and 0.474, so seed 1 now fails it. Seed 2
  failed it before too.
- **Dead-end share.** The lower bound rose from 0.067 to 0.122. Seed 2 reads 0.095, so it now
  fails this measure.

At the first run, before the link rule, **gated** also failed (16/21, core junctions 45.3 against
[51.4, 121.4]). Slip roads made up most of Punggol's and Sengkang's junction nodes (Punggol 38 of
62). With them left out, gated's range is [8.8, 50.9], and it passes as before.

## Gate on main with 178, 180 and 182 (final)

Main merged after PRs 178 (567), 180 (566) and 182 (568); `fingerprints.json` and `targets.json`
re-measured with the v3 rule, keeping 568's `japanese/kyoto-machiya` target key (Leeds
back-to-back shares `uk-terrace`'s, as 568 left it). Presets are gated against their own targets
where they have them.

| Run | seed 1 | seed 2 |
| --- | ------ | ------ |
| medieval | 21/21 PASS | 20/21 PASS |
| grid | 21/21 PASS | 21/21 PASS |
| superblock | 19/21 PASS | 19/21 PASS |
| haussmann | 20/21 PASS | 20/21 PASS |
| uk-terrace | 20/20 PASS | 19/20 PASS |
| uk-postwar | 19/20 PASS | 19/20 PASS |
| sprawl | 18/19 PASS | 18/19 PASS |
| gated | 19/21 PASS | 18/21 PASS |
| japanese | 18/19 PASS | 18/19 PASS |
| japanese: Tokyo residential | 18/19 PASS | 18/19 PASS |
| japanese: Kyoto machiya | 18/20 PASS | 18/20 PASS |
| uk-terrace: Leeds back-to-back | 18/20 PASS | 19/20 PASS |
| superblock: Microdistrict | 19/21 PASS | 19/21 PASS |
| grid: Eixample (Barcelona targets) | 19/21 PASS | 19/21 PASS |

### Generators moved for v3 (lead's decision: the counts stand, the generators move)

- **haussmann** (`haussmann.ts` defaults): seed 1 read 161.1 junctions a km² against [93.5, 153.0]
  (Paris 8e and 17e now 122 and 117). Connectors 0.7 → 0.5 and irregularity 0.5 → 0.6: 141.7 and
  133.3 at seeds 1 and 2; orientation order 0.62 at seed 1 (in range; seed 2 0.75 out, as it was
  before); block area in range. Seeds 3 and 4 (not gated): 150 PASS and 136 (18/21, FAIL; it
  passed before).
- **Kyoto machiya** (`japanese.ts`, `KYOTO_LONG_BLOCKS`): seed 1 read 104 against [57.5, 89.9]
  (Nishijin 72). A quarter of the Kyoto grid's cross-street segments are left out (their own
  random stream), so blocks along a row run on twice as long now and then, as Nishijin's do: 84
  and 64 at seeds 1 and 2, plot frontage 10.05 and 9.86 m, block area 11,807 and 11,536 m².
  Seeds 3 and 4: 100 (FAIL, was 136) and 76.

### Microdistrict

The `superblock/microdistrict` target key is in `targets.json` and the gate reads it (its
junction range is Cheryomushki alone, 25.0 a km², [20.0, 31.3]). The generated microdistrict read
43.75 on v2 (567's gate) and reads 7.81 on v3: its block streets are two dual-carriageway avenues
crossing, with median openings about 90-110 m apart, and those 28 junction nodes are 5 junctions (one
crossing, four at the edge) once a median opening is no junction. Its estate roads are service
roads, which the fingerprint does not count.

Fixed in the generator (the lead's hand-over of the microdistrict streets in `superblock.ts` and
`estate.ts`): with `through` set on the estate spec, the loop's way from the main gate along the
cross's north-south road to the service gate is one residential street (`highway=residential`,
role `street`), named per estate; the rest of the loop and the cross's east-west road stay
service roads. The streets meet the avenues at the gates, as Cheryomushki's residential streets
do. The inner courts beside the street stay courts (`isMicroCourt`: the loop's roads and the
street), so the park is kept. Gated against `superblock/microdistrict`:

| | seed 1 | seed 2 | seeds 3, 4 (not gated) |
| --- | --- | --- | --- |
| junctions/km² | 20.31 | 20.31 | 20.31, 20.31 |
| four-way share | 0.38 | 0.38 | 0.38, 0.38 |
| block area p50 (m²) | 3,510 | 3,726 | 3,524, 3,563 |
| measures | 19/21 PASS | 19/21 PASS | 19/21, 19/21 |

Junctions are 13 in the 0.64 km² area at every seed, just inside the range's low end (20.0).
Still out: trees (1,878 a km² against [12.5, 19.5], as before; the reference maps few trees) and
block-street length, 12.8 km a km² against [6.6, 10.3] (10.0 before the street; the avenues'
two carriageways count twice). Other presets of the superblock, gated at seeds 1-2: the
superilla 19/21 and 19/21, Superilla (Barcelona) 19/21 and 19/21, Eixample, not calmed 19/21 and
19/21 (through `sweep`; the gate's `--only` splits its name at the comma), gated 19/21 and 18/21.
Work-unit superblock (China) fails against `superblock` (Barcelona) targets, 7/21 and 6/21, and
failed the same way before this change (6/21 and 6/21): it has no target key of its own, and its
buildings (one storey at p50, 3 % ground coverage) are far from any reference. Not fixed here.

## Eixample preset

- `grid.ts`'s `EIXAMPLE_PASSATGES` goes to 0.14, from 0.45. `EIXAMPLE_DEAD_ENDS` stays at 0.15.
  The file belongs to 567; this is a one-line edit (and its comment), made after 178 merged.
- Gated against the Barcelona targets only:
  `gate.ts --only grid:Eixample --targets superblock --seeds 1,2`.

| Passatge share | seed 1 | seed 2 | junctions/km² |
| -------------- | ------ | ------ | ------------- |
| 0.45 (567's) | 19/21 PASS | 19/21 PASS | 107.8, 117.2 |
| **0.14** | **19/21 PASS** | **19/21 PASS** | 90.6, 85.9 |
| 0.10 | 19/21 PASS | 19/21 PASS | 84.4, 82.8 |
| 0.05 | 17/21 FAIL | 17/21 FAIL | 70.3, 73.4 |
| 0.14 on fingerprint v2 | 18/21 FAIL (core) | 18/21 FAIL (core) | 90.6, 85.9 against [102.6, 197.5] |

0.14 passes, so it is kept. The Eixample's dead-end share reads 0 to 0.03 at every passatge share,
against Barcelona's [0.108, 0.388], although `EIXAMPLE_DEAD_ENDS` is 0.15. This is for 567 to
look at.

## Tests

`tests/importers/T569-junction-clusters.test.ts` checks the rule on synthetic networks:

- a dual carriageway crossed by a street;
- a bracketed side road;
- a medieval lane with junctions 12 m apart;
- unnamed lanes 10 m apart;
- crossings beyond the distance;
- a carriageway parting near its junction, and a lone parting;
- a slip road;
- dead ends.

`fingerprint.test.ts` now expects version 3.
