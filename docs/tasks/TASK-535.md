# TASK-535 — Redesign leftovers: corners, phone credits, phone Help, one window slider

Status: built 2026-12-13 by the lead on `task/535-ui-leftovers` from main `326df377`; owner's yes in chat
("Yes" to fixing the four leftovers of TASK-531 and TASK-534).

**Goal.** Close the four layout leftovers the UI redesign (TASK-526) listed in TASK-531 and TASK-534's limits.

## Decisions (lead's defaults, owner-delegated)

1. The floating panel (right) and the details panel (left) end `--map-corner-room` (64 px) above the map's foot, so
   Fit city, the credits and the traffic notice stay uncovered in every window, a phone held sideways (844 × 390)
   included. A long page scrolls inside the panel, as before.
2. On a phone the credits stand above an open sheet: the corner takes the sheets' settled height (`sheetHeight`, the
   value the map frames against, TASK-534) and goes back to its place when the sheet closes.
3. A phone's Help lists the tour and How it works only: the command menu is a typed search, and the sheet's pages
   hold every command (Keyboard shortcuts was already hidden there).
4. Look › More › Lights in the city has one "Lit windows" slider (inventory row 92): it sets both `windowShare` and
   `windowBrightness` to its value; a stored pair that differs shows the share until it is moved. The lighting
   settings and the renderer are unchanged.

## Scope

In scope: `src/ui/app.css`, `src/ui/run-bar.tsx` (`MapCorners`), `src/ui/top-bar.tsx` (Help),
`src/ui/visual-quality.tsx`, a new `tests/e2e/T535-corners.spec.ts`. Out of scope: the simulation, `src/schema`, the
city's drawing (state hashes unchanged).

## Result (2026-12-13)

- 844 × 390 with the Show page open: the panel ends at 316 px, the corner (Fit city over the credits) starts at
  323 px. 390 × 844 with the Show sheet open: the credits end at 319 px, the sheet starts at 329 px; closed, they are
  back at their old place. Help on a phone: How it works (and Show the tour when the tour is closed). The Lit windows
  slider at 1.5 stores 1.5 for both settings.
- `T535-corners` (3 tests) covers the three layout points.
- Gates: `npm run check` passes (unit 3,064 passed, 5 skipped; build done); `test:e2e:light` 86 passed, 1 skipped;
  `qa-mobile`, `qa-phone-sheet`, `qa-phone-recentre`, `qa-framing`, `qa-production`, `demo-onboarding` and
  `T535-corners` 41 of 42 in one run under load (qa-framing's 800 px case missed its random click on the map, then
  passed 4 of 4 alone); `test:city` 500 passed, 8 skipped; `test:traffic:light` 5 passed, 1 expected fail.
