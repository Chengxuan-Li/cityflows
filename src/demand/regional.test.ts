import { expect, test } from 'vitest';
import { compile } from '../network';
import { defaultScenario } from '../fixtures/scenarios';
import { town } from '../fixtures/town';
import type { Vec2 } from '../geo/vec2';
import {
  DEFAULT_REGIONAL,
  gravityMatrix,
  regionalMatrix,
  regionalPersons,
  regionalPopulation,
  zonesOf,
  type DemandPlace,
  type DemandZone,
} from './regional';

const square = (x: number, y: number, size: number): Vec2[] => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

test('a point is in the first zone that holds it, holes left out', () => {
  const zones: DemandZone[] = [
    { id: 'a', name: 'A', rings: [square(0, 0, 100), square(40, 40, 20)] },
    { id: 'b', name: 'B', rings: [square(100, 0, 100)] },
  ];
  const of = zonesOf(zones, [
    { x: 10, y: 10 },
    { x: 50, y: 50 },
    { x: 150, y: 50 },
    { x: 300, y: 50 },
  ]);
  expect(Array.from(of)).toEqual([0, -1, 1, -1]);
});

test('the gravity matrix keeps its row and column totals', () => {
  const origins = [100, 300, 50];
  const destinations = [200, 100, 300];
  const f = Float64Array.from([1, 0.2, 0.05, 0.2, 1, 0.3, 0.05, 0.3, 1]);
  const t = gravityMatrix(origins, destinations, f, 200);
  const total = 450;
  for (let i = 0; i < 3; i++) {
    expect(t[i * 3]! + t[i * 3 + 1]! + t[i * 3 + 2]!).toBeCloseTo(origins[i]!, 6);
    expect(t[i]! + t[3 + i]! + t[6 + i]!).toBeCloseTo((destinations[i]! * total) / 600, 6);
  }
});

/** Two towns 30 km apart, each of homes and work places on a 500 m lattice in its zone, and a
 * gateway outside both. */
function twoTowns() {
  const places: DemandPlace[] = [];
  for (const [town, x0] of [
    ['w', 0],
    ['e', 30000],
  ] as const)
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        const centroid = { x: x0 + i * 500, y: j * 500 };
        places.push({
          id: `${town}h${i}${j}`,
          kind: 'residential',
          centroid,
          population: 400,
          jobs: 0,
        });
        places.push({
          id: `${town}w${i}${j}`,
          kind: 'work',
          centroid: { x: centroid.x + 250, y: centroid.y + 250 },
          population: 0,
          jobs: town === 'w' ? 600 : 200,
        });
      }
  places.push({
    id: 'g',
    kind: 'gateway',
    centroid: { x: 15000, y: 9000 },
    population: 300,
    jobs: 300,
  });
  const zones: DemandZone[] = [
    { id: 'W', name: 'West', rings: [square(-1000, -1000, 4000)] },
    { id: 'E', name: 'East', rings: [square(29000, -1000, 4000)] },
  ];
  return { places, zones };
}

const config = { seed: 3, personsPerResident: 0.5, carShare: 0.8, gravityScaleM: 5000 };
const always = () => true;

test('zones send their persons by the matrix and stay mostly at home', () => {
  const { places, zones } = twoTowns();
  const demand = regionalMatrix(places, zones, config.personsPerResident, DEFAULT_REGIONAL);
  expect(demand.zoneCount).toBe(3);
  expect(Array.from(demand.persons)).toEqual([3200, 3200, 150]);
  // The gateway is the outside.
  expect(demand.zoneOfPlace[places.length - 1]).toBe(2);
  const persons = regionalPersons(places, demand, config, always);
  expect(persons).toHaveLength(6550);
  const zoneOf = new Map(places.map((p, i) => [p.id, demand.zoneOfPlace[i]!]));
  const counts = new Array(9).fill(0);
  for (const p of persons) counts[zoneOf.get(p.homePlaceId)! * 3 + zoneOf.get(p.workPlaceId!)!]++;
  // The draws follow the matrix (within sampling noise), and 30 km apart few cross.
  for (let k = 0; k < 9; k++)
    expect(Math.abs(counts[k] - demand.matrix[k]!)).toBeLessThan(
      4 * Math.sqrt(demand.matrix[k]!) + 2,
    );
  expect(counts[0] / 3200).toBeGreaterThan(0.9);
  // East has a third of West's jobs per home: more of its persons leave than West's.
  expect(counts[3 * 1 + 0]).toBeGreaterThan(counts[0 * 3 + 1]);
});

test('the persons are a pure function of each home, whatever the batches', () => {
  const { places, zones } = twoTowns();
  const demand = regionalMatrix(places, zones, config.personsPerResident);
  const whole = regionalPersons(places, demand, config, always);
  const homes = places.map((_, i) => i);
  const odd = regionalPersons(
    places,
    demand,
    config,
    always,
    homes.filter((i) => i % 3 === 1),
  );
  const rest = regionalPersons(
    places,
    demand,
    config,
    always,
    homes.filter((i) => i % 3 !== 1),
  );
  const byId = new Map([...odd, ...rest].map((p) => [p.id, p]));
  expect(byId.size).toBe(whole.length);
  for (const p of whole) expect(byId.get(p.id)).toEqual(p);
  expect(regionalPersons(places, demand, config, always)).toEqual(whole);
  const other = regionalPersons(places, demand, { ...config, seed: 4 }, always);
  expect(other).not.toEqual(whole);
});

test('a work place the home cannot serve is drawn again among those it can', () => {
  const { places, zones } = twoTowns();
  const demand = regionalMatrix(places, zones, config.personsPerResident);
  const persons = regionalPersons(
    places,
    demand,
    config,
    (from, to) => [from, to].sort().join() !== 'eh00,ew00',
  );
  const fromEh00 = persons.filter((p) => p.homePlaceId === 'eh00');
  expect(fromEh00.length).toBeGreaterThan(0);
  expect(fromEh00.every((p) => p.workPlaceId !== 'ew00')).toBe(true);
});

test('the town: one zone over the whole place gives the app population size and households', () => {
  const city = town();
  const result = compile(city);
  if (!result.ok) throw new Error('town does not compile');
  const scenario = defaultScenario('town');
  const zone: DemandZone = { id: 'all', name: 'All', rings: [square(-1e5, -1e5, 2e5)] };
  const { persons, demand } = regionalPopulation(city, result.compiled, scenario.demand, [zone]);
  const expected = Object.values(city.places).reduce(
    (s, p) =>
      s +
      (p.kind === 'residential' || p.kind === 'gateway'
        ? Math.round(p.population * scenario.demand.personsPerResident)
        : 0),
    0,
  );
  expect(persons).toHaveLength(expected);
  expect(persons.every((p) => p.householdId.startsWith(`hh:${p.homePlaceId}:`))).toBe(true);
  expect(demand.persons[0]! + demand.persons[1]!).toBe(expected);
});
