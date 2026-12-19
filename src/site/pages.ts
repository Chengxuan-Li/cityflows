// TASK-530: what the build writes into the static pages (vite.config.ts `sitePages`): the site's
// name, here only, and the city cards of the front page, from `realPlaces`.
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

/** The `<li>` cards of one kind; each picture is `src/site/img/<id>.webp`, 16:10. */
export function cards(kind: 'city' | 'airport') {
  const places = order.map((id) => {
    const place = realPlaces.find((entry) => entry.id === id);
    if (!place) throw new Error(`The front page lists ${id}, which is not a real place`);
    return place;
  });
  const missing = realPlaces.filter(({ id }) => !order.includes(id));
  if (missing.length) throw new Error(`The front page misses ${missing.map(({ id }) => id)}`);
  return places
    .filter((place) => place.kind === kind)
    .map(
      ({ id, name, note, opensS }, index) => `<li class="card"><a href="./?city=${id}">
  <div class="meta"><span>${String.fromCharCode(65 + index)}</span><span>${kind}</span></div>
  <div class="pic"><img src="/src/site/img/${id}.webp" width="800" height="500" alt="" loading="lazy" /></div>
  <h3>${name}</h3>
  <p class="note">${note}</p>
  <p class="size${opensS > largeS ? ' large' : ''}">${opensLabel(opensS)}</p>
</a></li>`,
    )
    .join('\n');
}
