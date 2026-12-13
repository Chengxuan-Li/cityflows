// TASK-530: index.html is both the front page and the app. The inline script in its <head> marks
// <html class="app"> when the address opens a city (`?city=`, also `?debug` and `?hints`), and
// only then is the app's bundle fetched; the front page itself needs no more than this file.
import { themeSwitch } from './theme';

if (document.documentElement.classList.contains('app')) void import('../main');
else themeSwitch();
