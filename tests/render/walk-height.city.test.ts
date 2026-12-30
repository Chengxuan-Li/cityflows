import { createHash } from 'node:crypto';
import { InstancedMesh, type BufferGeometry } from 'three';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { cityHeights } from '../../src/render3d/heights';
import { buildWalk } from '../../src/render3d/walk';
import { limit } from '../timeouts';

// TASK-278: the walk's height lookups are indexed and asked once per point. The walk and
// footbridge meshes of each bundled city, to the bit, equal main 9ac29c5's, which scanned every
// road's reference line for every triangle corner.
const pins = {
  // Lead merge: re-pinned on TASK-275's canopies and handrails (the same hashes with and without
  // TASK-278's lookups on the merged tree).
  // Lead merge: re-pinned on TASK-271 (passages and covered ways at grade change the walk).
  // TASK-290: Freiburg's nine mapped garage entrances change the 3D sidewalk mesh.
  // TASK-294: three Freiburg places keep their driveways in pockets behind destination streets.
  // TASK-290: Munich's garage connector moves to r:1070 and changes the 3D footway mesh.
  // TASK-290: Sindelfingen's garage connector moves to r:954 and changes the 3D sidewalk mesh.
  // TASK-351: three Freiburg car parks on the Schwabentorring leave by their own streets.
  // TASK-351: p:1408's and p:1410's garages move onto Entenseestraße's loop.
  // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
  // TASK-265: Freiburg's sidewalk openings follow the relocated crossings. Footways, steps
  // and footbridges are byte-identical to main's meshes.
  // TASK-385: the walk meshes follow Freiburg's tagged road widths and placement.
  // TASK-431: four roads' forks; the sidewalk openings beside them move.
  // TASK-437 phase 3: the kerbs at n:651/n:652 and n:413 follow the transitions' lane blocks.
  // TASK-440 phase 2: lane gains taper on the road before (gainWidenings) and the walk and rail beside them
  // follow; the guards leave r:1906's gain (n:1367) as on main.
  // TASK-447 rule 4: three garages lose their connectors on motorway ramps, and their footway
  // openings go.
  // TASK-447 merged on main 76de5daa: the archive rebuilt with the parking rules on top.
  // TASK-518: Freiburg's footbridges over the Dreisam re-profiled from the water's surface; 36
  // links move, all in TASK-518 structures: the footbridges wl:3313, 3329, 6157, 6341, 6355/6356,
  // 6462, 8796, 8807/8809, 9333-9347, 10004 and 10625-10634, the sidewalks of the roads it
  // re-profiles (r:268/269, 1025/1026, 1028/1029, 2188/2189), and flight wl:6225, whose top lands on
  // Schnewlinstraße's deck. Ten piers go under decks now low over the water; railings over the river
  // measure their drop from its surface; a footbridge deck covers the covered bank paths under it.
  // TASK-519: 34 bank paths along the Dreisam dip under the footbridges and raised roads over them,
  // no lower than 0.6 m above the water (among them wl:9170, 9178/9179, 9181, 9187, 9190/9192,
  // 5315 and 5899); no other link moves. Their cuts open the ground and stand retaining walls.
  // TASK-519 review: dips winning under 0.3 m dropped (wl:7921, 9170/1, 9170/2 stay at grade; the
  // other 31 unchanged); cut walls in 0.25 m pieces that stop at junction mouths, and the ground
  // opened only over paving below it, in 0.5 m triangles.
  // TASK-520: footways at grade wl:4055, 11022 and 11057 (two pieces each) climb at 6% onto the
  // sidewalks and roads TASK-518 raised on Schnewlinstraße's approaches (nodes 4593, 5831; 4596 falls
  // short at a junction 0.8 m off), with retaining walls under them (58 m). TASK-520 review: their
  // railings run from 1 m up down to a 0.5 m drop, one rail with end posts each (2 m to 19 m, 3 runs).
  // Owner 2026-12-19: footbridges over water for no more than 20 m keep their approaches' level,
  // with their deck and fascia over the water (13 piers go, see V262); piers stand in the water.
  // Land cover (2026-12-12): the rebuilt archive draws a multipolygon's tagged inner ways as areas
  // of their own; one is a building (centre -26, -472), and the walk keeps clear of it. With main's
  // archive the land cover code gives main's hash.
  freiburg: 'b7100622c77e2d956ba13400aee6e366556d737dbf32dc8716435199ad219bec',
  // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
  // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888).
  munich: '1c9e3fc269f294e500950706a9ca99afac5f92aa428c9fbcda911972001bd82e',
  // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
  // TASK-385: the A 81's placement shifts three lane blocks 1.75 m outward.
  // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
  // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
  // TASK-440 phase 2: lane gains taper on the road before (gainWidenings) and the walk and rail beside them follow.
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-447 rule 4: lots pk:1497 and pk:1498 join the service roads at their level, not the
  // tunnels below.
  // TASK-447 merged on main 76de5daa: the archive rebuilt with the parking rules on top.
  // TASK-432: corner bays that would cut a bay or an entry off are left out (the courtyard lot pk:1476 keeps its passage).
  // TASK-497: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room; the walk beside them is re-laid.
  // Car exits found with the city's own gateways: lot pk:1477's ways move from r:1553 to r:499, and the sidewalk opens there.
  sindelfingen: 'c87c8a683ef353ba5a2dfb63a78169a76a26b82fbc189ca8560b4e10fea380f4',
};

for (const [name, pin] of Object.entries(pins))
  test(
    `${name}: the 3D walk and footbridges are unchanged`,
    async () => {
      const project = await openBundled(name);
      const result = compile(project.city);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
      const city = paintedCity(result.compiled);
      const heights = cityHeights(city, project.city);
      const walk = buildWalk(city, project.city, heights);
      const hash = createHash('sha256');
      const add = (array: ArrayLike<number> & ArrayBufferView) =>
        hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
      const geometry = (g: BufferGeometry) => {
        for (const attribute of Object.keys(g.attributes).sort())
          add(g.getAttribute(attribute).array as Float32Array);
      };
      for (const g of [walk.sidewalks, walk.footways, walk.steps]) geometry(g);
      // Deck and railing meshes, then the piers and posts (one box per instance).
      buildFootbridges(city, project.city, heights).group.traverse((o) => {
        if (o instanceof InstancedMesh) add(o.instanceMatrix.array as Float32Array);
        else if ('geometry' in o) geometry(o.geometry as BufferGeometry);
      });
      expect(hash.digest('hex')).toBe(pin);
    },
    limit(120_000),
  );
