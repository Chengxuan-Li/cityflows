import { describe, expect, it } from 'vitest';
import { Woods } from '../../src/earth/page/woods';

describe('the trees of the woods', () => {
  it('grow all at once, when the tiles of the view a flight ends at stand and fill the picture', () => {
    const woods = new Woods();
    expect(woods.stand(0, false, 14.1, { pending: 0, endZoom: 15.7 })).toBe(false);
    expect(woods.stand(100, true, 14.4, { pending: 3, endZoom: 15.7 })).toBe(false);
    expect(woods.stand(300, true, 14.9, { pending: 0, endZoom: 15.7 })).toBe(false);
    expect(woods.stand(500, true, 15.3, { pending: 1, endZoom: 15.7 })).toBe(false);
    expect(woods.stand(600, true, 15.3, { pending: 0, endZoom: 15.7 })).toBe(true);
  });

  it('stay while the visitor goes on, until the blocks are back', () => {
    const woods = new Woods();
    expect(woods.stand(0, true, 15, { pending: 0 })).toBe(true);
    expect(woods.stand(100, true, 14.3, { pending: 5 })).toBe(true);
    expect(woods.stand(200, false, 13.9, { pending: 0 })).toBe(false);
    expect(woods.stand(300, true, 14.3, { pending: 5 })).toBe(false);
  });

  it('do not wait for ever', () => {
    const woods = new Woods();
    expect(woods.stand(1000, true, 15.7, { pending: 4 })).toBe(false);
    expect(woods.stand(4900, true, 15.7, { pending: 4 })).toBe(false);
    expect(woods.stand(5100, true, 15.7, { pending: 4 })).toBe(true);
  });
});
