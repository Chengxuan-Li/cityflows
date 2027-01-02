import { describe, expect, it } from 'vitest';
import { drivesLeft } from '../../src/earth/scene/driving-side';
import type { Props, RawFeature, Unit } from '../../src/earth/scene/streets/facts';
import { laneTags } from '../../src/earth/scene/streets/lanes';
import { osmOf, type Facts } from '../../src/earth/scene/streets/osm';
import { unitToLonLat } from '../../src/earth/scene/streets/facts';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import { pointInPolygon } from '../../src/geo/polyline';
import { importContext } from '../../src/importers/osm/context';

const road = (kind: string, more: Props = {}): Props => ({ subtype: 'road', class: kind, ...more });
const oneWay = {
  access_restrictions: JSON.stringify([{ access_type: 'denied', when: { heading: 'backward' } }]),
};
const wide = (value: number) => ({ width_rules: JSON.stringify([{ value }]) });

describe('lanes by a street’s class', () => {
  it('says nothing where the importer has the same count', () => {
    expect(laneTags(road('residential'))).toEqual({});
    expect(laneTags(road('secondary'))).toEqual({});
    expect(laneTags(road('motorway'))).toEqual({});
  });
  it('gives half of a divided street two lanes, and one where it is narrow', () => {
    expect(laneTags(road('primary', oneWay))).toEqual({ lanes: '2' });
    expect(laneTags(road('primary', { ...oneWay, ...wide(4) }))).toEqual({});
  });
  it('lets both ways of a narrow minor street share a lane', () => {
    expect(laneTags(road('residential', wide(5)))).toEqual({ lanes: '1' });
    expect(laneTags(road('residential', wide(7)))).toEqual({});
  });
  it('leaves paths, driveways and rails alone', () => {
    expect(laneTags(road('footway'))).toEqual({});
    expect(laneTags(road('service', { subclass: 'driveway', ...wide(3) }))).toEqual({});
    expect(laneTags({ subtype: 'rail', class: 'tram' })).toEqual({});
  });
});

describe('the side a country drives on', () => {
  it('is the left in Japan and on Zanzibar, the right in Germany and where nothing is known', () => {
    expect(['JP', 'TZ', 'DE', 'PE', undefined].map(drivesLeft)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe('Overture’s streets as the importer reads them', () => {
  const line = (id: string, points: Unit[], connectors: string[]): RawFeature => ({
    ...{ id, type: 2, geometry: [points], crosses: false },
    props: road('residential', {
      connectors: JSON.stringify(connectors.map((name) => ({ connector_id: name, at: 0.5 }))),
    }),
  });
  const connector = (id: string, p: Unit): RawFeature => ({
    ...{ id, type: 1, geometry: [[p]], crosses: false, props: {} },
  });
  const facts = (more: Partial<Facts>): Facts => ({
    ...{ segments: [], connectors: [], land: [], landUse: [], water: [], infrastructure: [] },
    ...more,
  });
  const box = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  const segments = [
    line('a', [[100, 500], [500, 500], [900, 500]], ['middle']), // prettier-ignore
    line('b', [[500, 100], [500, 500], [500, 900]], ['middle']), // prettier-ignore
  ];

  it('meets two streets where both name the connector there', () => {
    const { way } = osmOf(
      facts({ segments, connectors: [connector('middle', [500, 500])] }),
      box,
      0.6,
    );
    expect(way).toHaveLength(2);
    expect(way[0]!.nd.filter((id) => way[1]!.nd.includes(id))).toHaveLength(1);
  });
  it('lets one pass over the other where they name none', () => {
    const { way } = osmOf(facts({ segments }), box, 0.6);
    expect(way[0]!.nd.filter((id) => way[1]!.nd.includes(id))).toEqual([]);
  });
  it('takes no second street from the line of a bridge, and keeps a pier', () => {
    const mapped = (id: string, tags: object): RawFeature => ({
      ...line(id, [[100, 100], [900, 100]], []), // prettier-ignore
      props: { source_tags: JSON.stringify(tags) },
    });
    const { way } = osmOf(
      facts({
        infrastructure: [
          mapped('bridge', { bridge: 'yes', highway: 'footway' }),
          mapped('rails', { bridge: 'viaduct', railway: 'light_rail' }),
          mapped('pier', { man_made: 'pier', highway: 'footway' }),
        ],
      }),
      box,
      0.6,
    );
    expect(way.map(({ tag }) => tag)).toEqual([{ man_made: 'pier' }]);
  });
  it('takes the border of a reserve for no wood', () => {
    const area = (id: string, tags: object): RawFeature => ({
      ...{ id, type: 3, crosses: false, props: { source_tags: JSON.stringify(tags) } },
      geometry: [[[100, 100], [900, 100], [900, 900], [100, 900], [100, 100]]], // prettier-ignore
    });
    const { way } = osmOf(
      facts({
        land: [area('wood', { natural: 'wood', leisure: 'nature_reserve' })],
        landUse: [area('reserve', { leisure: 'nature_reserve' })],
      }),
      box,
      0.6,
    );
    expect(way.map(({ tag }) => tag)).toEqual(expect.arrayContaining([{ natural: 'wood' }, {}]));
    expect(way).toHaveLength(2);
  });
  /** A street from west to east with a rule of access for its first half and one for the rest. */
  const halves = (first: object, second: object, more: object = {}) => {
    const street = line('s', [[100, 500], [900, 500]], []); // prettier-ignore
    Object.assign(street.props, {
      connectors: JSON.stringify([
        { connector_id: 'west', at: 0 },
        { connector_id: 'east', at: 1 },
      ]),
      access_restrictions: JSON.stringify([
        { ...{ access_type: 'denied', between: [0, 0.5] }, when: { ...first, ...more } },
        { ...{ access_type: 'denied', between: [0.5, 1] }, when: { ...second, ...more } },
      ]),
    });
    const connectors = [connector('west', [100, 500]), connector('east', [900, 500])];
    return osmOf(facts({ segments: [street], connectors }), box, 0.6);
  };
  it('cuts a street where its rules of access change', () => {
    const { way } = halves({ heading: 'backward' }, { heading: 'forward' });
    expect(way.map(({ tag }) => tag.oneway).sort()).toEqual(['-1', 'yes']);
    expect(way[0]!.nd.filter((id) => way[1]!.nd.includes(id))).toHaveLength(1);
  });
  it('does not cut it for a rule of some hours or of large vehicles', () => {
    const { way } = halves({ heading: 'backward' }, { heading: 'forward' }, { during: 'Mo-Fr' });
    expect(way.map(({ tag }) => tag.oneway)).toEqual([undefined]);
  });
  it('is two-way where nothing says which half of a street is seen', () => {
    const street = line('s', [[100, 500], [900, 500]], []); // prettier-ignore
    street.props.access_restrictions = JSON.stringify(
      ['backward', 'forward'].map((heading, i) => ({
        ...{ access_type: 'denied', when: { heading }, between: [i / 2, (i + 1) / 2] },
      })),
    );
    const { way } = osmOf(facts({ segments: [street] }), box, 0.6);
    expect(way.map(({ tag }) => tag.oneway)).toEqual([undefined]);
  });
  it('reads a tile whose rule has a place that is none', () => {
    const street = line('s', [[100, 500], [900, 500]], []); // prettier-ignore
    street.props.road_flags = JSON.stringify([{ values: ['is_bridge'], between: 0.5 }]);
    expect(osmOf(facts({ segments: [street] }), box, 0.6).way).toHaveLength(1);
  });
  it('leaves out what does not reach the box', () => {
    const away = { minX: 2000, minY: 2000, maxX: 3000, maxY: 3000 };
    expect(osmOf(facts({ segments }), away, 0.6).way).toEqual([]);
  });
  it('keeps the land dry round an islet, which is mapped as a coastline', () => {
    const area = (id: string, props: Props, geometry: Unit[][]): RawFeature => ({
      ...{ id, type: 3, props, geometry, crosses: false },
    });
    const islet: Unit[] = [[700, 400], [800, 400], [800, 500], [700, 500]]; // prettier-ignore
    const sea = area('sea', { subtype: 'ocean', class: 'ocean' }, [
      [[500, 0], [1000, 0], [1000, 1000], [500, 1000]], // prettier-ignore
      [...islet].reverse(),
    ]);
    const tags = JSON.stringify({ natural: 'coastline', place: 'islet' });
    for (const ring of [islet, [...islet].reverse()]) {
      const land = area('islet', { source_tags: tags }, [ring]);
      const osm = osmOf(facts({ segments, land: [land], water: [sea] }), box, 0.6);
      expect(osm.way.filter(({ tag }) => tag.natural === 'coastline')).toEqual([]);
      expect(osm.way.filter(({ tag }) => tag.place === 'islet')).toHaveLength(1);
      // As the plain town reads a tile (plain.ts).
      const geo = createGeoReference(unitToLonLat(500, 500));
      const positions = new Map(osm.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
      const bounds = { min: { x: -300, y: -300 }, max: { x: 300, y: 300 } };
      const wet = (ux: number, uy: number) => {
        const p = lonLatToLocal(geo, unitToLonLat(ux, uy));
        return importContext(osm, positions, bounds, [], false).some(
          (f) =>
            f.kind === 'area' &&
            f.class === 'water' &&
            pointInPolygon(p, f.rings[0]!) &&
            !f.rings.slice(1).some((hole) => pointInPolygon(p, hole)),
        );
      };
      expect([wet(250, 500), wet(750, 450), wet(900, 800)]).toEqual([false, false, true]);
    }
  });
});
