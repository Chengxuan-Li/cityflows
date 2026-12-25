// TASK-530: index.html is both the front page and the app. The inline script in its <head> marks
// <html data-app> when the address opens a city (`?city=`, also `?debug` and `?hints`), and
// only then is the app's bundle fetched; the front page itself needs no more than this file.
import { themeSwitch } from './theme';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md): `?tiled` opens the region in the app's
// interface without a project (src/tiled/app.tsx); `?tiled&debug` the developers' tiled page, with
// its counters and the demo camera, without the app's bundle.
const query = new URLSearchParams(location.search);
if ('app' in document.documentElement.dataset && query.has('tiled'))
  void (query.has('debug') ? import('../tiled/page') : import('../tiled/app'));
else if ('app' in document.documentElement.dataset) void import('../main');
else themeSwitch();
