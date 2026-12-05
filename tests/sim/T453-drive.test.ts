import { expect, test } from 'vitest';
import { openFreiburg } from '../../bench/freiburg';
import type { City } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';
import { scenario, setup } from './fixtures';

test(
  'each Freiburg line is driven once over its path without a detour',
  () =>
    openFreiburg().then(({ city: bundled }) => {
      const city: City = structuredClone(bundled);
      const lines = Object.values(city.transit!.lines).filter(({ mode }) => mode === 'bus');
      expect(lines.length).toBeGreaterThan(0);
      const startS = 7 * 3600;
      for (const line of lines)
        line.patterns.forEach((pattern, i) => {
          pattern.service = { kind: 'trips', departS: [startS + 600 + i * 3600] };
        });
      const compiled = setup(city);
      const engine = createEngine();
      engine.load({
        compiled,
        scenario: { ...scenario(), startS, endS: startS + 3 * 3600 },
        trips: [],
        busService: true,
      });
      const open = () =>
        engine.busRuns().some(({ state }) => state === 'waiting' || state === 'running');
      while (open() && engine.timeS < startS + 3 * 3600) engine.step(100);
      const { ledger, ...buses } = engine.metrics().buses!;
      const patterns = lines.flatMap((line) => line.patterns);
      expect(ledger).toMatchObject({
        runs: patterns.length,
        done: patterns.length,
        cancelled: 0,
        served: patterns.reduce((sum, { stops }) => sum + stops.length, 0),
        skipped: 0,
        open: 0,
      });
      expect(buses).toMatchObject({ cancelled: {}, skipped: {}, detours: {} });
      // No bus without the service.
      const off = createEngine();
      off.load({
        compiled,
        scenario: { ...scenario(), startS, endS: startS + 3 * 3600 },
        trips: [],
      });
      off.step(6000);
      expect(off.metrics().buses).toBeUndefined();
      expect(off.snapshot().count).toBe(0);
    }),
  limit(120_000),
);
