import { describe, expect, it } from 'vitest';
import { cards } from './pages';

// The front page's tiled region card shows only on a build that names the region's tiles
// (VITE_CITYFLOWS_TILED_TILES, the Cloudflare site); the GitHub Pages build's cards stay as they were.
describe('front page cards', () => {
  it('lists the tiled region after the cities only with its tiles named', () => {
    const plain = cards('city');
    expect(plain).not.toContain('Frankfurt Rhine-Main');
    expect(cards('city', '')).toBe(plain);

    const withRegion = cards('city', 'tiles/a2-lite/');
    expect(withRegion.startsWith(plain)).toBe(true);
    expect(withRegion.slice(plain.length)).toContain('href="./?city=a2&amp;tiled"');
    expect(withRegion.slice(plain.length)).toContain(
      'Tiled region, morning peak, synthetic traffic',
    );
    expect(cards('airport', 'tiles/a2-lite/')).toBe(cards('airport'));
  });
});
