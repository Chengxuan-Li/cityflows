// TASK-530: index.html is both the front page and the app. The inline script in its <head> marks
// <html data-app> when the address opens a city (`?city=`, also `?debug` and `?hints`), and
// only then is the app's bundle fetched; the front page itself needs no more than this file.
import { themeSwitch } from './theme';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md): `?tiled` opens the tiled page in place
// of the app, without the app's bundle or the project.
if ('app' in document.documentElement.dataset && new URLSearchParams(location.search).has('tiled'))
  void import('../tiled/page');
else if ('app' in document.documentElement.dataset) void import('../main');
else themeSwitch();
