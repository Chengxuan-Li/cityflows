import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { railCensus } from '../../src/network/rail';
import { tierCities } from '../tier';

test.each(tierCities(['munich-donnersberger', 'sindelfingen-a81']))(
  'T62 %s preserves every original element and vehicle lane/movement bytes',
  (name) => {
    const xml = readFileSync(`fixtures/osm/${name}.osm`, 'utf8');
    const original = xml.slice(0, xml.indexOf('\n<!-- TASK-126:')) + '</osm>\n';
    expect(createHash('sha256').update(original).digest('hex')).toBe(
      name.startsWith('munich')
        ? '25f3fdb1539f3fe6d8b818555614de770310c44fc8368d82bc277bef840246ae'
        : 'ce190658582d4468d365d4f6ba33939ebe078a7405fd7249e5dc08cd9417e16d',
    );
    const imported = importOsmCached(xml, { importerVersion: '1' });
    if (!imported.ok) throw Error(JSON.stringify(imported.diagnostics));
    const result = compile(imported.city);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    const { lanes, movements, rail, walk } = result.compiled;
    // Lead (TASK-126 merge): main f34639b's lanes/movements (TASK-124 portals moved lane connectors).
    // TASK-131 keeps OSM geometry (no node merges, junction groups): lanes and movements no
    // longer equal main's (Munich 56bb20f0…, Sindelfingen 52c6d9dd…).
    // Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
    // and e4654d8 (merging lanes kept on a group's inner roads).
    expect(createHash('sha256').update(JSON.stringify({ lanes, movements })).digest('hex')).toBe(
      name.startsWith('munich')
        ? // TASK-152, TASK-156 and TASK-164 append 87 + 22 + 17 Munich bay departure connectors (lane connector lists too); with them
          // removed every pin equals 3e9951a's.
          // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
          // TASK-190: no bay under 4.5 m of a ramp: Munich pk:2050 and pk:2056 lose 2 + 4 bays, so their capacities and every
          // later parking space and connector index move; with the bays restored every pin equals 9680f36's.
          // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
          // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
          // TASK-290: Munich's lane connector lists move c:1911 from r:1071 to r:1070.
          // TASK-437: Munich's four lanes into n:635 stop 0.06 to 0.93 m farther back.
          // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
          // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
          // TASK-447 rule H: bays that reached a lane move clear of it, within a mapped area, or go.
          // TASK-447 merged on main 76de5daa: main's Munich geometry with the parking rules (4, H, G, F) on top.
          // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888); bays stand up to the lots' own junction corners, clear of their circulation.
          // TASK-503: lot bays a turning van's body sweeps are left out (lot capacities follow).
          // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (8 Munich nodes) on 497's side room and 503's bays.
          '26b58373db55d8b78e493f46ac611b1ec1d5f3fc5e604d1cc07e4cbafb8625a6'
        : // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
          // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
          // TASK-290: Sindelfingen's lane connector lists move c:1449 from r:97 to r:954.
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
          '97a86ac39deebb35019e3635ec2eb2339f09707d25b1165ad31b431b762b292e',
    );
    expect(rail!.tracks.length).toBeGreaterThan(10);
    expect(
      imported.city.context?.features.some((f) => f.class === 'rail' || f.class === 'tram'),
    ).toBe(false);
    if (name.startsWith('munich')) {
      const s = Object.values(imported.city.places).find((p) =>
        p.provenance.osmIds?.includes(2470092007),
      )!;
      expect(s.station!.platforms).toHaveLength(2);
      expect(s.station!.entrances).toHaveLength(3);
      for (const id of s.station!.platforms) {
        const p = imported.city.rail!.platforms[id]!;
        expect(p.mode).toBe('rail');
        expect(p.tracks.length).toBeGreaterThanOrEqual(2);
      }
      for (const id of s.station!.entrances) {
        const start = walk.sourceNodes.get(id)!;
        const seen = new Set([start]),
          queue = [start];
        for (const n of queue)
          for (const i of walk.nodes[n]!.links) {
            const l = walk.links[i]!,
              next = l.from === n ? l.to : l.from;
            if (!seen.has(next)) {
              seen.add(next);
              queue.push(next);
            }
          }
        expect(walk.links.some((l) => l.road !== undefined && seen.has(l.from))).toBe(true);
      }
    }
    console.info('T62 rail census', name, railCensus(imported.city, rail!));
  },
);
