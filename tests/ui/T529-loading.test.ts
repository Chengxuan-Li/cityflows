import { describe, expect, it } from 'vitest';
import { dayFact, headline, stageIds, stageRows, type Opening } from '../../src/ui/loading';

// TASK-529: the loading screen's stages, times and progress, from the store's record of them.

const opening = (change: Partial<Opening> = {}): Opening => ({
  name: 'Heathrow',
  view: '3d',
  download: true,
  startMs: 0,
  stages: {},
  ...change,
});

describe('stageIds', () => {
  it('lists the 3D view last in 3D and leaves it out in 2D', () => {
    expect(stageIds(opening())).toEqual(['download', 'roads', 'map', 'walk', 'trips', 'view3d']);
    expect(stageIds(opening({ view: '2d' }))).toEqual([
      'download',
      'roads',
      'map',
      'walk',
      'trips',
    ]);
  });

  it('has no download for a file or a generated city, and one stage for the 3D view alone', () => {
    expect(stageIds(opening({ download: false }))[0]).toBe('roads');
    expect(stageIds(opening({ only3D: true }))).toEqual(['view3d']);
  });
});

describe('stageRows', () => {
  it('times the stages done, counts the one under way and leaves those ahead blank', () => {
    const rows = stageRows(
      opening({
        stages: {
          download: { startMs: 0, endMs: 1_300, done: 17_000_000, total: 17_000_000 },
          roads: { startMs: 1_300, endMs: 19_300, detail: '6,778 roads' },
          map: { startMs: 19_300, done: 3, total: 12, detail: 'roads' },
        },
      }),
      25_800,
    );
    expect(rows.map(({ state }) => state)).toEqual([
      'done',
      'done',
      'now',
      'ahead',
      'ahead',
      'ahead',
    ]);
    expect(rows[0]).toMatchObject({ label: 'Downloading the city (17.0 MB)', time: '1.3 s' });
    expect(rows[1]).toMatchObject({ time: '18.0 s' });
    expect(rows[2]).toMatchObject({ time: '7 s', fraction: 0.25, detail: 'roads' });
    expect(rows[3]).toMatchObject({ label: 'Laying out footpaths and crossings', time: '' });
  });

  it('shows the bytes downloaded, against the size where it is known', () => {
    const at = (done: number, total?: number) =>
      stageRows(opening({ stages: { download: { startMs: 0, done, total } } }), 500)[0]!;
    expect(at(4_200_000, 16_800_000)).toMatchObject({ fraction: 0.25, detail: '4.2 of 16.8 MB' });
    expect(at(4_200_000)).toMatchObject({ detail: '4.2 MB' });
    expect(at(4_200_000).fraction).toBeUndefined();
    expect(at(4_200_000).label).toBe('Downloading the city');
  });

  it('stops the stage that failed and starts none after it', () => {
    const rows = stageRows(
      opening({
        stages: { download: { startMs: 0, endMs: 1_000 }, roads: { startMs: 1_000 } },
        failed: { stage: 'roads', message: 'Bad file' },
      }),
      9_000,
    );
    expect(rows.map(({ state }) => state).slice(0, 3)).toEqual(['done', 'failed', 'ahead']);
    expect(rows[1]!.time).toBe('Stopped');
  });
});

describe('headline', () => {
  it('names the stage and the time so far, or where it stopped', () => {
    const under = opening({
      stages: { download: { startMs: 0, endMs: 1_000 }, roads: { startMs: 1_000 } },
    });
    expect(headline(under, 25_400)).toEqual({ stage: 'Stage 2 / 6', aside: '25 s so far' });
    expect(headline({ ...under, failed: { stage: 'roads', message: 'x' } }, 25_400)).toEqual({
      stage: 'Stage 2 / 6 stopped',
      aside: '1 of 6 done',
    });
  });
});

describe('dayFact', () => {
  it('says when the day runs, with its flights and trips once known', () => {
    expect(dayFact(7 * 3600, 86_400, 0)).toBe('The day runs from 07:00 to midnight.');
    expect(dayFact(7 * 3600, 86_400, 1_136, 11_508)).toBe(
      'The day runs from 07:00 to midnight: 1,136 take-offs and landings and 11,508 trips by road and rail.',
    );
    expect(dayFact(7 * 3600, 10 * 3600, 0, 900)).toBe(
      'The day runs from 07:00 to 10:00: 900 trips by road and rail.',
    );
  });
});
