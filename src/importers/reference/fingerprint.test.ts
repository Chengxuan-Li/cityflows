import { describe, expect, it } from 'vitest';
import { createGeoReference, localToLonLat } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import { fingerprintXml, minRectangle, type Bbox } from './fingerprint';
import { compareFingerprint, readMetric, targetRanges } from './targets';
import { tessellate } from './tessellation';

// TASK-562: the fingerprint's measures on small synthetic towns with known answers.

const geo = createGeoReference({ lon: 11, lat: 48 });

/** OSM XML of streets (polylines, shared points become shared nodes), closed ways and nodes. */
function osm(
  ways: { points: Vec2[]; tags: Record<string, string>; closed?: boolean }[],
  points: { at: Vec2; tags: Record<string, string> }[] = [],
): string {
  const ids = new Map<string, number>();
  const nodes: string[] = [];
  const node = (p: Vec2, tags: Record<string, string> = {}) => {
    const key = `${p.x},${p.y}`;
    if (ids.has(key) && !Object.keys(tags).length) return ids.get(key)!;
    const id = nodes.length + 1;
    ids.set(key, id);
    const { lon, lat } = localToLonLat(geo, p);
    const t = Object.entries(tags).map(([k, v]) => `<tag k="${k}" v="${v}"/>`);
    nodes.push(
      `<node id="${id}" lat="${lat.toFixed(9)}" lon="${lon.toFixed(9)}">${t.join('')}</node>`,
    );
    return id;
  };
  const wayXml = ways.map(({ points, tags, closed }, i) => {
    const refs = points.map((p) => node(p));
    if (closed) refs.push(refs[0]!);
    const nd = refs.map((r) => `<nd ref="${r}"/>`).join('');
    const t = Object.entries(tags)
      .map(([k, v]) => `<tag k="${k}" v="${v}"/>`)
      .join('');
    return `<way id="${i + 1}">${nd}${t}</way>`;
  });
  for (const p of points) node(p.at, p.tags);
  return `<?xml version="1.0"?><osm version="0.6">${nodes.join('')}${wayXml.join('')}</osm>`;
}

/** The study rectangle ±`half` metres about the origin. */
function bbox(half: number): Bbox {
  const nw = localToLonLat(geo, { x: -half, y: -half });
  const se = localToLonLat(geo, { x: half, y: half });
  return [nw.lon, se.lat, se.lon, nw.lat];
}

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/** Streets every 100 m at ±50 and ±150, running past the ±200 m study area, crossing at nodes. */
function grid(): { points: Vec2[]; tags: Record<string, string> }[] {
  const lines = [-150, -50, 50, 150];
  const along = [-250, ...lines, 250];
  return lines.flatMap((c) => [
    { points: along.map((y) => ({ x: c, y })), tags: { highway: 'residential' } },
    { points: along.map((x) => ({ x, y: c })), tags: { highway: 'residential' } },
  ]);
}

describe('fingerprint (TASK-562)', () => {
  const town = osm(
    [
      ...grid(),
      {
        points: box(-10, -10, 0, 10),
        tags: { building: 'house', 'building:levels': '2' },
        closed: true,
      },
      {
        points: box(0, -10, 10, 10),
        tags: { building: 'house', 'building:levels': '4' },
        closed: true,
      },
      { points: box(80, 80, 100, 100), tags: { amenity: 'parking' }, closed: true },
    ],
    [1, 2, 3, 4, 5].map((k) => ({ at: { x: -120 + 10 * k, y: 120 }, tags: { natural: 'tree' } })),
  );
  const fp = fingerprintXml(town, bbox(200));

  it('measures a 100 m grid: blocks, junctions, orientation and street length', () => {
    expect(fp.areaKm2).toBeCloseTo(0.16, 3);
    // Nine blocks inside, each 100 m less the 1 m street line.
    expect(fp.distributions['block.areaM2']!.n).toBe(9);
    expect(fp.distributions['block.areaM2']!.q[2]).toBeCloseTo(99 * 99, -1);
    expect(fp.distributions['block.compactness']!.q[2]).toBeCloseTo(Math.PI / 4, 2);
    expect(fp.scalars['junction.perKm2']).toBeCloseTo(16 / 0.16, 0);
    expect(fp.scalars['junction.fourWayShare']).toBe(1);
    expect(fp.scalars['junction.deadEndShare']).toBe(0);
    expect(fp.scalars['street.orientationEntropy']).toBeCloseTo(Math.log(4), 3);
    expect(fp.scalars['street.orientationOrder']).toBeCloseTo(1, 3);
    expect(fp.scalars['street.blockLengthKmPerKm2']).toBeCloseTo(3.2 / 0.16, 1);
    expect(fp.scalars['street.local.share']).toBe(1);
  });

  it('measures buildings: footprint, depth, party walls, storeys and street distance', () => {
    expect(fp.quality.buildings).toBe(2);
    expect(fp.quality.levelsKnownShare).toBe(1);
    expect(fp.distributions['building.footprintM2']!.q[2]).toBeCloseTo(200, 0);
    expect(fp.distributions['building.shortSideM']!.q[2]).toBeCloseTo(10, 1);
    expect(fp.scalars['building.attachedShare']).toBe(1);
    // 20 m of shared wall over a 60 m perimeter.
    expect(fp.distributions['building.partyWallShare']!.q[2]).toBeCloseTo(1 / 3, 1);
    expect(fp.scalars['building.groundCoverage']).toBeCloseTo(400 / 160000, 4);
    expect(fp.scalars['building.meanStoreysByArea']).toBe(3);
    expect(fp.distributions['building.streetDistanceM']!.q[2]).toBeCloseTo(40, 1);
  });

  it('divides the block into plots by the nearer building', () => {
    // The centre block (±49.5 m) splits down the shared wall: each half 49.5 × 99 m, fronting on
    // three streets (49.5 + 99 + 49.5 m).
    const plots = fp.distributions['plot.areaM2']!;
    expect(plots.n).toBe(2);
    expect(plots.q[2]).toBeCloseTo(49.5 * 99, -1);
    expect(fp.distributions['plot.frontageM']!.q[2]).toBeCloseTo(198, 0);
    expect(fp.distributions['plot.depthM']!.q[2]).toBeCloseTo((49.5 * 99) / 198, 0);
    expect(fp.distributions['plot.coverage']!.q[2]).toBeCloseTo(200 / (49.5 * 99), 3);
    // One built block of nine.
    expect(fp.scalars['block.emptyShare']).toBeCloseTo(8 / 9, 3);
  });

  it('measures parking and trees', () => {
    expect(fp.scalars['parking.areaShare']).toBeCloseTo(400 / 160000, 4);
    expect(fp.scalars['parking.surface.share']).toBe(1);
    expect(fp.scalars['tree.perKm2']).toBeCloseTo(5 / 0.16, 0);
  });

  it('finds a courtyard enclosed by four attached buildings', () => {
    const ring = [
      box(-30, -30, 30, -20),
      box(-30, 20, 30, 30),
      box(-30, -20, -20, 20),
      box(20, -20, 30, 20),
    ].map((points) => ({ points, tags: { building: 'apartments' }, closed: true }));
    const yard = fingerprintXml(osm([...grid(), ...ring]), bbox(200));
    expect(yard.scalars['block.courtyardBlockShare']).toBe(1);
    expect(yard.distributions['block.courtyardShare']!.q[2]).toBeCloseTo(1600 / 99 ** 2, 2);
    expect(yard.scalars['building.attachedShare']).toBe(1);
  });

  it('is deterministic', () => {
    expect(fingerprintXml(town, bbox(200))).toEqual(fp);
  });
});

describe('tessellation and shapes (TASK-562)', () => {
  it('gives each building the points nearer it than any other', () => {
    const block = [box(0, 0, 100, 40)];
    const cells = tessellate(block, [[box(10, 10, 20, 30)], [box(80, 10, 90, 30)]]);
    const area = (rings: Vec2[][]) =>
      Math.abs(
        rings[0]!.reduce(
          (s, a, i, r) => s + a.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * a.y,
          0,
        ) / 2,
      );
    expect(area(cells[0]!)).toBeCloseTo(2000, -1);
    expect(area(cells[1]!)).toBeCloseTo(2000, -1);
    expect(Math.max(...cells[0]![0]!.map((p) => p.x))).toBeCloseTo(50, 0);
  });

  it('measures a rotated rectangle by its own sides', () => {
    const c = Math.SQRT1_2;
    const rotated = box(0, 0, 30, 8).map(({ x, y }) => ({ x: c * x - c * y, y: c * x + c * y }));
    const [short, long] = minRectangle(rotated);
    expect(short).toBeCloseTo(8, 6);
    expect(long).toBeCloseTo(30, 6);
  });
});

describe('targets (TASK-562)', () => {
  const fake = (coverage: number, area: number) => ({
    version: 1 as const,
    bbox: [0, 0, 1, 1] as Bbox,
    areaKm2: 1,
    scalars: { 'building.groundCoverage': coverage },
    distributions: {
      'block.areaM2': {
        n: 3,
        mean: area,
        q: [0, 0, area, 0, 0] as [number, number, number, number, number],
      },
    },
    quality: {},
  });

  it('widens the references range: shares by 0.1, other measures by 25 %', () => {
    const targets = targetRanges({ a: fake(0.3, 4000), b: fake(0.5, 8000) });
    expect(targets['building.groundCoverage']).toEqual({
      lo: 0.2,
      hi: 0.6,
      refs: { a: 0.3, b: 0.5 },
    });
    expect(targets['block.areaM2.p50']).toEqual({
      lo: 3200,
      hi: 10000,
      refs: { a: 4000, b: 8000 },
    });
    expect(targets['junction.perKm2']).toBeUndefined();
    const result = compareFingerprint(fake(0.65, 9000), targets);
    expect(result.checked).toBe(2);
    expect(result.passed).toBe(1);
    expect(result.metrics.find((m) => m.key === 'building.groundCoverage')!.pass).toBe(false);
    expect(readMetric(fake(0.1, 5), 'block.areaM2.p50')).toBe(5);
  });
});
