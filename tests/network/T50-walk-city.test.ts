import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { createWalkRouter } from '../../src/routing/walk';
import { walkGeometry } from '../../src/render/walk-geometry';
import { tierCities } from '../tier';

test.each(tierCities(['munich-donnersberger', 'sindelfingen-a81']))(
  'T50 %s walk counts, reachability and render geometry',
  (name) => {
    const imported = importOsmCached(readFileSync(`fixtures/osm/${name}.osm`, 'utf8'), {
      importerVersion: '1',
      terrain: false,
    });
    if (!imported.ok) throw new Error('import failed');
    const start = performance.now(),
      result = compile(imported.city),
      compileMs = performance.now() - start;
    if (!result.ok) throw new Error('compile failed');
    // TASK-124 changes car connectors; T61 separately pins the unchanged lanes/movements.
    // TASK-131 keeps OSM geometry (no node merges, junction groups): lanes, movements and
    // connectors move, and place/parking ids shift (main's p:1731, p:1379, pk:1453 and p:1407
    // are p:1724, p:1374, pk:1452 and p:1402, same OSM ways and capacity).
    // Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
    // and e4654d8 (merging lanes kept on a group's inner roads).
    const { lanes, movements, connectors } = result.compiled;
    expect(
      createHash('sha256').update(JSON.stringify({ lanes, movements, connectors })).digest('hex'),
    ).toBe(
      name.startsWith('munich')
        ? // TASK-152, TASK-156 and TASK-164 append 87 + 22 + 17 Munich bay departure connectors (lane connector lists too); with them
          // removed every pin equals 3e9951a's.
          // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
          // TASK-190: no bay under 4.5 m of a ramp: Munich pk:2050 and pk:2056 lose 2 + 4 bays, so their capacities and every
          // later parking space and connector index move; with the bays restored every pin equals 9680f36's.
          // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
          // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
          // TASK-290: Munich's compiled garage connector c:1911 moves from r:1071 to r:1070.
          // TASK-437: Munich's four lanes into n:635 stop 0.06 to 0.93 m farther back.
          // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
          // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
          // TASK-447 rule H: bays that reached a lane move clear of it, within a mapped area, or go.
          // TASK-447 merged on main 76de5daa: main's Munich geometry with the parking rules (4, H, G, F) on top.
          // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888); bays stand up to the lots' own junction corners, clear of their circulation.
          // TASK-503: lot bays a turning van's body sweeps are left out (lot capacities follow).
          // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (8 Munich nodes) on 497's side room and 503's bays.
          '296e53c7440f2c474ebbe65cc85ebe0736e9061d57fa08300d84e04c311d42c9'
        : // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
          // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
          // TASK-290: Sindelfingen's compiled garage connector c:1449 moves from r:97 to r:954.
          // TASK-294: lot pk:1490, reached only through the works' private roads, gains its bay departures.
          // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
          // TASK-351: Entenseestraße's loop joins the circulation core; p:1408, p:1410 move onto it.
          // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
          // TASK-254: the A 81's `placement=right_of:1` (r:464, r:1252, r:1254 set 1.75 m right).
          // TASK-471: six stop lines move back where a waiting car stood in another road's lane.
          // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
          // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
          // TASK-471 leftovers: moved lines keep off crossings, behind the node too, at one line.
          // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
          // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
          // TASK-447 rule 4: lots pk:1497 and pk:1498 join service roads at their level, not tunnels below.
          // TASK-447 merged on main 76de5daa: main's Sindelfingen geometry with the parking rules (4, H, G, F) on top.
          // TASK-432: lot aisle corners take 1.5 m curbs; bays stand up to a lot's own junction corners.
          // TASK-497: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room (r:1058's outer lane opens 2.5 m on).
          // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (4 Sindelfingen nodes) on 497's side room and 503's bays.
          // Car exits found with the city's own gateways: lot pk:1477's ways move from r:1553 to r:499, where cars can leave.
          '24762ee54cb846d73da1e5fc6af36f57e408e779f09a68a72497c6fb13155550',
    );
    const g = result.compiled.walk;
    const expected = name.startsWith('munich')
      ? { footway: 2125, living_street: 32, steps: 72, path: 982, pedestrian: 42, crossing: 170 }
      : { footway: 120, path: 139, crossing: 16, steps: 4 };
    const counts: Record<string, number> = {};
    for (const link of Object.values(imported.city.walk!.links))
      counts[link.kind] = (counts[link.kind] ?? 0) + 1;
    for (const [kind, count] of Object.entries(expected)) {
      expect(counts[kind]).toBeGreaterThanOrEqual(count * 0.9);
      expect(counts[kind]).toBeLessThanOrEqual(count * 1.1);
    }
    const entrances = Object.values(imported.city.walk!.nodes).filter((n) => n.entrance).length;
    const doors = name.startsWith('munich') ? 348 : 5;
    expect(entrances).toBeGreaterThanOrEqual(doors * 0.9);
    expect(entrances).toBeLessThanOrEqual(doors * 1.1);
    const central = name.startsWith('munich') ? 'p:1724' : 'p:1374';
    const seen = new Set(g.places.get(central)),
      queue = [...seen];
    for (const i of queue)
      for (const j of g.nodes[i]!.links) {
        const l = g.links[j]!,
          n = l.from === i ? l.to : l.from;
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    const places = Object.values(imported.city.places).filter((p) => p.population || p.jobs);
    const missing = places
      .filter((p) => !g.places.get(p.id)?.some((i) => seen.has(i)))
      .map((p) => p.id);
    const router = createWalkRouter(g),
      queryStart = performance.now();
    if (name.startsWith('sindelfingen')) {
      const garage = result.compiled.parking.find((p) => p.id === 'pk:1452')!;
      const connector = connectors.find((c) => c.parking === garage.idx)!;
      expect(
        router.route({ from: { node: g.connectors.get(connector.id)! }, to: { placeId: 'p:1402' } })
          .ok,
      ).toBe(true);
    }
    for (let i = 0; i < 100; i++)
      router.route({ from: { placeId: central }, to: { placeId: places[i % places.length]!.id } });
    const queryMs = (performance.now() - queryStart) / 100;
    const byKind: Record<string, { nodes: Set<number>; links: number; lengthM: number }> = {};
    for (const l of g.links) {
      const row = (byKind[l.kind] ??= { nodes: new Set(), links: 0, lengthM: 0 });
      row.nodes.add(l.from);
      row.nodes.add(l.to);
      row.links++;
      row.lengthM += l.lengthM;
    }
    console.log(
      JSON.stringify({
        name,
        counts,
        entrances,
        nodes: g.nodes.length,
        byKind: Object.fromEntries(
          Object.entries(byKind).map(([k, v]) => [k, { ...v, nodes: v.nodes.size }]),
        ),
        central,
        places: places.length,
        reachable: places.length - missing.length,
        missing,
        compileMs,
        queryMs,
      }),
    );
    expect(() => walkGeometry(result.compiled, imported.city)).not.toThrow();
    if (name.startsWith('munich'))
      expect((places.length - missing.length) / places.length).toBeGreaterThanOrEqual(0.95);
  },
);
