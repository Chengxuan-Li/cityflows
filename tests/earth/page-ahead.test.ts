import { describe, expect, it } from 'vitest';
import type { Camera } from '../../src/earth/contract';
import { Ahead } from '../../src/earth/page/ahead';
import { middleOf } from '../../src/earth/page/footprint';

const camera = (more: Partial<Camera> = {}): Camera => ({
  ...{ lon: 7.85, lat: 47.99, zoom: 13, bearingDeg: 0, pitchDeg: 0 },
  ...{ widthPx: 1000, heightPx: 800, minZoom: 14.2 },
  ...more,
});
const SIDE = 2 ** 14;

describe('the camera of a moment later', () => {
  it('is where it is while it stands or nothing is known of it', () => {
    const ahead = new Ahead();
    expect(ahead.of(camera(), 0)).toEqual(camera());
    const later = ahead.of(camera(), 200);
    expect(later.zoom).toBe(13);
    expect(later.lon).toBeCloseTo(7.85, 9);
    expect(later.lat).toBeCloseTo(47.99, 9);
  });

  it('goes on zooming towards the place that stays where it is on the screen', () => {
    const ahead = new Ahead();
    const place = middleOf({ lon: 7.9, lat: 48 });
    // The middle of the view after so many zooms towards that place.
    const from = middleOf(camera());
    const at = (zooms: number) => {
      const x = place.x + (from.x - place.x) * 2 ** -zooms;
      const y = place.y + (from.y - place.y) * 2 ** -zooms;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / SIDE))) * 180) / Math.PI;
      return camera({ lon: (x / SIDE) * 360 - 180, lat, zoom: 13 + zooms });
    };
    ahead.of(at(0), 0);
    ahead.of(at(0.1), 100);
    const soon = ahead.of(at(0.2), 200);
    expect(soon.zoom).toBeCloseTo(13.2 + 1.2, 6);
    const expected = middleOf(at(1.4));
    const found = middleOf(soon);
    expect(found.x).toBeCloseTo(expected.x, 6);
    expect(found.y).toBeCloseTo(expected.y, 6);
  });

  it('goes on in a pan, but no further than half a view', () => {
    const slow = new Ahead();
    slow.of(camera({ zoom: 16 }), 0);
    const near = slow.of(camera({ zoom: 16, lon: 7.8501 }), 200);
    expect(near.lon).toBeCloseTo(7.8501 + 0.0001 * 6, 6);
    const fast = new Ahead();
    fast.of(camera({ zoom: 16 }), 0);
    const far = fast.of(camera({ zoom: 16, lon: 7.95 }), 200);
    const views = ((far.lon - 7.95) / 360) * 512 * 2 ** 16;
    expect(views).toBeCloseTo(500, 3);
  });

  it('forgets the way when the camera rests, and what is long past', () => {
    const ahead = new Ahead();
    ahead.of(camera({ zoom: 10 }), 0);
    ahead.rest();
    expect(ahead.of(camera(), 200)).toEqual(camera());
    expect(ahead.of(camera({ zoom: 14 }), 5000)).toEqual(camera({ zoom: 14 }));
  });
});
