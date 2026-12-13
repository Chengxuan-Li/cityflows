# TASK-530 — Front page, city cards and docs page

Status: built 2026-12-13 (Claude subagent), branch `task/530-landing` from main `db3b7722`; not merged (the lead
reviews). Part of the owner-approved UI redesign TASK-526 (mockups rev 2 in `D:/cityflows-wt/526-mockups`:
`landing.html`, `docs.html`, `STYLE.txt`). TASK-529 owns everything after a city starts opening.

**Goal.** A visit without `?city=` gets a fast front page: the hero ("Open Freiburg in 3D"), the six cities and four
airports as cards, what you can do, and a footer with the source, licence, OpenStreetMap attribution, the
synthetic-traffic notice and the version. A docs page explains the app. The site's name on both pages is
"Citywright" (owner, 2026-12-13); the address stays `/cityflows/`.

## Rules

1. One page, two uses: `index.html` holds the front page and the app's `#root`. An inline script in its `<head>`
   marks `<html data-app>` (not a class: the app styles `.app`) when the address has `city`, `debug` or `hints` (each
   opened the app before; `?debug` and `?hints` alone still open Freiburg). Then the front page's markup is removed before it is shown and
   `src/site/entry.ts` imports `src/main.tsx`, the app as before; otherwise only the front page's script runs. The
   front page fetches about 3 KB of script and never the app's bundle; its pictures are lazy, so the app never fetches
   them either. `?city=` addresses are unchanged.
2. Build-time content: `vite.config.ts` (`sitePages`) writes the name, version (package.json), date (the built
   commit's, since a public build is rebuilt from its release on every deploy, TASK-528), channel and the cards into
   the HTML, so the front page needs no script to show them. The name lives in `src/site/pages.ts` only; the cards
   come from `realPlaces` (`src/ui/real-places.ts`, moved out of `bundled-projects.ts` with no imports, plus each
   place's kind and measured opening time); the build fails if the front page's order misses a place.
3. Look: the TASK-526 style (flat, square, Geist and Geist Mono, one Cormorant Garamond italic phrase), self-hosted
   fonts (`src/site/fonts`, OFL-1.1, NOTICE) and pictures (`src/site/img`, WebP: cards 800 × 500, hero 1920 and 960
   wide). Light and dark follow the system until the sun/moon switch is used, remembered in `citywright.ui-theme`;
   they change these pages only. The preview channel (`VITE_CITYFLOWS_CHANNEL` other than `public`, read as TASK-527
   does) shows the amber "Preview" badge in the top bar.
4. The docs page is `docs.html` (`/cityflows/docs.html`; the repo's `docs/` folder is not part of the build). It is
   written for the redesigned app, as the mockup is; sentences that main does not match yet are listed in the PR.

In scope: `index.html`, `docs.html`, `src/site/`, `src/ui/real-places.ts` and `src/ui/bundled-projects.ts` (re-export),
`vite.config.ts`, `NOTICE`, `tests/e2e/T530-landing.spec.ts`, `playwright.config.ts` (light set), the three specs that
opened Freiburg at `/` (`freiburg-landing`, `qa-framing`, `qa-production`: now `?city=freiburg`), and the licence line of
`docs/architecture.md` (GPL-2.0-or-later since 2026-11-22).

## Result

- `tests/e2e/T530-landing.spec.ts` (light set, about 6 s): the root shows 10 cards (6 cities, 3 large airports in
  amber) and loads under 10 KB of script with no test API; Docs and back; the Freiburg card reaches `?city=freiburg`
  and the app opens it.
- Measured on the `/cityflows/` build, local server: front page script 3.3 KB (1.8 KB gzip), CSS 14 KB (3.4 KB gzip),
  HTML 11 KB (3.4 KB gzip), fonts 76 KB; first contentful paint 52 ms. Opening a city fetches none of the front page's
  pictures or fonts.
- Screenshots (desktop light and dark, phone, docs): `D:/cityflows-wt/530-shots/`.
- `npm run check` green (unit 3025 passed); `test:e2e:light` 81 passed, 1 skipped; `freiburg-landing` and
  `qa-framing` pass at `?city=freiburg`. `qa-production` misses its local 3D budget (5.1 to 5.3 s against 5 s) on a
  loaded machine, as main's `index.html` does in the same run (5.2 s); CI reports it without the gate. Its page load
  event now fires before the app is fetched (26 ms against 163 ms), so "first frame after page load" counts more of the
  app's own loading (2.7 s against the 3 s budget).
