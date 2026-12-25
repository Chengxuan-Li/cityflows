// TASK-530: what the build writes into the static pages (vite.config.ts `sitePages`): the site's
// name, here only, and the city cards of the front page, from `realPlaces` (and a tiled region's,
// on a build that names its tiles).
import { realPlaces } from '../ui/real-places';

/** The site's name on the front page and the docs (owner, 2026-12-13); the address stays /cityflows/. */
export const siteName = 'Citywright';

/** The front page's order (TASK-526 mockups), cities then airports; every real place once. */
const order = [
  'freiburg',
  'luebeck',
  'york',
  'munich',
  'philadelphia',
  'sindelfingen',
  'london-city-airport',
  'boston-logan',
  'zurich-airport',
  'heathrow',
];

/** Over this, a place is large and its opening time shows in amber. */
const largeS = 10;

export const opensLabel = (seconds: number) =>
  seconds > largeS ? `Large: about ${seconds} s to open` : `Opens in about ${seconds} s`;

/** The tiled regions (src/tiled/app.tsx, `?city=<id>&tiled`), streamed from their tiles. A build
 * names its region's tiles by `VITE_CITYFLOWS_TILED_TILES` (relative to the site, as
 * `tiles/a2-lite/`), and only such a build lists the region on the front page. */
export const tiledRegions = [
  { id: 'a2', name: 'Frankfurt Rhine-Main', note: 'Tiled region, morning peak, synthetic traffic' },
] as const;

/** A tiled region's card: no picture (the region has no project to take one from). */
const regionCard = (
  { id, name, note }: (typeof tiledRegions)[number],
  letter: string,
) => `<li class="card region"><a href="./?city=${id}&amp;tiled">
  <div class="meta"><span>${letter}</span><span>region</span></div>
  <div class="pic"></div>
  <h3>${name}</h3>
  <p class="note">${note}</p>
  <p class="size">Streams as you look round</p>
</a></li>`;

/** The `<li>` cards of one kind; each picture is `src/site/img/<id>.webp`, 16:10. With `tiles` (the
 * build's `VITE_CITYFLOWS_TILED_TILES`) the cities end with the tiled regions' cards. */
export function cards(kind: 'city' | 'airport', tiles?: string) {
  const places = order.map((id) => {
    const place = realPlaces.find((entry) => entry.id === id);
    if (!place) throw new Error(`The front page lists ${id}, which is not a real place`);
    return place;
  });
  const missing = realPlaces.filter(({ id }) => !order.includes(id));
  if (missing.length) throw new Error(`The front page misses ${missing.map(({ id }) => id)}`);
  const shown = places.filter((place) => place.kind === kind);
  const regions =
    kind === 'city' && tiles
      ? tiledRegions.map((region, k) =>
          regionCard(region, String.fromCharCode(65 + shown.length + k)),
        )
      : [];
  return shown
    .map(
      ({ id, name, note, opensS }, index) => `<li class="card"><a href="./?city=${id}">
  <div class="meta"><span>${String.fromCharCode(65 + index)}</span><span>${kind}</span></div>
  <div class="pic"><img src="/src/site/img/${id}.webp" width="800" height="500" alt="" loading="lazy" /></div>
  <h3>${name}</h3>
  <p class="note">${note}</p>
  <p class="size${opensS > largeS ? ' large' : ''}">${opensLabel(opensS)}</p>
</a></li>`,
    )
    .concat(regions)
    .join('\n');
}
