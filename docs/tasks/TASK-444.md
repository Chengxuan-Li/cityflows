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
