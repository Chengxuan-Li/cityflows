/** The Look panel in the page (bar.ts opens it), in the app's own style: it stands in a shadow root, so that
 * the app's stylesheet and the page's do not meet. */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import styles from '../../ui/app.css?inline';
import { LookPanel, type Shown } from './look-panel';

/** Puts the panel into an element of the page. */
export function mountLook(into: HTMLElement) {
  const shadow = into.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  // The names of the app's colours and sizes stand on its root; here that is the element.
  style.textContent = styles.replace(/:root\b/g, ':host');
  const place = document.createElement('div');
  place.style.pointerEvents = 'auto';
  shadow.append(style, place);
  const root = createRoot(place);
  return {
    show: (shown: Shown) => root.render(createElement(LookPanel, shown)),
    remove: () => root.unmount(),
  };
}
