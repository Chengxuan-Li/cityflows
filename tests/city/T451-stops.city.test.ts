import { isDeepStrictEqual } from 'node:util';
import { beforeAll, describe, expect, test } from 'vitest';
import {
  archiveDocument,
  committedDocument,
  extractOf,
  openBundled,
  realPlaceBuilds,
  localPlace,
} from '../../bench/bundled-cities';
import { nearestOnPolyline } from '../../src/geo/polyline';
import { lonLatToLocal } from '../../src/geo/projection';
import { parseOsm } from '../../src/importers/osm/parse';
import { compile } from '../../src/network';
import type { City, TransitStopSpec } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-451: the bus stops of the ten bundled cities, and their archives beside a build without
// stops and lines. bundled-cities.city.test.ts and freiburg.city.test.ts say that the archives are
// fresh builds.

/** TASK-421's table (docs/findings/2026-11-30-bus-lines/README.md): mapped elements, elements of
 * a stop, stops. Of the stops, those refused for a junction group, which that table did not know,
 * and those with a mapped bay. Then the poles of the stops to the left and to the right of their
 * lane, in its direction. */
const expected: Record<string, [string, number, number, number, number, number, number, number]> = {
  freiburg: ['right', 56, 50, 20, 1, 0, 0, 23],
  munich: ['right', 30, 24, 12, 0, 0, 0, 1],
  sindelfingen: ['right', 13, 8, 6, 0, 0, 0, 1],
  philadelphia: ['right', 31, 20, 17, 0, 0, 0, 17],
  luebeck: ['right', 162, 140, 50, 1, 0, 0, 52],
  // York's two ways with a bay: its one bay is a road of its own, where the stop stands.
  york: ['left', 90, 83, 60, 3, 0, 77, 0],
  'london-city-airport': ['left', 72, 56, 28, 0, 0, 28, 0],
  // TASK-431: eight elements that stood on the wrong side of their road are on it now (146 elements,
  // 103 stops before).
  heathrow: ['left', 172, 154, 108, 0, 0, 133, 0],
  'zurich-airport': ['right', 151, 89, 46, 0, 1, 0, 14],
  'boston-logan': ['right', 91, 49, 46, 1, 0, 0, 44],
  // Land cover's test place (2026-12-12), held out of the panel.
  'luebeck-wulfsdorf': ['right', 59, 36, 18, 0, 0, 0, 16],
  'luebeck-region': ['right', 2533, 2440, 1202, 2, 0, 0, 1164],
};

/** A city's JSON in pieces, one per entry of each of its fields: Lübeck and surroundings' city is
 * longer than V8's longest string as one (TASK-523). */
const pieces = (value: object) =>
  Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .flatMap(([key, v]) =>
      v && typeof v === 'object'
        ? [key, ...Object.entries(v).map(([k, e]) => `${k}:${JSON.stringify(e)}`)]
        : [`${key}:${JSON.stringify(v)}`],
    );

describe.for(Object.keys(realPlaceBuilds).filter(localPlace))('%s', (id) => {
  // TASK-523: Lübeck and surroundings' bare build alone takes about 8 min, its compile 1 min.
  const region = id === 'luebeck-region';
  type Archive = { city: City; manifest: { files: Record<string, string> } };
  let archive: Archive;
  let bare: Archive;
  let city: City;
  beforeAll(
    async () => {
      archive = (await archiveDocument(id)) as unknown as Archive;
      const opened = { project: await openBundled(id) };
      // As committed: a sharded place's archive is saved through the schema (TASK-523).
      bare = (await committedDocument(
        id,
        await realPlaceBuilds[id]!({ busStops: false }),
      )) as unknown as Archive;
      city = opened.project.city;
    },
    limit(region ? 2_400_000 : 600_000),
  );

  test(
    "the ten cities give TASK-421's counts",
    { timeout: limit(region ? 600_000 : 120_000) },
    () => {
      const data = parseOsm(extractOf(id));
      if (typeof data === 'string') throw new Error(data);
      const result = compile(city);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
      expect(result.diagnostics.filter(({ code }) => code.startsWith('transit_'))).toEqual([]);
      const { lanes, roads, index, drivingSide } = result.compiled;
      const poles = new Map(
        data.node.filter((n) => n.tag.highway === 'bus_stop').map((n) => [n.id, n]),
      );
      // The stops of the rail lines (TASK-454) are no bus stops.
      const stops = Object.values(city.transit!.stops).filter(
        ({ at }) => at.kind === 'road' || at.kind === 'unused',
      );
      const reason = (stop: (typeof stops)[number]) => stop.at.kind === 'unused' && stop.at.reason;
      const read = stops.filter((s) => !reason(s) || reason(s) === 'junction_group');
      let left = 0;
      let right = 0;
      for (const stop of stops) {
        if (stop.at.kind !== 'road') continue;
        const road = roads[index.road.get(stop.at.roadId)!]!;
        const open = road.lanes.filter((lane) => lanes[lane]!.allowed.includes('bus'));
        const kerb = lanes[drivingSide === 'left' ? open[0]! : open.at(-1)!]!;
        expect(stop.at.lane, stop.id).toBe(kerb.lane);
        if (stop.provenance?.inferred?.includes('platform')) continue;
        for (const osmId of stop.osmIds!) {
          const pole = poles.get(osmId);
          if (!pole || pole.tag.public_transport === 'stop_position') continue;
          const p = lonLatToLocal(city.geo!, pole);
          const { point, direction } = nearestOnPolyline(kerb.polyline, p);
          if ((p.y - point.y) * direction.x > (p.x - point.x) * direction.y) right++;
          else left++;
        }
      }
      expect([
        city.drivingSide,
        new Set(stops.flatMap((s) => s.osmIds!)).size,
        new Set(read.flatMap((s) => s.osmIds!)).size,
        read.length,
        read.filter(reason).length,
        read.filter((s) => s.bay.kind !== 'lane').length,
        left,
        right,
      ]).toEqual(expected[id]);
    },
  );

  test('an archive differs only in transit and nextId', () => {
    expect('transit' in bare.city).toBe(false);
    const { transit, nextId, ...rest } = archive.city;
    const { nextId: first, ...old } = bare.city;
    // Field by field, in any order: a sharded archive is put together in another (TASK-523).
    const fields = new Set([...Object.keys(rest), ...Object.keys(old)]);
    const differs = [...fields].filter(
      (key) => !isDeepStrictEqual(rest[key as keyof typeof rest], old[key as keyof typeof old]),
    );
    expect(differs).toEqual([]);
    const number = (key: string) => Number(key.slice(3));
    const ofRail = ({ at }: TransitStopSpec) => at.kind === 'platform' || at.kind === 'tramStop';
    const all = Object.values(transit!.stops);
    const stops = all.filter((stop) => !ofRail(stop)).map(({ id }) => number(id));
    const lines = [
      ...all.filter(ofRail).map(({ id }) => id),
      ...Object.keys(transit!.vehicleTypes),
      ...Object.values(transit!.lines).flatMap((l) => [l.id, ...l.patterns.map((p) => p.id)]),
    ].map(number);
    // Boston's archive keeps its pinned airside, with the numbers of an earlier import.
    const own = id === 'boston-logan' ? { ...rest, airport: undefined } : rest;
    const numbers = pieces(own).flatMap((piece) =>
      [...piece.matchAll(/"[a-z]{1,2}:(\d+)"/g)].map((m) => Number(m[1])),
    );
    expect(Math.min(...stops)).toBeGreaterThan(numbers.reduce((a, b) => Math.max(a, b), 0));
    if (id !== 'boston-logan') expect(Math.min(...stops)).toBe(first);
    if (lines.length) expect(Math.min(...lines)).toBeGreaterThan(Math.max(...stops, first - 1));
    expect(new Set([...stops, ...lines]).size).toBe(stops.length + lines.length);
    expect(nextId).toBe(Math.max(first, ...[...stops, ...lines].map((n) => n + 1)));
    const files = (project: Archive) => ({ ...project, city: undefined, manifest: undefined });
    expect(isDeepStrictEqual(files(archive), files(bare))).toBe(true);
    const { files: hashes, ...manifest } = archive.manifest;
    const { files: before, ...manifestBefore } = bare.manifest;
    expect(manifest).toEqual(manifestBefore);
    expect({ ...hashes, 'city.json': '' }).toEqual({ ...before, 'city.json': '' });
  });
});
