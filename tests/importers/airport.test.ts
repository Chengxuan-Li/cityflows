import { describe, expect, test } from 'vitest';
import { importOsm } from '../../src/importers/osm';
import { shapeGap, standShape } from '../../src/importers/osm/airport';
import { codeAdmits } from '../../src/schema/aircraft';
import type { Airport } from '../../src/schema/airport';

// TASK-295: the airside importer on a small airport. A runway 09/27 (a displaced threshold at the
// 09 end, 45 m wide), a parallel taxiway A 55.6 m south of it joined by links B (10.5 m wide) and
// C, a runway hold on B and one mapped 7.6 m beside C, a stand with a lead-in way and one mapped as
// a node only, a gate in the terminal, an apron, and a road that shares a node with taxiway A and
// crosses the runway without one.

const nodes: [number, number, number, Record<string, string>?][] = [
  [1, 0.0, 51.5],
  [2, 0.001, 51.5],
  [3, 0.005, 51.5],
  [4, 0.009, 51.5],
  [5, 0.01, 51.5],
  [6, 0.001, 51.4995],
  [7, 0.009, 51.4995],
  [8, 0.004, 51.4995],
  [9, 0.0065, 51.4995],
  [
    10,
    0.001,
    51.4998,
    { aeroway: 'holding_position', 'holding_position:type': 'runway', ref: 'B1' },
  ],
  [11, 0.00911, 51.4998, { aeroway: 'holding_position', 'holding_position:type': 'runway' }],
  [12, 0.004, 51.4991],
  [13, 0.0045, 51.4991, { aeroway: 'parking_position', ref: '2' }],
  [14, 0.004, 51.4988, { aeroway: 'gate', ref: '1' }],
  [20, 0.0065, 51.498],
  [21, 0.0065, 51.501],
  [30, 0.003, 51.4985],
  [31, 0.006, 51.4985],
  [32, 0.006, 51.4989],
  [33, 0.003, 51.4989],
  [40, 0.0035, 51.499],
  [41, 0.0055, 51.499],
  [42, 0.0055, 51.4994],
  [43, 0.0035, 51.4994],
];
const ways: [number, number[], Record<string, string>][] = [
  [101, [1, 2], { aeroway: 'runway', runway: 'displaced_threshold', width: '45' }],
  [102, [2, 3, 4, 5], { aeroway: 'runway', ref: '09/27', width: '45', surface: 'asphalt' }],
  [103, [2, 10, 6], { aeroway: 'taxiway', ref: 'B', width: '10.5' }],
  [104, [4, 7], { aeroway: 'taxiway', ref: 'C' }],
  [105, [6, 8, 9, 7], { aeroway: 'taxiway', ref: 'A', width: '23' }],
  [106, [8, 12], { aeroway: 'parking_position', ref: '1' }],
  [107, [30, 31, 32, 33, 30], { aeroway: 'terminal', building: 'terminal', name: 'Main' }],
  [108, [40, 41, 42, 43, 40], { aeroway: 'apron' }],
  [109, [20, 9, 21], { highway: 'service' }],
];
const tags = (t: Record<string, string> = {}) =>
  Object.entries(t)
    .map(([k, v]) => `<tag k="${k}" v="${v}"/>`)
    .join('');
const osm = (points: typeof nodes, lines: typeof ways) =>
  `<osm version="0.6">${points
    .map(([id, lon, lat, t]) => `<node id="${id}" lat="${lat}" lon="${lon}">${tags(t)}</node>`)
    .join('')}${lines
    .map(
      ([id, nd, t]) =>
        `<way id="${id}">${nd.map((r) => `<nd ref="${r}"/>`).join('')}${tags(t)}</way>`,
    )
    .join('')}</osm>`;
const xml = osm(nodes, ways);

const imported = (input = xml) => {
  const result = importOsm(input, {
    importerVersion: '1',
    bbox: [-0.0005, 51.4975, 0.0105, 51.5015],
    terrain: false,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  return result;
};

test('TASK-399 merges overlapping helipad outlines and retains the largest pad and its centre', () => {
  const padNodes = [...nodes];
  const padWays = [...ways];
  for (const [id, x, y, width, height] of [
    [200, 0.004, 51.499, 0.0002, 0.0002],
    [210, 0.0041, 51.49895, 0.00005, 0.0001],
    [220, 0.0042, 51.499, 0.0002, 0.0002], // Shares an edge, not an area.
  ] as const) {
    const ring = [id, id + 1, id + 2, id + 3];
    padNodes.push(
      [ring[0]!, x, y],
      [ring[1]!, x + width, y],
      [ring[2]!, x + width, y + height],
      [ring[3]!, x, y + height],
    );
    padWays.push([id, [...ring, id], { aeroway: 'helipad' }]);
  }
  const { helipads, surfaces } = imported(osm(padNodes, padWays)).city.airport!;
  expect(Object.values(helipads).map(({ osmId }) => osmId)).toEqual([200, 220]);
  const large = surfaces.find(({ osmId }) => osmId === 200)!.rings[0]!;
  const pad = Object.values(helipads)[0]!;
  expect(pad.ring).toEqual(large);
  expect(pad.pos.x).toBeCloseTo((large[0]!.x + large[2]!.x) / 2);
  expect(pad.pos.y).toBeCloseTo((large[0]!.y + large[2]!.y) / 2);
  expect(surfaces.filter(({ kind }) => kind === 'helipad')).toHaveLength(3);
});

test('TASK-399 a helipad in a multipolygon hole does not overlap its paving', () => {
  const padNodes = [...nodes];
  const padWays = [...ways];
  for (const [id, x, y, size] of [
    [200, 0.004, 51.499, 0.0004],
    [210, 0.0041, 51.4991, 0.0002],
    [220, 0.00415, 51.49915, 0.0001],
  ] as const) {
    padNodes.push(
      [id, x, y],
      [id + 1, x + size, y],
      [id + 2, x + size, y + size],
      [id + 3, x, y + size],
    );
    padWays.push([id, [id, id + 1, id + 2, id + 3, id], id === 220 ? { aeroway: 'helipad' } : {}]);
  }
  const relation =
    '<relation id="230"><member type="way" ref="200" role="outer"/>' +
    '<member type="way" ref="210" role="inner"/><tag k="type" v="multipolygon"/>' +
    '<tag k="aeroway" v="helipad"/></relation>';
  const { helipads } = imported(osm(padNodes, padWays).replace('</osm>', `${relation}</osm>`)).city
    .airport!;
  expect(
    Object.values(helipads)
      .map(({ osmId }) => osmId)
      .sort(),
  ).toEqual([220, 230]);
});

/** Nodes reachable from `start` over the airside graph. */
function reachable(airport: Airport, start: string) {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const at = queue.pop()!;
    for (const edge of Object.values(airport.edges))
      for (const [a, b] of [
        [edge.from, edge.to],
        [edge.to, edge.from],
      ])
        if (a === at && !seen.has(b!)) {
          seen.add(b!);
          queue.push(b!);
        }
  }
  return seen;
}

describe('TASK-295 airside import', () => {
  const { city, diagnostics } = imported();
  const airport = city.airport!;
  const edges = Object.values(airport.edges);
  const byOsm = (id: number) => edges.filter((e) => e.provenance.osmIds?.includes(id));

  test('reads the airport into the schema', () => {
    expect(airport).toBeDefined();
    expect(Object.keys(airport.runways)).toHaveLength(1);
    expect(Object.values(airport.terminals).map((t) => [t.name, t.group])).toEqual([['Main', 0]]);
    expect(Object.values(airport.gates).map((g) => [g.ref, g.terminal])).toEqual([
      ['1', Object.keys(airport.terminals)[0]],
    ]);
    expect(airport.surfaces.map((s) => s.kind)).toEqual(['apron']);
    expect(diagnostics.filter((d) => d.code.startsWith('airport_'))).toEqual([]);
  });

  test('splits edges at shared nodes, holds, stands and road nodes', () => {
    expect(edges.filter((e) => e.kind === 'runway')).toHaveLength(3);
    // Taxiway A: at link B's node, the stand's lead-in root, the generated root of stand 2 and
    // the road's node, and link C's node.
    expect(byOsm(105).filter((e) => e.kind === 'taxiway')).toHaveLength(4);
    expect(byOsm(103)).toHaveLength(2);
    expect(byOsm(104)).toHaveLength(2);
    for (const edge of edges) {
      expect(edge.line[0]).toEqual(airport.nodes[edge.from]!.pos);
      expect(edge.line.at(-1)).toEqual(airport.nodes[edge.to]!.pos);
    }
  });

  test('a runway runs from end to end, with its displaced threshold', () => {
    const runway = Object.values(airport.runways)[0]!;
    expect(runway.ref).toBe('09/27');
    expect(runway.ends.map((e) => e.designator)).toEqual(['09', '27']);
    expect(airport.nodes[runway.ends[0].node]!.osmId).toBe(1);
    expect(airport.nodes[runway.ends[0].threshold.node]!.osmId).toBe(2);
    expect(runway.ends[0].displacedM).toBeCloseTo(69.4, 0);
    expect(runway.ends[1].threshold.node).toBe(runway.ends[1].node);
    expect(runway.ends[0].heading).toBeCloseTo(0, 3);
    expect(Math.abs(runway.ends[1].heading)).toBeCloseTo(Math.PI, 3);
    let at = runway.ends[0].node;
    for (const id of runway.edges) {
      expect(airport.edges[id]!.from).toBe(at);
      at = airport.edges[id]!.to;
    }
    expect(at).toBe(runway.ends[1].node);
    expect(runway.lengthM).toBeCloseTo(694, -1);
    expect(runway.maxCode).toBe('F');
  });

  test('an unjoined stand and holding position get generated joins', () => {
    const holds = Object.values(airport.holdingPositions);
    expect(holds.map((h) => [h.ref, h.kind, h.side, h.provenance.source])).toEqual([
      ['B1', 'runway', 'right', 'osm'],
      [undefined, 'runway', 'right', 'generated'],
    ]);
    const runwayId = Object.keys(airport.runways)[0];
    for (const hold of holds) {
      expect(hold.runway).toBe(runwayId);
      const toward = airport.edges[hold.toward!]!;
      expect([toward.from, toward.to]).toContain(hold.node);
    }
    expect(airport.nodes[holds[1]!.node]!.provenance.source).toBe('generated');
    const stands = Object.values(airport.stands);
    expect(stands.map((s) => [s.ref, s.kind, s.leadIn.length])).toEqual([
      ['1', 'contact', 1],
      ['2', 'remote', 1],
    ]);
    const generated = airport.edges[stands[1]!.leadIn[0]!]!;
    expect([generated.kind, generated.provenance.source, generated.stand]).toEqual([
      'lead_in',
      'generated',
      stands[1]!.id,
    ]);
    expect(polyLength(generated.line)).toBeCloseTo(44.5, 0);
    expect(stands[0]!.heading).toBeCloseTo(Math.PI / 2, 3);
    expect(stands[0]!.gate).toBe(Object.keys(airport.gates)[0]);
    // Every stand reaches the runway on the graph.
    const runwayNodes = new Set(
      edges.filter((e) => e.kind === 'runway').flatMap((e) => [e.from, e.to]),
    );
    for (const stand of stands) {
      const root = airport.edges[stand.leadIn[0]!]!.from;
      expect([...reachable(airport, root)].some((n) => runwayNodes.has(n))).toBe(true);
    }
  });

  test('code limits from width and spacing', () => {
    // A is 23 m wide (E) but 55.6 m from the parallel runway: C (44 m) not D (63 m).
    expect(new Set(byOsm(105).map((e) => e.maxCode))).toEqual(new Set(['C']));
    expect(byOsm(105).map((e) => e.widthM)).toEqual([23, 23, 23, 23]);
    // Link B is 10.5 m wide: B. Link C is unmapped, clear of everything: F, at F's width.
    expect(new Set(byOsm(103).map((e) => e.maxCode))).toEqual(new Set(['B']));
    expect(byOsm(104).map((e) => [e.maxCode, e.widthM, e.provenance.inferred])).toEqual([
      ['F', 25, ['widthM', 'maxCode']],
      ['F', 25, ['widthM', 'maxCode']],
    ]);
    // The stands are 34.7 m apart nose-in: a code B aircraft (24 m) keeps 3 m, a code C one
    // (36 m) not 4.5 m; their lead-ins take their code.
    const stands = Object.values(airport.stands);
    expect(stands.map((s) => s.maxCode)).toEqual(['B', 'B']);
    for (const stand of stands)
      for (const id of stand.leadIn) expect(airport.edges[id]!.maxCode).toBe('B');
    expect(['A', 'B', 'C'].map((code) => codeAdmits('B', code as 'A'))).toEqual([
      true,
      true,
      false,
    ]);
    // Angled stands stagger their wings: 43 m apart along a row, nose 50 degrees off it.
    const angle = (-40 * Math.PI) / 180;
    const a = standShape({ x: 0, y: 0 }, angle, 'C'),
      b = standShape({ x: 43, y: 0 }, angle, 'C');
    expect(shapeGap(a, b)).toBeGreaterThan(4.5);
  });

  test('records roads crossing the airside at grade', () => {
    const crossings = airport.roadCrossings.map((c) => [
      airport.edges[c.edge]!.kind,
      c.osmId,
      c.roadOsmIds,
      c.roads.length,
    ]);
    expect(crossings).toEqual([
      ['taxiway', 9, [109], 2],
      ['runway', undefined, [109], 2],
    ]);
    for (const crossing of airport.roadCrossings)
      for (const road of crossing.roads) expect(city.roads[road]).toBeDefined();
  });

  test('a city without aeroway features has no airport section', () => {
    const plain = importOsm(xml.replace(/<tag k="aeroway" v="[^"]*"\/>/g, ''), {
      importerVersion: '1',
      bbox: [-0.0005, 51.4975, 0.0105, 51.5015],
      terrain: false,
    });
    expect(plain.ok && 'airport' in plain.city).toBe(false);
    expect(plain.ok).toBe(true);
  });
});

test('imports jet bridge lines from the terminal end and associates the apron end with a stand', () => {
  const { city } = imported(
    osm(
      [...nodes, [50, 0.0041, 51.499], [51, 0.0043, 51.49907], [52, 0.00446, 51.49907]],
      [
        ...ways,
        [110, [51, 50, 14], { aeroway: 'jet_bridge' }],
        [111, [32, 52], { aeroway: 'jet_bridge' }],
        [112, [14, 999, 51], { aeroway: 'jet_bridge' }],
      ],
    ),
  );
  const airport = city.airport!;
  const [first, second] = airport.jetBridges!;
  expect(airport.jetBridges).toHaveLength(2);
  expect(first).toMatchObject({
    osmId: 110,
    line: [expect.anything(), expect.anything(), expect.anything()],
  });
  expect(first!.line[0]).toEqual(Object.values(airport.gates)[0]!.pos);
  expect(airport.stands[first!.stand!]?.ref).toBe('1');
  expect(second!.line[0]).toEqual(Object.values(airport.terminals)[0]!.rings[0]![2]);
  expect(airport.stands[second!.stand!]?.ref).toBe('2');
});

test('splits a same-layer runway crossing at one shared node and preserves both chains', () => {
  const { city } = imported(
    osm(
      [...nodes, [50, 0.005, 51.499], [51, 0.005, 51.501]],
      [...ways, [110, [50, 51], { aeroway: 'runway', ref: '18/36' }]],
    ),
  );
  const airport = city.airport!;
  const [eastWest, northSouth] = Object.values(airport.runways);
  const middle = airport.edges[northSouth!.edges[0]!]!.to;
  expect(northSouth!.edges).toHaveLength(2);
  expect(eastWest!.edges.some((id) => airport.edges[id]!.from === middle)).toBe(true);

  const raised = imported(
    osm(
      [...nodes, [50, 0.005, 51.499], [51, 0.005, 51.501]],
      [...ways, [110, [50, 51], { aeroway: 'runway', ref: '18/36', layer: '1' }]],
    ),
  ).city.airport!;
  expect(Object.values(raised.runways)[1]!.edges).toHaveLength(1);
});

test('uses the inner end of the whole displaced-threshold way even when split', () => {
  const { city } = imported(
    osm(
      [...nodes, [50, 0.0004, 51.5, { aeroway: 'turn_pad' }]],
      ways.map(([id, nd, tag]) => [id, id === 101 ? [1, 50, 2] : nd, tag]),
    ),
  );
  const airport = city.airport!;
  const end = Object.values(airport.runways)[0]!.ends[0];
  expect(airport.nodes[end.threshold.node]!.osmId).toBe(2);
  expect(end.displacedM).toBeCloseTo(69.4, 0);
});

test('repairs a short dangling taxilane join without bridging an unmapped apron', () => {
  const { city } = imported(
    osm(
      [
        ...nodes,
        [50, 0.007, 51.49952],
        [51, 0.007, 51.4997],
        [52, 0.0074, 51.4997],
        [53, 0.003, 51.49975],
        [54, 0.003, 51.4999],
      ],
      [
        ...ways,
        [110, [50, 51], { aeroway: 'taxilane' }],
        [111, [51, 52], { aeroway: 'parking_position', ref: '3' }],
        [112, [53, 54], { aeroway: 'taxilane' }],
      ],
    ),
  );
  const airport = city.airport!;
  const runway = Object.values(airport.runways)[0]!;
  const connected = reachable(airport, runway.ends[0].node);
  expect(connected.has(Object.values(airport.nodes).find((n) => n.osmId === 51)!.id)).toBe(true);
  expect(connected.has(Object.values(airport.nodes).find((n) => n.osmId === 53)!.id)).toBe(false);
  expect(
    Object.values(airport.edges).filter(
      (e) => e.kind === 'taxilane' && e.provenance.source === 'generated',
    ),
  ).toHaveLength(1);
});

test('bounds an unmapped taxi width by the largest runway code at the airport', () => {
  const { city } = imported(xml.replaceAll('k="width" v="45"', 'k="width" v="30"'));
  const edges = Object.values(city.airport!.edges).filter((e) => e.ref === 'C');
  expect(edges.map((e) => [e.maxCode, e.widthM])).toEqual([
    ['C', 15],
    ['C', 15],
  ]);
});

test('clearance limits two parallel taxilanes even where a short link joins them', () => {
  const { city } = imported(
    osm(
      [
        [1, 0.001, 51.5],
        [2, 0.009, 51.5],
        [3, 0.004, 51.5],
        [4, 0.004, 51.499],
        [5, 0.00475, 51.499],
        [6, 0.004, 51.4986],
        [7, 0.00475, 51.4986],
        [20, 0.0065, 51.498],
        [21, 0.0065, 51.501],
      ],
      [
        [101, [1, 3, 2], { aeroway: 'runway', ref: '09/27', width: '45' }],
        [102, [3, 4], { aeroway: 'taxiway' }],
        [103, [4, 5], { aeroway: 'taxilane' }],
        [104, [6, 7], { aeroway: 'taxilane' }],
        [105, [4, 6], { aeroway: 'taxiway' }],
        [109, [20, 21], { highway: 'service' }],
      ],
    ),
  );
  const lanes = Object.values(city.airport!.edges).filter((e) => e.kind === 'taxilane');
  expect(lanes.map((lane) => [lane.maxCode, lane.widthM])).toEqual([
    ['C', 15],
    ['C', 15],
  ]);
});

test('keeps closed helipads and a helicopter runway with its mapped designators', () => {
  const { city } = imported(
    osm(
      [...nodes, [50, 0.002, 51.499], [51, 0.002, 51.4995]],
      [
        ...ways,
        [110, [40, 41, 42, 43, 40], { aeroway: 'helipad', ref: 'H1' }],
        [111, [50, 51], { aeroway: 'runway', ref: 'H01/H19' }],
      ],
    ),
  );
  expect(Object.values(city.airport!.helipads)[0]?.ref).toBe('H1');
  const lane = Object.values(city.airport!.runways)[1]!;
  expect(lane.ends.map((e) => e.designator)).toEqual(['H01', 'H19']);
  expect(lane.maxCode).toBeNull();
});

function polyLength(line: { x: number; y: number }[]) {
  let sum = 0;
  for (let i = 1; i < line.length; i++)
    sum += Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y);
  return sum;
}
