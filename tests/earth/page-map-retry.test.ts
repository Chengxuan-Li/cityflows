import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retryMap } from '../../src/earth/page/map-retry';

describe('asking again for what the flat map lacks', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp() {
    let heard: (event: object) => void = () => {};
    const setUrl = vi.fn();
    const refreshTiles = vi.fn();
    const getSource = (() => ({ url: 'list', setUrl })) as never;
    retryMap({ on: (_, listener) => (heard = listener), refreshTiles, getSource });
    return { fail: (event: object) => heard(event), setUrl, refreshTiles };
  }
  const canonical = { z: 14, x: 8549, y: 5695 };

  it('asks for a tile again, later each time, and at last leaves it', () => {
    const { fail, refreshTiles } = setUp();
    const event = { sourceId: 'map', tile: { tileID: { canonical } } };
    fail(event);
    vi.advanceTimersByTime(999);
    expect(refreshTiles).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refreshTiles).toHaveBeenCalledWith('map', [canonical]);
    fail(event);
    vi.advanceTimersByTime(1999);
    expect(refreshTiles).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refreshTiles).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 9; i++) {
      fail(event);
      vi.advanceTimersByTime(1e6);
    }
    expect(refreshTiles).toHaveBeenCalledTimes(6);
  });

  it('asks again for the list of tiles, without which there is no map', () => {
    const { fail, setUrl, refreshTiles } = setUp();
    fail({ sourceId: 'map' });
    vi.advanceTimersByTime(1000);
    expect(setUrl).toHaveBeenCalledWith('list');
    fail({ error: new Error('of no source') });
    vi.advanceTimersByTime(1e6);
    expect(setUrl).toHaveBeenCalledTimes(1);
    expect(refreshTiles).not.toHaveBeenCalled();
  });
});
