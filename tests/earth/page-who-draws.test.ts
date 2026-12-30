import { describe, expect, it, vi } from 'vitest';
import { WhoDraws } from '../../src/earth/page/who-draws';

type App = { covers: boolean };
const app: App = { covers: false };

describe('who draws the town', () => {
  it('is the app’s scene: the page loads no buildings beside it', async () => {
    const load = vi.fn();
    const draws = new WhoDraws<App, string>(true, load, () => {});
    draws.see('a search');
    await draws.open(() => Promise.resolve(app));
    draws.see('the way there');
    expect(load).not.toHaveBeenCalled();
    expect(draws.app).toBe(app);
  });

  it('is the page where the script of the scene does not come', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const load = vi.fn();
    const draws = new WhoDraws<App, string>(true, load, () => draws.see('the town now'));
    await draws.open(() => Promise.reject(new Error('no script')));
    expect(draws.byApp).toBe(false);
    expect(load).toHaveBeenCalledWith('the town now');
    vi.restoreAllMocks();
  });

  it('stays the page once the scene is given up, also while its script came', async () => {
    const onOwn = vi.fn();
    const draws = new WhoDraws<App, string>(true, () => {}, onOwn);
    const opened = draws.open(() => {
      draws.own();
      return Promise.resolve(app);
    });
    expect(await opened).toBeUndefined();
    draws.own();
    expect(onOwn).toHaveBeenCalledOnce();
  });

  it('leaves the blocks from afar in sight until the scene covers the ground', async () => {
    const scene = { covers: false };
    const draws = new WhoDraws<App, string>(
      true,
      () => {},
      () => {},
    );
    expect(draws.covered).toBe(false);
    await draws.open(() => Promise.resolve(scene));
    expect(draws.covered).toBe(false);
    scene.covers = true;
    expect(draws.covered).toBe(true);
    draws.own();
    expect(draws.covered).toBe(false);
  });
});
