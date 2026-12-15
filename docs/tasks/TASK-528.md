# TASK-528 — Public site and preview: releases on the owner's word

Status: built 2026-12-13 (Claude subagent), branch `task/528-release` from main `db3b7722`; not merged (the lead
reviews).

**Goal (owner, 2026-12-12).** The public site changes only when the owner releases it; the latest main lives at
`/preview/`. One repository and one GitHub Pages site, with a control in GitHub Actions rather than a second repository
or Pages workflow.

In scope: `.github/workflows/pages.yml` (new), `.github/workflows/release.yml` (new), the deploy job of
`.github/workflows/ci.yml`, the Deployment paragraph of `docs/architecture.md`, the deploy lines of `AGENTS.md` and
`docs/plan.md`. Out of scope: the app reading `VITE_CITYFLOWS_CHANNEL` (TASK-527), storage keys, `full.yml`.

## Design

| Address | Built from | Build settings |
|---|---|---|
| `https://chengxuan-li.github.io/cityflows/` | the newest `release-*` tag (by tag date) | `CITYFLOWS_BASE_PATH=/cityflows/`, `VITE_CITYFLOWS_CHANNEL=public` |
| `https://chengxuan-li.github.io/cityflows/preview/` | the commit being deployed (the head of main) | `CITYFLOWS_BASE_PATH=/cityflows/preview/`, `VITE_CITYFLOWS_CHANNEL=preview`, `noindex` |

- `pages.yml` (reusable, and "Run workflow" for a manual redeploy from main) checks out main and the release into
  separate folders, runs `npm ci` and `npm run build` in each, puts the release build at the root and main's under
  `preview/`, adds `<meta name="robots" content="noindex" />` to the preview's `index.html`, writes which commit each
  half shows to the job summary, and deploys one artifact with the existing retry. It runs in the `github-pages`
  concurrency group without cancelling. Each run finds the newest tag itself, so any deploy that runs after a release
  publishes it.
- `ci.yml`'s deploy job (pushes to main, after `check`) calls `pages.yml`: every push to main refreshes the preview and
  rebuilds the root from the same release.
- `release.yml` ("Run workflow", inputs `ref`, default `main`, and `note`) checks that CI passed on the commit, tags it
  `release-YYYY-MM-DD` (UTC date; `.2`, `.3` for later releases that day) with the note as the tag message, pushes the
  tag and calls `pages.yml`. A tag pushed with the workflow token starts no workflow, so Release deploys itself.
- The CI check reads the newest `ci.yml` run on the commit and refuses unless it completed with success. Docs-only pushes
  start no CI run (`paths-ignore`) and build the same site, so a commit without a run counts as tested when its nearest
  first-parent ancestor with a run passed and only `docs/` and `*.md` files changed since. A Pages failure in the deploy
  job also fails the CI run; re-run the failed job before releasing that commit.

## How the owner releases

1. GitHub, Actions, **Release**, **Run workflow** (branch `main`). Leave `ref` as `main` to release the current main,
   or give a commit, branch or tag; add a note if wanted.
2. The tag job's summary names the tag and commit; the deploy job's summary names what the root and `/preview/` show.

**Rollback.** Run Release with `ref` set to an older commit or an older `release-*` tag. It gets a new tag of today,
and the newest tag wins.

**First release.** Until a `release-*` tag exists the root shows the deployed commit, as before this task, and the job
summary says so. The first Release run starts the split; nothing else needs setting up. If a tag rule ever blocks the
workflow token, the tag push fails and nothing is deployed.

## Shared origin

Both halves are one origin, so they share `localStorage` and IndexedDB. Keys either half can write and the other reads:
`cityflows.appearance`, `cityflows.visual` (and the older `cityflows.lighting`), `cityflows.debug`,
`cityflows.hints`, `cityflows.sidebarWidth`, `cityflows.inspectorWidth`, `cityflows-overpass-endpoint`, and the
IndexedDB `cityflows-imports` (version 1). Settings are parsed field by field with defaults, so an unknown value from
the newer half falls back to the default rather than breaking the older one; but a visit to the preview stores
settings, so the public site then no longer treats that viewer as a first visit (TASK-525's Model city default), and a
finished or skipped tour is finished in both. A future bump of the IndexedDB version by main would make the older public
build fail to open the import cache. Unchanged by this task.

## Verified

- Both builds assembled locally as the Pages site (`/cityflows/` and `/cityflows/preview/`), served statically and
  opened at `?city=freiburg` in Playwright: Freiburg loaded in both, every request stayed under its own base path, no
  404s, the preview has the `noindex` meta and the root does not. Each build is about 100 MB (199 MB together), under
  the 1 GB Pages site limit.
- The tag lookup, the shallow tag fetch with no tags and with three, and the `.2`, `.3` naming ran against a local
  repository; the CI check ran read-only against this repository (main `db3b7722`, and a docs-only commit that resolves
  to its tested ancestor).
- Not verified: the real Pages deploy, the tag push with the workflow token, and the environment rules; the first
  Release run is the test.
