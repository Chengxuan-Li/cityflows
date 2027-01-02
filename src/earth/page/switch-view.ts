/** From the page's own drawing, the editor, to the detailed scene (../scene) and back. The page opens anew
 * at the other address, for each of the two starts clean that way. What the address does not hold of the
 * visitor's goes along in the tab's store. */
import './switch-view.css';
import type { View } from './address';
import type { KeptRules } from './rules-wire';
import type { Scene } from './which-view';

const KEY = 'earth-switch';
/** The state of the browser's history on both sides of a switch: its Back is a switch too. */
export const SWITCHED = 'switched';

/** What the view that was left had and the other one does not show. */
export interface Left {
  comparing?: boolean;
  /** A building's card was open. */
  card?: boolean;
  /** A file of the visitor's stood in the town. */
  model?: boolean;
  /** Another light, look or choice of layers than the editor draws. */
  look?: boolean;
  /** The detailed view was too slow on this device, and the page left it by itself. */
  slow?: boolean;
}
/** What the detailed scene cannot do here. */
interface Lacks {
  /** A weak device: no full piece comes. */
  plain?: boolean;
  /** The look takes the colours out. */
  white?: boolean;
}

export interface Kept {
  /** The address it goes with: for any other it does not count. */
  hash: string;
  /** Exactly: the address rounds it. */
  view: View;
  rules?: KeptRules;
  left: Left;
  /** The view that opens, where the address does not name it (which-view.ts). */
  to?: Scene;
}

export function keepSwitch(kept: Kept) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Without a store the page opens as from a link: the same rules, with nothing to undo.
  }
}

/** What was kept for this address, once: a later reload begins anew. */
export function takeSwitch(hash: string): Kept | undefined {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    sessionStorage.removeItem(KEY);
    if (kept?.hash === hash) return kept;
  } catch {
    // As above.
  }
  return undefined;
}

const sentences: Record<keyof (Left & Lacks), string> = {
  comparing: 'Compare works in the editor only.',
  card: 'Building cards are in the editor only.',
  model: 'Drop your model again in the editor.',
  look: 'Look and Show work in the detailed view only.',
  slow: 'The detailed view was slow on this device, so this is the lighter one.',
  plain: 'On this device the streets stay plain.',
  white: 'All white hides your rules’ colours.',
};
export const REFUSED = 'The detailed view cannot be shown here.';

/** What the view that opened does not show, in a line; empty where there is nothing to say. */
export const notShown = (missing: Left & Lacks) =>
  (Object.keys(sentences) as (keyof typeof sentences)[])
    .filter((key) => missing[key])
    .map((key) => sentences[key])
    .join(' ');

/** The editor's button, in the bar at the top, where the scene's own bar has the way back; and the line
 * under the search box, which goes as the visitor moves the map. */
export function wireSwitch(toOther: () => void) {
  const button = document.createElement('button');
  Object.assign(button, { type: 'button', className: 'switch-view', textContent: 'Detailed view' });
  button.addEventListener('click', toOther);
  document.querySelector('.bar')!.append(button);
  const line = document.createElement('p');
  line.className = 'said switch-said';
  line.setAttribute('role', 'status');
  document.querySelector('.ask')!.append(line);
  return {
    /** The editor is what is shown. */
    inEditor: (is: boolean) => (button.hidden = !is),
    say: (text: string) => (line.textContent = text),
  };
}
