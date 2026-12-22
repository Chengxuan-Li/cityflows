import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importOsm } from '../../src/importers/osm';

// Open (large regions plan, 2026-12-21): a closed `highway=service` + `area=yes` outline (a school
// bus loop south of Darmstadt, OSM way 1339878632) is imported as a looped road; beside the one-way
// service way that joins it, a 15 m piece is left one lane station by its setbacks, and the compile
// reads past the one-point lane:
//   TypeError: Cannot read properties of undefined (reading 'y')
//     at headingAtDistance (src/geo/polyline.ts:57)
//     at compileNetwork (src/network/compile.ts:478, the lanes' headings)
//     at compileWithoutWalk -> importOsm (src/importers/osm/index.ts:467)
// Not fixed here: leaving `area=yes` highways out changes Freiburg's, Munich's and Wulfsdorf's
// bundled imports (7 such ways), and guarding the one-point lane fails further on (junctions.ts
// `chord`). The pilot's extract leaves the way out (bench/osm-pbf.ts DROPPED_WAYS) until then.
describe('a highway area outline', () => {
  it.skip('imports the Darmstadt bus loop without a crash', () => {
    const xml = readFileSync('fixtures/osm/a2-bus-loop-area.osm', 'utf8');
    const result = importOsm(xml, { importerVersion: '1', terrain: false });
    expect(result.ok).toBe(true);
  });
});
