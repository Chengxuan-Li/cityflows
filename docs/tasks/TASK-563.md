# TASK-563 — A blind judge for generated towns

Status: built 2026-12-17 on `task/563-judge` from `main` at `72b21ad2` (Claude subagent for the lead).

**Goal.** Owner-approved 2026-12-17. The Generation lab (TASK-556) generates towns in nine
morphologies; TASK-562 builds reference series of real places and the fingerprints that gate a
merge. This task adds an independent reviewer: a model outside Claude (the Codex CLI, `gpt-6.3-astra`
at medium reasoning effort) that compares a reference series with a generated one without being told
which is which, says which looks real and how sure it is, scores how alike they are, and lists the
differences as rules one could fix. The fingerprints gate; the judge lists findings; the owner has the
final eye.

## In scope

- `bench/judge/judge.ts` (new): series, pairing, A/B assignment, prompt, answer schema and parsing,
  unblinding, aggregation, reports, the Codex call.
- `bench/judge/brief.txt` (new): the reviewer's brief, fixed and versioned (its SHA-256 is in every run).
- `bench/judge.ts` (new) and `npm run judge`.
- `tests/bench/judge.test.ts`, `tests/bench/judge-answers.json` (recorded answers; Codex never runs in tests).

## Out of scope

- TASK-556's generator and lab, TASK-562's references, fingerprints and capture.

## Input

TASK-562's series: `<dir>/<series-id>/{figure-ground,map2d,oblique-a,oblique-b,street}.png`,
`fingerprint.json`, `meta.json` (`kind` reference or generated, `morphology`, `seed`; TASK-565). A view
missing from either series of a pair is left out of that pair.

## The judge

- **Blind.** Each run shows the pair as A and B. Which is A is seeded by `--seed` and the pair, and
  alternates over the runs, so three runs show each series first at least once; every run records it.
  The images are copied into a new temporary directory as `A-<view>.png`, `B-<view>.png` with their
  text, time and EXIF chunks removed; the fingerprint table keeps numeric values only and drops keys
  that could name a place or how it was made (seed, source, bbox, lat/lon, name, ...). The prompt is the
  brief plus the image order and the table. The judge never sees our code, rules, task files or names.
- **Locked down.** `codex exec` with `--ignore-user-config --ignore-rules --strict-config --ephemeral`,
  `-s read-only`, `approval_policy="never"`, `web_search="disabled"`, and the shell, plugins, apps,
  browser, computer use, image generation, hooks and goals disabled; the working directory is the
  temporary one. It can view the images and answer; a write is refused by the sandbox (checked).
- **Structured.** The answer schema is a Zod schema, given to Codex as `--output-schema` and checked
  on the answer: `real` (pick A or B, confidence 50-100, cues), `rubric` (1-5 with a note for street
  pattern, block size, grain, coverage, heights, street wall, parking, greenery, character),
  `differences` (dimension, view, image, location, aspect, which has more, the rule), `metrics` (a
  fingerprint difference confirmed, contradicted or not visible, and where), `summary`. Free text names
  the areas `{A}` and `{B}`, which the report replaces with reference and generated (or the series ids
  for two references).
- **Repeats.** Three fresh sessions per pair by default. `verdict.json` has the identification rate
  (runs that picked the reference) and mean confidence, the median, range and scores of every rubric
  dimension, one similarity number (each run's mean over the dimensions, median over runs, and its
  spread), the differences merged across runs (same dimension and side, similar aspect or rule) and
  counted by the runs that reported them, and the fingerprint differences seen in the images.
- **Output.** `<out>/<pair>/runs/run-<n>.json` (assignment, model, brief and prompt hashes, raw answer,
  parsed answer or error, tokens) and `.log`, `verdict.json`, `verdict.md` (with the image paths), and
  `<out>/summary-<name>.json` and `.md` across the pairs. A rerun keeps runs already answered with the
  same brief, model and effort (`--fresh` asks again).

```
npm run judge -- --series <dir> --morphology <id> [--generated 3] [--runs 3] [--out <dir>]
npm run judge -- --series <dir> --pair <id>,<id> [--pair ...] --name <summary name>
```

## Acceptance

- Unit tests (`tests/bench/judge.test.ts`): pairing, the seeded alternating assignment, the leak-free
  table, parsing of recorded answers and failures, unblinding and aggregation with swapped sides, the
  finding merge, PNG stripping, a whole pair end to end with a recorded judge (nothing that names a
  series reaches it; answered runs are reused).
- A calibration on stand-in series (TASK-562's were not ready), reported in the PR: two references of
  one morphology, references of two morphologies, and references against TASK-556 drafts.
