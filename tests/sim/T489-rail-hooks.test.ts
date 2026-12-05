import { expect, test } from 'vitest';
import { runDay, type DayOptions } from '../../bench/day-run';
import { createEditor } from '../../src/editor';
import type { CompiledCity } from '../../src/network';
import { transitTown } from '../../src/fixtures/transit-plan';
import { SERVICE_DAY_S, type Disruption } from '../../src/schema';
import type { createEngine } from '../../src/sim/engine';
import { setup } from './fixtures';

// TASK-489: the plan's disruptions reach the stateful trains of a day run, at load and by a live
// edit, and an edit of the disruptions alone leaves the run as it was.

type Engine = ReturnType<typeof createEngine>;
const options: DayOptions = {
  city: 'transit',
  scale: 0.5,
  seed: 1,
  fromH: 7,
  toH: 8,
  choice: true,
  buses: true,
  trains: 'stateful',
};

/** The transit town with its tram line on its tracks: there along them and back, every 6 min. */
function railTown(disruptions: Disruption[] = []) {
  const { city, lines } = transitTown();
  const nodes = Object.keys(city.rail!.nodes);
  const tracks = Object.keys(city.rail!.tracks);
  const tram = city.transit.lines[lines.tram]!;
  tram.patterns.forEach((pattern, i) => {
    pattern.path = {
      kind: 'rail',
      over: i ? { from: nodes.at(-1)!, tracks: tracks.toReversed() } : { from: nodes[0]!, tracks },
    };
    pattern.service = {
      kind: 'headway',
      windows: [{ fromS: 0, toS: SERVICE_DAY_S, headwayS: 360 }],
    };
  });
  const east = tram.patterns[0]!.stops[1]!.stop;
  if (disruptions.length) city.transit.disruptions = disruptions;
  // With the parking the editor adds, so that its compiled city is the run's (`createEditor`).
  return { city: createEditor(city).city, tram: tram.id, east, middle: tracks[1]! };
}

/** Per sampled second, the trains' longest stand at a stop and how many stand for a closed track. */
function watched(
  disruptions: Disruption[] = [],
  edit?: { atS: number; disruption: Disruption; recompiled?: boolean },
  changes: Partial<DayOptions> = {},
) {
  const { city } = railTown(disruptions);
  let tick = 0;
  type Edited = { given: CompiledCity; next: CompiledCity };
  let edited = null as Edited | null;
  let longestStopS = 0;
  let closedS = 0;
  const run = runDay(city, { ...options, ...changes }, Infinity, (engine: Engine, compiled) => {
    if (edit && !edited && engine.timeS >= edit.atS - 1e-6) {
      const editor = createEditor(city, { ok: true, compiled, diagnostics: [] });
      const result = editor.apply({ kind: 'setDisruption', disruption: edit.disruption });
      if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
      // `recompiled`: the same city compiled anew, as every edit was before TASK-489.
      const next = edit.recompiled ? setup(editor.city) : editor.compiled;
      edited = { given: compiled, next };
      engine.patch(next);
    }
    if (++tick % 10) return;
    for (const run of engine.snapshot().rail?.runs ?? []) {
      if (run.held?.cause === 'closed') closedS++;
      if (run.held?.cause === 'stop' && run.stoodS !== null)
        longestStopS = Math.max(longestStopS, engine.timeS - run.stoodS);
    }
  });
  if (!run.finished) throw new Error('cut');
  return { run, longestStopS, closedS, edited: edited as Edited | null };
}

const { tram, east, middle } = railTown();
const window = { fromS: 7.3 * 3600, toS: 7.3 * 3600 + 300 };
const closed: Disruption = { kind: 'blockTrack', track: middle, ...window };
const dwell: Disruption = { kind: 'dwell', line: tram, stop: east, extraS: 120, ...window };
/** A window after the run's end: an edit that acts on nothing. */
const after = { fromS: 20 * 3600, toS: 21 * 3600 };

test('T489 a closed track and an extra dwell hold the stateful trains of a day run', () => {
  const plain = watched();
  expect(plain.closedS).toBe(0);
  expect(plain.longestStopS).toBeLessThan(40);
  expect(plain.run.transit!.trains!.entered).toBeGreaterThan(10);

  for (const disruption of [closed, dwell]) {
    // In the plan as it loads, and set by a live edit before the window.
    const loaded = watched([disruption]);
    const live = watched([], { atS: 7.2 * 3600, disruption });
    for (const { run, closedS, longestStopS } of [loaded, live]) {
      if (disruption.kind === 'blockTrack') {
        expect(closedS).toBeGreaterThan(60);
        expect(longestStopS).toBeLessThan(40);
      } else {
        expect(closedS).toBe(0);
        expect(longestStopS).toBeGreaterThan(140);
        expect(longestStopS).toBeLessThan(160);
      }
      expect(run.stateHash).not.toBe(plain.run.stateHash);
      expect(run.transit!.trains!.stands.every(({ s }) => s < 1800)).toBe(true);
    }
    // Before the edit the same run, and afterwards the one with the disruption from the start.
    expect(live.run.hours.map((h) => h.stateHash)).toEqual(
      loaded.run.hours.map((h) => h.stateHash),
    );
  }
});

test('T489 an edit of the disruptions alone leaves the run as it was', () => {
  // Busier and longer: there the same edit through the whole patch changes the run.
  const busy = { scale: 1, toH: 9 };
  const atS = 7.5 * 3600;
  const plain = watched([], undefined, busy);
  const hashes = (r: typeof plain) => r.run.hours.map((h) => h.stateHash);
  const closeStop: Disruption = { kind: 'closeStop', stop: east, ...after };
  for (const disruption of [closeStop, { ...closed, ...after }, { ...dwell, ...after }]) {
    const control = watched([], { atS, disruption }, busy);
    const { given, next } = control.edited!;
    expect(next).not.toBe(given);
    expect(next.roads).toBe(given.roads);
    expect(next.transit!.stops).toBe(given.transit!.stops);
    expect(next.transit!.disruptions).toEqual([disruption]);
    expect(hashes(control)).toEqual(hashes(plain));
    expect(control.run.transit).toEqual(plain.run.transit);
  }
  const recompiled = watched([], { atS, disruption: closeStop, recompiled: true }, busy);
  expect(hashes(recompiled)).not.toEqual(hashes(plain));
});
