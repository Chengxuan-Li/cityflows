import { expect, test } from 'vitest';
import { readGenerated } from '../../bench/gc-probe';
import { GENERATOR_VERSION, generateStreets } from '../../src/citygen/streets';
import { generatedImportOptions, labelGenerated } from '../../src/importers/generated';
import { importOsm } from '../../src/importers/osm';
import type { GeneratedCityOptions } from '../../src/schema';
import { makeGeneratedCity, withBusLines } from '../../src/ui/new-city/city';
import { limit } from '../timeouts';

// TASK-463 phase 2: `generate`'s bus lines over a generated city's stops, as the dialog makes it.

test(
  'T463 same seed, same plan bytes; headways listed, no U-turn in a group',
  () => {
    const options: GeneratedCityOptions = { pattern: 'organic', seed: 2, blocks: 9 };
    const first = readGenerated(options);
    const second = readGenerated(options);
    const plan = JSON.stringify(first.city.transit);
    expect(JSON.stringify(second.city.transit)).toBe(plan);
    const made = makeGeneratedCity(options);
    if (!made.ok) throw new Error('makeGeneratedCity made no city');
    expect(JSON.stringify(made.city.transit)).toBe(plan);
    expect(made.diagnostics.map((d) => d.code)).not.toContain('no_bus_lines');

    const reading = first.busLines;
    expect(reading.reason).toBeNull();
    expect(reading.lines).toBeGreaterThan(0);
    expect(reading.groupUturns).toBe(0);
    expect(reading.headwaysMin).toHaveLength(reading.lines);
    for (const line of Object.values(first.city.transit!.lines)) {
      expect(line.provenance?.source).toBe('generated');
      for (const pattern of line.patterns) {
        if (pattern.service.kind !== 'headway') throw new Error(`${line.name}: no headways`);
        expect(pattern.service.windows.length).toBeGreaterThan(0);
      }
    }
  },
  limit(120_000),
);

test(
  'T463 no usable stop: a reason, no line',
  () => {
    // The stop reader off: the poles stay in the XML, the city has no stop.
    const options: GeneratedCityOptions = { pattern: 'organic', seed: 2, blocks: 9 };
    const result = importOsm(generateStreets(options), generatedImportOptions());
    if (!result.ok) throw new Error('No city');
    const city = labelGenerated(result.city, { version: GENERATOR_VERSION, options });
    const { city: after, lines } = withBusLines(city, options.seed);
    expect(lines.reason).toBe('no_usable_stops');
    expect(lines.transit).toEqual({ set: {}, remove: {} });
    expect(Object.keys(after.transit?.lines ?? {})).toEqual([]);

    // Stops, but every line over them too short (`too_short`): the dialog's city says why.
    const small = makeGeneratedCity({ pattern: 'organic', seed: 1, blocks: 5 });
    if (!small.ok) throw new Error('No city');
    expect(Object.keys(small.city.transit!.stops).length).toBeGreaterThan(0);
    expect(Object.keys(small.city.transit!.lines)).toEqual([]);
    expect(small.diagnostics.filter((d) => d.code === 'no_bus_lines')).toHaveLength(1);
  },
  limit(120_000),
);
