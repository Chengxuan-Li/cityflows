/** The Look and Show panel in the page (bar.ts opens it), in the app's own style: it stands in a shadow root, so that
 * the app's stylesheet and the page's do not meet. */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import styles from '../../ui/app.css?inline';
import { LookPanel, type Shown } from './look-panel';

/** The tooltip of a row's last button hangs over the panel's edge, for which the panel can be scrolled
 * sideways and shows a bar at its foot. */
const INSIDE = `
.panel-body { overflow-x: hidden; }
.segmented .tooltip-anchor:last-child > .tooltip { right: 0; left: auto; translate: none; }
`;

/** Puts the panel into an element of the page. */
export function mountLook(into: HTMLElement) {
  const shadow = into.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  // The names of the app's colours and sizes stand on its root; here that is the element.
  style.textContent = styles.replace(/:root\b/g, ':host') + INSIDE;
  const place = document.createElement('div');
  place.style.pointerEvents = 'auto';
  shadow.append(style, place);
  const root = createRoot(place);
  return {
    show: (shown: Shown) => root.render(createElement(LookPanel, shown)),
    remove: () => root.unmount(),
  };
}
