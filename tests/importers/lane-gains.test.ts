import { describe, expect, it } from 'vitest';
import { importOsm } from '../../src/importers/osm';
import { osm } from './junction-group-osm';

// TASK-449: a one-way carriageway that gains or drops a lane at a fork keeps its through lanes on
// its line; the lane the side branch adds stands out on that branch's side.

const motorway = { highway: 'motorway', oneway: 'yes', lanes: '2' };
const ramp = { highway: 'motorway_link', oneway: 'yes', lanes: '1' };

function offsetOf(trunk: Record<string, string>, merge: boolean, rampY: number) {
  const ways = merge
    ? [
        {
          id: 1,
          tags: motorway,
          points: [
            [-200, 0],
            [0, 0],
          ] as [number, number][],
        },
        {
          id: 2,
          tags: ramp,
          points: [
            [-150, rampY],
            [0, 0],
          ] as [number, number][],
        },
        {
          id: 3,
          tags: trunk,
          points: [
            [0, 0],
            [200, 0],
          ] as [number, number][],
        },
      ]
    : [
        {
          id: 3,
          tags: trunk,
          points: [
            [-200, 0],
            [0, 0],
          ] as [number, number][],
        },
        {
          id: 1,
          tags: motorway,
          points: [
            [0, 0],
            [200, 0],
          ] as [number, number][],
        },
        {
          id: 2,
          tags: ramp,
          points: [
            [0, 0],
            [150, rampY],
          ] as [number, number][],
        },
      ];
  const result = importOsm(osm(ways), { importerVersion: 'test' });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const roads = Object.values(result.city.roads);
  const of = (way: number) => roads.find((road) => road.provenance.osmIds!.includes(way))!;
  return { trunk: of(3).lateralOffsetM, through: of(1).lateralOffsetM };
}

describe('TASK-449 lane gains keep the through lanes on the line', () => {
  it('a lane added by an entry or for an exit lies on the side branch side', () => {
    const three = { ...motorway, lanes: '3' };
    // An entry from the right (y south) and an exit to the right: the block moves right 1.75 m.
    expect(offsetOf(three, true, 30)).toEqual({ trunk: 1.75, through: 0 });
    expect(offsetOf(three, false, 30)).toEqual({ trunk: 1.75, through: 0 });
  });

  it('leaves a mapped placement and a trunk whose lanes are not the sum', () => {
    expect(offsetOf({ ...motorway, lanes: '3', placement: 'transition' }, true, 30).trunk).toBe(0);
    expect(offsetOf({ ...motorway, lanes: '4' }, true, 30).trunk).toBe(0);
  });

  it('leaves a trunk below ground centred', () => {
    const tunnel = { ...motorway, lanes: '3', tunnel: 'yes', layer: '-1' };
    expect(offsetOf(tunnel, true, 30).trunk).toBe(0);
  });
});
