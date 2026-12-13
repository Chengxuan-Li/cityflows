// TASK-530: the pages' light/dark switch (TASK-526 theme.js). The inline script in each page's
// <head> applies a remembered choice before the first paint; this labels the button, flips
// <html data-theme> and remembers the choice. A first visit follows the system.

const key = 'citywright.ui-theme';
const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');
const current = () => root.dataset.theme ?? (system.matches ? 'dark' : 'light');

export function themeSwitch() {
  const buttons = document.querySelectorAll<HTMLButtonElement>('.ui-theme');
  const sync = () => {
    const label = current() === 'dark' ? 'Light interface' : 'Dark interface';
    for (const button of buttons) {
      button.setAttribute('aria-label', label);
      button.title = label;
    }
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const next = current() === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try {
        localStorage.setItem(key, next);
      } catch {
        // Storage blocked: the choice lasts for this page only.
      }
      sync();
    });
  }
  system.addEventListener('change', sync);
  sync();
}
