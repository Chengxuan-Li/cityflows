// TASK-530: the pages' light/dark switch (TASK-526 theme.js). The inline script in each page's
// <head> applies a remembered choice before the first paint; this labels the button, flips
// <html data-theme> and remembers the choice. A first visit follows the system. TASK-531: the
// app's interface switch shares the key and these functions (src/ui/appearance-store.ts).

export type UiTheme = 'light' | 'dark';

export const uiThemeKey = 'citywright.ui-theme';
const darkQuery = '(prefers-color-scheme: dark)';

/** The remembered choice, or null to follow the system. Storage can be missing or blocked. */
export function storedTheme(storage: Pick<Storage, 'getItem'> | undefined): UiTheme | null {
  try {
    const value = storage?.getItem(uiThemeKey);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

/** Remembers the choice and marks <html data-theme>. */
export function setUiTheme(next: UiTheme) {
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(uiThemeKey, next);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
}

/** The switch's label: the theme it turns to. */
export const themeLabel = (current: UiTheme) =>
  current === 'dark' ? 'Light interface' : 'Dark interface';

export function themeSwitch() {
  const system = matchMedia(darkQuery);
  const current = (): UiTheme =>
    (document.documentElement.dataset.theme as UiTheme | undefined) ??
    (system.matches ? 'dark' : 'light');
  const buttons = document.querySelectorAll<HTMLButtonElement>('.ui-theme');
  const sync = () => {
    const label = themeLabel(current());
    for (const button of buttons) {
      button.setAttribute('aria-label', label);
      button.title = label;
    }
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      setUiTheme(current() === 'dark' ? 'light' : 'dark');
      sync();
    });
  }
  system.addEventListener('change', sync);
  sync();
}
