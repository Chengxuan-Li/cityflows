import { describe, expect, it } from 'vitest';
import { discPx, globeBeside, hasGrown, movedFor, zoomFor } from '../../src/earth/page/first-globe';

const START = { zoom: 1.9, lat: 28 };

describe('the globe of the first page', () => {
  it('is as large as the map draws it', () => {
    // Measured in a picture of 1211 x 908.
    expect(discPx(START, 908)).toBeCloseTo(281, -0.5);
    for (const height of [390, 908, 1080])
      expect(zoomFor(discPx(START, height), START.lat, height)).toBeCloseTo(START.zoom, 6);
  });

  // The page's size, where the text ends and the height of the credits, as in a browser.
  it.each([
    [360, 640, 350, 290, 84],
    [360, 780, 350, 290, 84],
    [768, 1024, 436, 280, 45],
    [1024, 768, 436, 496, 45],
    [1211, 908, 436, 611, 27],
    [1440, 900, 436, 609, 27],
    [1920, 1080, 436, 699, 27],
    [844, 390, 436, 299, 45],
  ])(
    'stands clear of the text and in the page at %i x %i',
    (width, height, right, bottom, foot) => {
      const most = discPx(START, height);
      const { radius, x, y } = globeBeside({ right, bottom }, { width, height }, foot, most);
      const [cx, cy] = [width / 2 + x, height / 2 + y];
      expect(cx - radius >= right + 20 || cy - radius >= bottom + 20).toBe(true);
      expect(cx - radius).toBeGreaterThanOrEqual(0);
      expect(cy - radius).toBeGreaterThanOrEqual(0);
      expect(cx + radius).toBeLessThanOrEqual(width);
      expect(cy + radius).toBeLessThanOrEqual(height - foot);
      expect(radius).toBeGreaterThan(100);
      expect(radius).toBeLessThanOrEqual(most);
    },
  );

  it('stays in the middle where there is room', () => {
    const wide = globeBeside({ right: 436, bottom: 699 }, { width: 1920, height: 1080 }, 27, 288);
    expect(wide).toEqual({ radius: 288, x: 0, y: 0 });
  });

  it('comes back to the middle as it grows, before the edge of the map shows', () => {
    const page = { width: 1211, height: 908 };
    const globe = globeBeside({ right: 436, bottom: 611 }, page, 27, 281);
    expect(movedFor(globe, 281, page)).toEqual({ x: globe.x, y: globe.y });
    let last = globe.x;
    for (let now = 282; now < 700; now += 5) {
      const { x } = movedFor(globe, now, page);
      expect(x).toBeLessThanOrEqual(last);
      if (now > page.width / 2) expect(x).toBe(0);
      last = x;
    }
    expect([hasGrown(globe, 281), hasGrown(globe, 300)]).toEqual([false, true]);
  });
});
