import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { importGenerated } from '../../src/importers/generated';
import { compile } from '../../src/network';
import { limit } from '../timeouts';

// TASK-462: a generated city's people and their days repeat: the same options, imported twice,
// give the same population and the same agendas.

function day() {
  const result = importGenerated({ pattern: 'organic', seed: 5, blocks: 7, density: 80 });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  const compiled = compile(result.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  const scenario = defaultScenario('grid5x5', 5);
  scenario.demand.personsPerResident = 0.15;
  const persons = generatePopulation(result.city, scenario.demand);
  return { persons, trips: scheduleTrips(result.city, persons, scenario, compiled.compiled) };
}

test(
  'T462 the same options give the same population and agendas',
  () => {
    const first = day();
    expect(first.persons.length).toBeGreaterThan(1000);
    expect(first.trips.length).toBeGreaterThan(first.persons.length);
    expect(day()).toEqual(first);
  },
  limit(120_000),
);
