import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { useAppStore, type PhoneSheet } from './store';

/** The phone layout of app.css (its `@media (max-width: 600px)` rules). */
const phoneQuery = '(max-width: 600px)';

export function usePhone() {
  return useSyncExternalStore(
    (notify) => {
      const query = matchMedia(phoneQuery);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => matchMedia(phoneQuery).matches,
    // Rendered outside a browser (tests): the computer's layout.
    () => false,
  );
}

/** TASK-196, TASK-534: reports a phone sheet's height to the store each time it settles: not while
 *  it is dragged (`data-dragging`) or its height eases (a CSS transition), so the map moves once
 *  per change rather than on every frame. */
export function useSheetReport(ref: RefObject<HTMLElement | null>, sheet: PhoneSheet, on = true) {
  useEffect(() => {
    if (!on) return;
    const element = ref.current!;
    const { reportSheet } = useAppStore.getState();
    const report = () => {
      if (element.dataset.dragging === undefined && !element.getAnimations().length)
        reportSheet(sheet, element.offsetHeight);
    };
    const observer = new ResizeObserver(report);
    observer.observe(element);
    element.addEventListener('transitionend', report);
    element.addEventListener('transitioncancel', report);
    return () => {
      observer.disconnect();
      element.removeEventListener('transitionend', report);
      element.removeEventListener('transitioncancel', report);
      reportSheet(sheet, null);
    };
  }, [ref, sheet, on]);
}
