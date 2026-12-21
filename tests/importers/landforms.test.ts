// Landforms (query version 17) from the real tagging: Glashütten's Großer Zacken, a 15 m climbing
// crag, and Beilstein, a rock tower mapped as a closed cliff, with two summits and two mapped
// outcrops. The excerpt is trimmed from the 2026-12-21 extract (ODbL, see its note).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import { pointInPolygon } from '../../src/geo/polyline';
import { importContext } from '../../src/importers/osm/context';
import { parseOsm, type OsmData } from '../../src/importers/osm/parse';
import { polygonCenter } from '../../src/importers/osm/places';
import {
  cliffBand,
  isCliff,
  isLandformPoint,
  landformCandidates,
} from '../../src/render/landforms';

const data = parseOsm(readFileSync('tests/importers/landforms-glashuetten.osm', 'utf8')) as OsmData;
const far = { min: { x: -1e5, y: -1e5 }, max: { x: 1e5, y: 1e5 } };

test("Glashütten's crags, tower, summits and outcrops", () => {
  const geo = createGeoReference({ lon: 8.422, lat: 50.227 });
  const positions = new Map(data.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
  const features = importContext(data, positions, far);
  const cliffs = features.filter(isCliff);
  expect(cliffs.map((f) => [f.name, f.heightM])).toEqual([
    ['Großer Zacken', 15],
    ['Beilstein', 15],
  ]);
  // Beilstein is drawn anticlockwise: its band of rock lies round the outside of the tower.
  const beilstein = cliffs[1]!;
  expect(beilstein.line[0]).toEqual(beilstein.line.at(-1));
  const band = cliffBand(beilstein, 4);
  const centre = polygonCenter(beilstein.line)!;
  expect(pointInPolygon(centre, band)).toBe(false);
  // Shown north up, anticlockwise: a negative signed area in the local frame (y south).
  const ring = beilstein.line;
  const signed = ring.slice(1).reduce((sum, b, i) => sum + ring[i]!.x * b.y - b.x * ring[i]!.y, 0);
  expect(signed).toBeLessThan(0);
  const [a, b] = [ring[1]!, ring[2]!];
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const side = (d: number) => ({
    x: mid.x - ((b.y - a.y) / length) * d,
    y: mid.y + ((b.x - a.x) / length) * d,
  });
  expect(pointInPolygon(side(2), band)).toBe(true);
  expect(pointInPolygon(side(-2), band)).toBe(false);
  expect(Math.hypot(side(2).x - centre.x, side(2).y - centre.y)).toBeGreaterThan(
    Math.hypot(side(-2).x - centre.x, side(-2).y - centre.y),
  );
  const points = features.filter(isLandformPoint);
  expect(points.map((p) => [p.sub, p.name, p.eleM])).toEqual([
    ['peak', 'Weilsberg', 700.7],
    ['peak', undefined, 648.8],
    ['rock', undefined, undefined],
    ['rock', undefined, undefined],
  ]);
  for (const outcrop of points.slice(2)) expect(outcrop.crownM).toBeGreaterThan(8);
  expect(landformCandidates(features, 0, 1).map((c) => c.text)).toEqual([
    'Weilsberg 701 m',
    'Großer Zacken',
    'Beilstein',
  ]);
});
