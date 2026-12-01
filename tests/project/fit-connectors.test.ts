import { expect, test } from 'vitest';
import { town } from '../../src/fixtures/town';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { createEditor } from '../../src/editor';
import { compile } from '../../src/network';
import { compileOpened } from '../../src/project/fit-connectors';
import { openProject } from '../../src/project/open';
import { saveProject } from '../../src/project/save';
import { restoreBaseline, saveBaseline } from '../../src/project/scenarios';
import { scenarioSchema, type City } from '../../src/schema';

const lengths = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const { lanes, index } = result.compiled;
  return (c: { roadId: string; lane: number }) =>
    lanes[index.lane.get(`${c.roadId}#${c.lane}` as never)!]!.lengthM;
};

// TASK-431: a saved project's connectors past the end of a lane the compiler now lays out shorter.
test('a saved place connector past its lane end opens at the end, with a warning', async () => {
  const city = town();
  const length = lengths(city);
  const place = Object.values(city.places).find((p) => p.connectors.length)!;
  const connector = place.connectors[0]!;
  connector.positionM = length(connector) + 20;
  const opened = await openProject(
    await saveProject({ city, scenarios: [scenarioSchema.parse(defaultScenario('town'))] }),
  );
  if (!opened.ok) throw new Error(opened.error);
  const before = structuredClone(opened.project.city);
  expect(compile(before).ok).toBe(false);
  const result = compileOpened(opened.project.city);
  expect(result.validation.ok).toBe(true);
  expect(result.moved.map((d) => [d.severity, d.code, d.refs[0]])).toEqual([
    ['warning', 'connector_moved', connector.id],
  ]);
  expect(result.validation.diagnostics).toContainEqual(result.moved[0]);
  // That connector alone moved.
  before.places[place.id]!.connectors[0]!.positionM = length(connector);
  expect(result.city).toEqual(before);
});

test('a city that compiles, and one with another error, open as they are', () => {
  const city = town();
  expect(compileOpened(city).city).toBe(city);
  const broken = structuredClone(city);
  Object.values(broken.places).find((p) => p.connectors.length)!.connectors[0]!.lane = 9;
  const result = compileOpened(broken);
  expect(result.validation.ok).toBe(false);
  expect(result.city).toBe(broken);
});

// The baseline's lanes are its own: the city beside it may need no fitting.
test('a baseline with a connector past its lane end restores beside a city without one', () => {
  const city = town();
  const baseline = saveBaseline(city, scenarioSchema.parse(defaultScenario('town')));
  const place = Object.values(baseline.city.places).find((p) => p.connectors.length)!;
  const connector = place.connectors[0]!;
  const length = lengths(city)(connector);
  connector.positionM = length + 20;
  const editor = createEditor(city);
  const result = restoreBaseline(editor, baseline);
  expect(result.ok).toBe(true);
  expect(
    result.diagnostics.filter((d) => d.code === 'connector_moved').map((d) => d.refs[0]),
  ).toEqual([connector.id]);
  expect(editor.city.places[place.id]!.connectors[0]!.positionM).toBe(length);
  // A baseline with another error stays rejected.
  connector.lane = 9;
  expect(restoreBaseline(editor, baseline).ok).toBe(false);
});
