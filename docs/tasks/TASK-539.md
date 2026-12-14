# TASK-539 — Realistic aircraft shapes in the 2D view

Status: built 2026-12-14 on `task/539-aircraft-2d` from main `de1a8313` (Claude subagent for the lead); owner request
of 2026-12-14: "2d view: realistic aircraft 2d shapes."

**Goal.** Every aircraft in the 2D map was the same swept-wing silhouette (TASK-307's outline) scaled to its type.
Draw a plan view per type family instead, to the type's length and span, with the features the 3D models have:
nose taper and tail cone, wing root position, sweep, taper and wingtip devices, high wings, T-tails, engine pods
under the wing, rear-fuselage engines, turboprop nacelles with propellers, and helicopters with a tail boom and a
faint rotor disc. Keep the colours, the selection ring, the state cues and the frame time.

## Families

`src/render/aircraft-plan.ts` builds each type's plan once from its family's proportions (fractions of the type's
length and half span, rounded from published three-views) and a few type facts the 3D models already use:
`wingtipKind` (raked, sharklet, blended, winglet, fence), the high wing and T-tail of the ATR 72 and Dash 8, rear
engines, and the body radius of `aircraftLayout`. Leading-edge sweep is the family's, except where it would mislead
(A380 33.5°, 747-8 37.5°, CJ4 14°, PC-24 10°, G650 34°).

| Family | Types | Plan |
|---|---|---|
| Narrow-body twin | A20N, B738, A21N, BCS3, E190, E175 | wing 27° sweep from 35% of the length, inboard trailing edge straight to a third of the span, two pods hanging well ahead of the leading edge at 32% of the half span, low tailplane |
| Wide-body twin | B77W, A359, A333, B789 | wing 33° from 37%, longer chord, pods at 30%, raked tips (777, 787) or winglets (A350, A330) |
| Quad | A388, B748 | wing from 33% with a deep root chord, four pods at 39% and 65% of the half span; the A380's tip fence, the 747's raked tips |
| Regional rear-engine | CRJ9 | wing from 45%, two nacelles on pylons beside the rear fuselage, T-tail |
| Business jet | C25C, PC24, GLF6 | long pointed nose, wing from 43%, rear nacelles on pylons, T-tail; the G650's swept wing and blended winglets |
| Turboprop | AT76, DH8D, SF34 | straight tapered wing from 40%, nacelles over the wing with the spinner ahead; high wing drawn over the fuselage and T-tail (ATR 72, Dash 8), low wing and low tailplane (Saab 340) |
| Helicopter | EC45, A139 | the 3D model's body stations (cabin, tail boom), small stabiliser, fin, tail rotor on the port side, main rotor disc |

E-jets carry their engines under the wing, so they are narrow-body twins, not rear-engined.

Propellers and rotors keep the state cue: with the engines running a translucent disc (a propeller's seen edge-on, a
thin ellipse across the nacelle), stopped the blades; a helicopter's rotor keeps a faint disc when stopped. Paint
order follows what is on top from above: pods under the wing, a low wing and tailplane under the fuselage, a high
wing over it, nacelles and pylons, the fin, a T-tail over the fin, then propellers and rotors. Colours are the
existing `style.aircraft` ones; the outline is 0.25 m (0.008 of the length for the business jets) in the edge colour.

## Drawing and picking

- `Aircraft2D` keeps TASK-357's retained drawing: one shared `GraphicsContext` per type and engine state (and one
  per type for the shadow), placed by each aircraft's transform, so nothing is triangulated per frame.
- `pickAircraft` tests the point in the aircraft's frame against the plan (`planHolds`): the fuselage (at least
  1.5 m either side of the axis and 0.5 m past the nose and tail), the wings, tailplane, nacelles and pylons, or a
  helicopter's main rotor disc. A click between the wing tip and the tailplane no longer picks. A parked aircraft is
  still picked over its stand (`tests/e2e/airport-editing.spec.ts`): the stand's point is where the nose stops, so
  the half-metre margin keeps that click on the aircraft when the pixel rounds past the nose (the first run of the
  spec on this branch missed it by exactly that).
- `buildAircraftOutline` (TASK-307) stays for the 3D view's aircraft shadows; the 3D view is not changed.

## Frame time

Heathrow at 08:00 (61 aircraft in the snapshot), 2D, playing, the map forced to draw every frame; test-mode
builds of main (`de1a8313`) and of this branch served in turn on the same machine, the order reversed in the second
round (before, after, after, before). `cityflows:render` is the renderer's CPU time per frame (the measure
`real-places.spec.ts` uses); each figure is three runs of 300 frames.

| View | Build | Render mean (ms) | Render p95 (ms) | Frame interval (ms) |
|---|---|---|---|---|
| Whole airport (fit) | main | 0.97–1.05, 0.72–1.19 (mean 0.99) | 1.3–1.4, 1.1–2.0 | 16.67 |
| Whole airport (fit) | branch | 0.76–0.81, 0.72–0.76 (mean 0.76) | 1.2, 1.1–1.2 | 16.67 |
| Terminals, 0.9 px/m | main | 0.76–0.85, 1.11–1.21 (mean 0.98) | 1.1–1.3, 2.0–2.3 | 16.67 |
| Terminals, 0.9 px/m | branch | 0.77–0.79, 0.78–0.84 (mean 0.79) | 0.9, 0.9–1.3 | 16.67 |

The branch is not slower: the frame stays at the display's 16.67 ms and the render CPU time is within main's spread
(lower on average). Each aircraft is still one shared context; plans have a few more vertices than the old outline,
which costs the GPU, not the CPU.

## Evidence

In `D:/cityflows-wt/539-shots/` (1440 × 900, same camera and sim time before and after; `before-*` from main's
build, `after-*` from the branch's):

- `contact-sheet.png`: every type drawn large with its type, family and size (stopped; the ATR 72 and H145 also
  with engines running).
- London City apron at 09:00: `before/after-lcy-apron.png`, a stand close up `-lcy-stand.png`, an A220 in pushback
  `-lcy-pushback.png`, and the apron under the Night light `-lcy-apron-night.png`; at 10:10 an ATR 72
  `-lcy-atr.png` and a PC-24 `-lcy-pc24.png`.
- Heathrow at 08:00: Terminal 5 widebodies `-lhr-t5-widebodies.png`, A380s and a 777 `-lhr-a380s.png` (and under
  the Night light `-lhr-a380s-night.png`), narrow-bodies on the Terminal 2/3 aprons `-lhr-narrowbodies.png`, an
  A320neo taxiing `-lhr-taxi.png`, the AW139 on its pad `-lhr-helicopter.png`.
- Boston at 08:00: a Saab 340 `-bos-saab.png`, a G650 `-bos-g650.png`.
- 3D references from straight above (TASK-331..335's models) in `dev-shots/ref3d-*.png`.
- Frame timings: `before-timing.log`, `after-timing.log`, `after2-timing.log`, `before2-timing.log` and the
  `*-heathrow-timing.json` files; the scripts `shots.mjs`, `sheet.mjs` (with `contact-sheet.html`) and
  `run-all.sh`.

Zurich was left out: stepping its morning took over ten minutes per hour, and at 07:10 it showed only the types
already covered (A320 family, A220, E-jets, CJ4, G650).

## Gates

Run on Windows, RTX 4070 SUPER, 2026-12-14.

- `npm run check` (after merging main `31528859`): exit 0; `Test Files  426 passed | 1 skipped (427)`,
  `Tests  3101 passed | 5 skipped (3106)`, build `✓ built in 916ms`.
- `src/render/aircraft-plan.test.ts`: 29 passed (each plan within and reaching its type's length and span; family
  mapping; paint order; picking hits body, wings and tailplane, misses between wing tip and tail and beyond the
  span or nose, and picks a parked nose at its stand's point).
- `npm run test:city`: `Test Files  105 passed (105)`, `Tests  500 passed | 8 skipped (508)`.
- `npm run test:traffic:light`: `Test Files  2 passed (2)`, `Tests  5 passed | 1 expected fail (6)`.
- `npm run test:e2e:light`: `86 passed`, `1 skipped` (before the merge); after the merge again `86 passed (8.0m)`, `1 skipped`.
- Aircraft specs in 2D: `airport-editing.spec.ts` (both; the London City stand pick failed once before the pick
  margin, then passed twice), `demo-b-airport.spec.ts` (3), `V301-airfield-lights.spec.ts`, `T530-landing.spec.ts`
  and `window-scroll.spec.ts` (in the light tier), `real-places.spec.ts`: all pass except Heathrow's "renders in 2D
  and 3D while its morning plays", which fails its "one render submission per captured continuous frame" check
  (151 renders for 150 frames) in 2D; it fails the same way twice on main `31528859` on this machine, so it is not
  this change. gate1-save did not fail in these runs.
