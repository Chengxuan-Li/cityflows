# TASK-534 — Phone pass and a three-step tour

Status: built 2026-12-13 (Claude subagent), branch `task/534-phone-tour` from `task/531-panels` (`5d6eb5db`, PR 144,
not merged); not merged (the lead reviews). Step 6, the last, of the owner-approved UI redesign TASK-526 (mockups rev 2
in `D:/cityflows-wt/526-mockups`: `app-phone.png`, `app-phone-sheet.png`, `app-phone-dark.png`, `app.html` at 390 px,
`STYLE.txt`).

**Goal.** The app works on a phone as the mockup shows it, and a first visit gets a short tour in place of the 8-step
hints.

## Decisions (lead's defaults, owner-delegated)

1. Phone sheets. The panel's page (Look, Show, Data, More; Develop on preview) and the details are bottom sheets over
   the map. Each reports its height once it settles (not during a drag or a height transition). When the covered part
   changes, the map frames the city again in the part above the sheets while the camera is where the last fit left it,
   or while the whole city shows and would not after a pan; otherwise the view's centre moves to the middle of the
   new part (a pan, never a zoom). 2D and 3D alike. A selection keeps TASK-196's rule (brought above the sheet only
   when hidden under it). Fit city fits into the part above the sheets and below the phone's top row.
2. One sheet at a time: something new selected on a phone closes the panel's page so its details show; a page opened
   over the details covers them until it is closed.
3. Fit city on a phone is a 44 px icon at the map's top right (it was hidden under 600 px).
4. The tour: first visit only (stored in `cityflows.tour`; a viewer whose `cityflows.hints` says `done` does not get
   it either, the old key is only read), three steps, the same on public and preview builds, skippable, never over
   the loading screen or before the city has opened, again only from Help › Show the tour (or `?hints`):
   **Watch** (the run controls), **Look around** (2D | 3D, over the map), **Panels** (the page tabs; the tab bar on a
   phone). Doing what a step shows moves on (Play/Pause or Speed; a selection or 2D/3D; opening a page). The card
   stands under its control, or over it where there is no room below (a phone's run controls and tab bar).
5. Public build: Show › Transit no longer offers Bus lines (TASK-527 hides the feature). The other pages had no leak.

## Scope

In scope: `src/ui/**` (phone layout, sheets, tour, Help), `src/ui/app.css`, the map's framing (`src/ui/map-view.tsx`;
the 2D and 3D fit functions are unchanged), `tests/e2e`. New file: `src/ui/phone.ts` (`usePhone`, `useSheetReport`,
shared by the two sheets and the top bar). Out of scope: the simulation, `src/schema`, the city's drawing (state hashes
unchanged).

## Result (2026-12-13)

- Phone, 390 × 844 and 360 × 740: no horizontal overflow and no visible control under 44 px on the map, the four
  sheet pages (every disclosure open) or the details (a probe of every button, link, field and row); the tab bar, run
  controls and top bar use `env(safe-area-inset-*)`. A preview build's tabs keep their names and its top bar fits
  360 px (the mark gives way, the tool menu narrows). Help has no Keyboard shortcuts on a phone. The run controls give
  way to the loading screen's caption and panel (TASK-529), which they covered.
- 844 × 390 (a phone held sideways) keeps the computer's layout (wider than 600 px): with a touch screen its top-bar
  targets are 44 px and the city's name gives way; a preview build's mark gives way and its tabs are 36 px wide (all
  of its bar fits 844 px only so). Under 900 px the page tabs show their glyphs again (a later TASK-531 rule hid them
  on every build).
- `qa-phone-recentre` gains the panel sheet's cases (2D and 3D framing, the room given back on close, a moved view
  kept centred without a zoom); `demo-onboarding` covers the tour at 1440 and 390 px; `qa-production`'s public first
  visit gets "1 / 3".
- Gates: `npm run check` passes (unit 3,057 passed, 5 skipped; build done); `test:e2e:light` 85 passed, 1 failed
  (`gate1-save`, see Limits); `qa-mobile`, `qa-framing`, `qa-production`, `freiburg-landing` 20 passed;
  `test:city` 500 passed, 8 skipped; `test:traffic:light` 5 passed, 1 expected fail.
- Screenshots (production builds, public `pub-*` and preview `pv-*`): `D:/cityflows-wt/534-shots/`.

## Limits

- `index.html` has no `viewport-fit=cover`, so the safe-area insets are zero today (the browser keeps the page clear of
  the notch and home bar); the insets apply once the front page (TASK-530) opts in.
- In 844 × 390 the floating panel reaches the map's foot and covers Fit city and the attribution while it is open
  (the computer's layout at a short height).
- The attribution sits under a phone sheet while one is open.
- `gate1-save` failed once in the light set (a reopened project's phase read 25 before the opened file replaced the
  city) and passed 3 of 3 alone.
