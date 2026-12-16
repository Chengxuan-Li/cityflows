# TASK-553 — Building lab: a street camera that shows the street

Status: built 2026-12-16 on `task/553-lab-street`, branched from `task/548-lab-fixes` at `0c298e6e` (Claude
subagent for the lead); owner-approved follow-up to TASK-547, which parked the item. A branch of its own, after
TASK-547's and TASK-548's PRs.

**Goal.** The lab's Street camera shows the building in its street: its neighbours or the stock's row, the street's
width, from a pedestrian's eye height looking along the street, so variation along a street can be judged. In Stock
mode it shows a stretch of a street, not one building.

## In scope

- `src/ui/lab/camera.ts` (new): the street view, derived from the town. The street: Single, the one in front of the
  building; Stock, the street with the most buildings on both sides (of those that tie, the one nearest the town's
  middle), the row on its north side, its middle three buildings framed. The eye: 1.7 m above the far pavement (three
  quarters of the way from the street's middle to the plots), west of the framed buildings. The look: to the middle
  of the framed points' bearings and elevations, up or down. The framed points: the corners of each box's street
  face at the ground and the wall top (`height`, else 3 m a storey, as the 3D view raises walls), the west face's
  where nothing stands within 4 m of it, and a roof's ridge over the box's middle (0.4 of the narrower side, 6 m at
  most). The eye starts where the look meets the street at 40° and steps back along it, 0.5 m at a time, until every
  point lies within 0.9 of the frame. The target sits on the look, as far as the framed front's middle but no farther
  than keeps the street's near ground unclipped (the 3D view clips nearer than a tenth of the target's distance).
- `src/ui/lab/lab.tsx`: the Street preset uses it; Overview and Top are unchanged.
- `src/render3d/scene.ts` (wiring): `lookFrom(eye, eyeHeightM, target, targetHeightM)`, the camera at a point
  looking at a point. The controls' lowest pitch (10° above the horizon) gives way to the view's own until the next
  `setView`, which restores it, and a new city keeps the target as high above its ground as it was set (the lab
  rebuilds its town on every change and keeps the camera). The app never calls `lookFrom`, so its target height is
  always 0 and its floor always 10°: its cameras and behaviour do not change.
- `tests/dev/lab.test.ts`: the street camera's cases; `tests/e2e/T553-lab-street.spec.ts` (new, not in the light set,
  as T547).

## Out of scope

- Overview and Top: they share no part of the fault.
- The town's layout (`town.ts`): the dense Single building stands 3 m behind its neighbours' street front; the
  camera works with that, the layout and so the rules' inputs do not change.
- The rule files; `src/schema`, `docs/architecture.md`.

## Findings

1. **What was wrong.** The Street preset fitted one building (Single, or the middle of the stock's southern row) into
   the frame at a pitch of 11°, with 12 m of ground round it: the frame fits the ground, so the walls filled it and
   the camera stood high and close in front of the building, looking down. In Stock mode it stood south of the
   town's southern street, outside the town, half the frame empty grass.
2. **The 3D view's pitch floor.** The map's controls keep the camera 10° or more above its target, which lies on the
   ground: a camera looking at the ground can only look down, so a pedestrian's eye sees the lower storeys and the
   horizon and must stand far down the street to fit a building (a first version: the eye 45 to 60 m away, the
   buildings a band across the middle, half the frame road, and the near neighbour of a dense street hiding most of
   the building, which stands 3 m behind it). The street view therefore looks up, at a target in the air, and the
   controls let it.
3. **Clipping.** The 3D view clips what is nearer than a tenth of the target's distance; with the target at the
   building, 50 m or more away, the street's near ground was cut off and a flat band filled the frame's lower part.
   The target is now kept near enough.
4. **The faces behind.** Framing the whole box put the far corners in the frame and pushed the eye back; from the
   street those faces are hidden. The frame now takes the street face, the west face where it shows, and the ridge
   set back over the middle.

## Acceptance

1. Street, Single: the building's whole street front in the frame, seen from 1.7 m on the far pavement at 40° or less
   to the street; in a dense centre its neighbours along the street in the frame too.
2. Street, Stock: three buildings of one row of an inner street framed, more of the row beyond them.
3. The framing follows the buildings (taller or wider stands farther back), not fixed distances; a step nearer would
   not fit.
4. A rebuild keeps the street view; Overview brings the 10° floor back; the app's cameras do not change.
5. `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light` and T553 pass.

## Results

- Screenshots (not committed) in `D:/cityflows-wt/553-shots`: `before-*.png` and `after-*.png` for `single-L-open`,
  `single-L-dense`, `single-irregular-dense` and `stock`, and `after-stock-sweep-storeys.png` (storeys 2 to 8 swept
  across the columns). Scripts in `D:/cityflows-wt/553-probe`.
- Default building, dense centre: the eye 21 m west of the front's middle and 13.5 m across, the look 33° to the
  street and up 13°. Default stock: the inner street's north row, columns 1 to 3, the eye 77 m west of their middle.
- T553 fails when a new city drops the target to the ground (the street view's eye then sinks below the ground on
  the next change) and passes with the lift.
- Tiers (2026-12-16, this machine): `npm run check` green (unit 432 files, 3,172 tests); `test:city` 105 files, 500
  tests; `test:traffic:light` 5 tests and 1 expected fail; `test:e2e:light` 87 passed, 1 skipped; T553 and T547
  passed.
