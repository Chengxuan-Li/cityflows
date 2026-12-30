import { describe, expect, it } from 'vitest';
import { drivesLeft } from '../../src/earth/scene/driving-side';
import type { Props, RawFeature, Unit } from '../../src/earth/scene/streets/facts';
import { laneTags } from '../../src/earth/scene/streets/lanes';
import { osmOf, type Facts } from '../../src/earth/scene/streets/osm';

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
  it('leaves out what does not reach the box', () => {
    const away = { minX: 2000, minY: 2000, maxX: 3000, maxY: 3000 };
    expect(osmOf(facts({ segments }), away, 0.6).way).toEqual([]);
  });
});
