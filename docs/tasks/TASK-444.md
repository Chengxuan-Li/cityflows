# TASK-444 — A car waits for a tail in the mouth of a fork

Status: built 2026-11-30 (Claude subagent), for the lead's review. Diagnosis: TASK-434 (`docs/findings/2026-11-30-starvation/README.md` on
`task/434-starvation`, "The two body overlaps in R3"). The owner reopened it: a car driving through another is not a driver's choice, and delay
cannot decide against it.

**Defect.** Movements from one lane never conflict, so a car leaving a ring, or any fork, for one branch drove through the tail of a car that had
taken the other and stood with its tail in the mouth.

**Rule** (architecture section 8, step 3; `tailInMouth` in `intersection.ts`). The first car on a lane or a movement also follows the car that took
another movement from the same lane, is farther along (by the rears) and has its tail short of that movement's end, from the point on
its own path where the two bodies (0.1 m wider a side, each with its rear on its own path) would meet. It stays `minGapM` short of that
point like behind any leader. No parameter, no case by id. `exitedFrom` is now also set where a car leaves a movement it needed no grant for.

**Against `task/434-diverge2`**, whose idea and test this keeps:

- It follows the tail whatever its speed. The variant skipped one as fast as the car itself, which then braked.
- A car already overlapping (with the margin) does not go on. The variant let it: at a fork whose movement shifts sideways, the standing
  body's corner reaches behind its rear, the car 1 m behind counted as beside it and drove through. That is n:936 and n:2102 in Munich.
- It also sees a tail whose front is still on its movement, once the car itself is past the mouth.
- Farther along by the rears is an order, so no two cars wait for each other by this rule.

**Overlaps.** Bodies with the rear on the driven path, 0.1 m less a side, every 0.1 s step. Cities: pairs from one lane on different movements (or
one still on that lane). R3 (`bench/capacity/ring.ts`, from TASK-434): all pairs at the ring, 600 + 1,800 s, seeds 1 to 5.

| | main | `434-diverge2` on main | this |
| --- | --- | --- | --- |
| Munich 0.15 morning, seed 1 | 20 pairs (18 over 0.3 m, up to the whole width) | 14 | 0 |
| Freiburg 0.15 morning, seed 1 | 0 | - | 0 |
| R3 | 0 (jammed) | - | 0 (jammed) |
| R3 with TASK-434's candidate C, which lets the ring flow | 4 (0.37, 0.52, 0.66, 0.76 m; the capacity check sees 2) | - | 0 |

**Waiting.** Munich's morning: 19 stands behind such a tail, the longest 52 s (11 over 10 s, none over 60 s). Freiburg: 3, the longest 23 s. A car
held stands at the head of its lane or movement, so the 180 s rule takes it, and the car it waits for, like any other.

![The fork test](../findings/2026-11-30-starvation/fork-444.png)

**Bundled mornings**, 0.15, seed 1, mode choice on, main (after TASK-443), this on it, and this
merged with main `1991769e` (other networks: TASK-431, 432). Single seeds: London City's and Boston's are noisy. No city
has a gridlocked trip or a stalled head; every worst visit is under the owner's 1,800 s.

| City | Completed | Mean delay (s) | Respawns | Worst visit (s) |
| --- | --- | --- | --- | --- |
| Munich | 2,580 / 2,573 / 2,573 | 89.3 / 98.2 / 98.2 | 1 / 2 / 2 | 235 / 302 / 302 |
| Sindelfingen | 444 / 444 / 444 | 17.1 / 17.1 / 17.1 | 0 / 0 / 0 | 90 / 90 / 90 |
| Philadelphia | 4,704 / 4,706 / 4,685 | 149.1 / 145.7 / 154.6 | 2 / 3 / 13 | 331 / 397 / 445 |
| Lübeck | 2,507 / 2,503 / 2,503 | 125.6 / 127.8 / 127.7 | 0 / 1 / 1 | 179 / 179 / 179 |
| York | 1,806 / 1,805 / 1,805 | 87.4 / 86.9 / 88.6 | 0 / 2 / 0 | 142 / 215 / 109 |
| Freiburg | 1,528 / 1,528 / 1,528 | 60.3 / 60.7 / 60.8 | 0 / 0 / 0 | 143 / 143 / 144 |
| London City | 1,933 / 1,938 / 1,938 | 371.6 / 116.5 / 118.3 | 90 / 3 / 5 | 939 / 250 / 268 |
| Boston | 4,336 / 4,342 / 4,354 | 599.3 / 481.9 / 421.7 | 172 / 145 / 121 | 1,425 / 1,445 / 1,057 |
| Zurich | 4,222 / 4,219 / 4,219 | 139.3 / 142.8 / 140.8 | 2 / 5 / 2 | 317 / 374 / 303 |

Stands over 60 s by this rule, merged: Boston 22 (longest 167 s), Zurich 3 (82 s), Philadelphia 3 (165 s), none elsewhere.

**Overlaps left in other cities** (pairs, main / this: York 23 / 3, Lübeck 39 / 3, London City 46 / 1, merged 1, 3 and 2; Boston - / 14, merged 7; Philadelphia, Zurich and
Sindelfingen - / 0, merged 1, 0 and 0). None is the tail of this task as defined (short of its movement's end); none was changed.
Causes read from lane lengths and positions, not traced step by step:

- Lanes shorter than a car (York n:496, 0.6 m; Boston r:1989 and r:2629, 5 m; probably London City r:2311 and Lübeck r:578, not checked): a car on its way to the lane looks at that lane only
  and does not see one whose front has already left it, its body still on it. The next step of leader following, not a fork.
- Boston n:2309, 9 pairs: lanes r:2311#1 and #2 start at one point and part along the road, so a car wholly past the junction still lies in the other lane's start.
- York n:3122, 2 steps: a car enters from its place onto the tail of one that has just left the lane's end.

**Capacity check**, cars an hour, seeds 1 to 5, main / this: R1@0 1,358 / 1,358; R1@200 to 1,000 starved in both (78, 78, 78, 83, 85 / 77, 79, 80, 82, 78
respawns); R2 the same at every flow (1,715, 1,335, 1,039, 813, 633, 481); R3 starved in both (525 / 447 over the four arms, 264 / 279 respawns). No
overlap in any row; every hash repeats. R3 with candidate C (seeds 1 to 5): 2,131 / 2,219, least arm 507 / 517, no respawn.

**Tests.** `tests/sim/diverge-tail.test.ts`: its two waiting cases fail on main (6 steps of overlap), all four pass.

**Pins moved:** T67 (three hashes), T443 (three hashes: both options off is main before them plus this rule), `tests/city/freiburg.city.test.ts`
(morning), `tests/traffic/bundled-airport-load.test.ts` (London City's and Zurich's first minute).

**Not run.** Full demand, other seeds of the cities, Heathrow's morning, the full e2e, the gate tool.
