# TASK-527 — Build channels: the public site shows finished features only

Status: built 2026-12-13 (Claude subagent), branch `task/527-channels` from main `db3b7722`; not merged (the lead
reviews). Owner request of 2026-12-12 (UI redesign, "hide unfinished, public vs preview"); TASK-528 publishes latest
main at `/preview/` and sets the variable below.

**Goal.** One list in code decides what the public site shows. `VITE_CITYFLOWS_CHANNEL=public` builds the public
site; unset or any other value is the preview channel, which shows every feature (dev, tests and today's builds are
unchanged) and a small square "Preview" badge beside the city name (tooltip "Latest main: unfinished features shown").

## Rules

1. The list is `src/ui/features.ts`: each gated feature with the channels it shows on, and `featureEnabled(id)`. A
   feature the owner calls finished moves to `'public'`; its gates can then go.
2. Public hides (owner-approved list): generate; test layouts; import; open and save (Export stays); undo and redo;
   editing (the toolbox, tool keys and options, every edit control in the inspector, map handles and box selection,
   Delete, the replace question, the edit notices); the Bus lines, Demand, Compare and Validation sections with the
   Comparison road usage and Disconnected roads layers; developer tools; the marking style. Read-only details (names,
   figures, routes, departures, the signal timeline and phase schematic, person and rider links) stay.
3. Hidden means unreachable: gated where it renders or registers. A hidden command is not in the command list, so the
   toolbar, the command menu, the shortcut sheet and the keys all lose it; `?debug` does nothing; `?city=` naming a
   test layout opens Freiburg; onboarding hints about a hidden feature are skipped (not rewritten).
4. No component is forked or duplicated and nothing is restyled, except that the run controls take the hidden
   toolbox's centre place in the toolbar; the simulation, network and importers are untouched.

In scope: `src/ui/features.ts`, the gates in `src/ui` (`commands.ts`, `top-bar.tsx`, `App.tsx`, `sidebar.tsx`,
`layers.tsx`, `run-bar.tsx`, `onboarding.tsx`, `lighting-store.ts`, `visual-quality.tsx`, `tools/select.tsx`, the
inspectors), `src/main.tsx` (`?city=`), `src/ui/app.css` (the badge), `tests/ui/T527-features.test.ts`,
`tests/e2e/qa-production.spec.ts` and `playwright.config.ts` (the Pages build is the public channel).

## Result

- `tests/ui/T527-features.test.ts`: the channel reading (public only for `public`), preview enables all, public
  disables exactly the list; the top bar rendered under each channel (unset, unknown, public) and the command ids.
- `qa-production.spec.ts` (T527 case, the production project of the full suite): the public Pages build has no
  toolbox, Import, Open, Save, Undo or Redo, no badge, no Demand, Bus lines, Compare or Debug section, no developer
  switch; a first visit gets 5 of the 8 hints; `?debug` and the command menu reach nothing hidden; Freiburg opens and
  plays.
- `npm run check` green; `test:e2e:light` 80 passed; the production project 2 passed. Screenshots of the public and
  preview builds (Freiburg, a clicked street): `D:/cityflows-wt/527-channels-shots/`.
- Not hidden cleanly: a roundabout shows only its title on public (its radius and lanes exist only as edit fields);
  the hint "Restart to replay the day with your edits" is skipped with the editing hints though its button stays.
