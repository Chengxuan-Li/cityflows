import { expect, test } from 'vitest';
import { importGenerated } from '../../src/importers/generated';
import type { ImportMessage } from '../../src/importers/worker';
import { makeGeneratedCity } from '../../src/ui/new-city/city';
import { formOf, generatorOptions, type CityForm } from '../../src/ui/new-city/options';
import type { GenerateRequest } from '../../src/ui/new-city/worker';
import { limit } from '../timeouts';

// TASK-464: the dialog's worker makes the city `makeGeneratedCity` makes (TASK-463: with bus
// lines), through the message path (a structured clone, as postMessage copies it); the same form
// twice makes the same city; the United Kingdom drives on the left; the bus plan's switch.

const form: CityForm = {
  name: 'Ravoltburg',
  pattern: 'radial',
  blocks: 8,
  density: 80,
  river: true,
  country: 'gb',
  busPlan: true,
  seed: 3,
};

// The worker module sets `self.onmessage` once, on its first import.
const messages: ImportMessage[] = [];
const scope = {
  postMessage: (message: ImportMessage) => messages.push(structuredClone(message)),
  onmessage: null as ((event: { data: GenerateRequest }) => void) | null,
};

async function viaWorker(request: GenerateRequest) {
  Object.assign(globalThis, { self: scope });
  await import('../../src/ui/new-city/worker');
  messages.length = 0;
  scope.onmessage!({ data: structuredClone(request) });
  expect(messages.map((m) => m.type)).toEqual(['progress', 'result']);
  const last = messages.at(-1)!;
  if (last.type !== 'result' || !last.result.ok) throw new Error('The worker made no city');
  return last.result.city;
}

test(
  "T464 the worker's city equals makeGeneratedCity's",
  async () => {
    const request = { options: generatorOptions(form), busPlan: true };
    const city = await viaWorker(request);
    const direct = makeGeneratedCity(request.options);
    if (!direct.ok) throw new Error('makeGeneratedCity made no city');
    expect(JSON.stringify(city)).toBe(JSON.stringify(direct.city));
    expect(JSON.stringify(await viaWorker(request))).toBe(JSON.stringify(city));
    expect(city.geo!.source.kind).toBe('generated');
    // One Country: theme, side and country together.
    expect([city.drivingSide, city.markingTheme, city.country]).toEqual(['left', 'uk', 'gb']);
    // The bus plan: stops and lines, which an opened city reads back.
    expect(Object.keys(city.transit!.lines).length).toBeGreaterThan(0);
    expect(formOf({ ...city, name: form.name })).toEqual(form);
  },
  limit(60_000),
);

test(
  'T464 without the bus plan, importGenerated’s city',
  async () => {
    const request = { options: generatorOptions(form), busPlan: false };
    const city = await viaWorker(request);
    const direct = importGenerated(request.options);
    if (!direct.ok) throw new Error('importGenerated made no city');
    expect(JSON.stringify(city)).toBe(JSON.stringify(direct.city));
    expect(city.transit).toBeUndefined();
    expect(formOf({ ...city, name: form.name })).toEqual({ ...form, busPlan: false });
  },
  limit(60_000),
);
