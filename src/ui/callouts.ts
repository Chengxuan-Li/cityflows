import type { Vec2 } from '../geo/vec2';
import type { Callout3D } from '../render3d/callouts';

/**
 * Plan v2, step 5: the 3D view's callouts as interface chips over the canvas, so they take the
 * app's own type and tokens, stay sharp and can be clicked. The 3D scene places them when the
 * camera settles; every frame they follow their points on screen. A click flies the camera to
 * the place.
 */
export class CalloutLayer {
  private version = -1;
  private items: { callout: Callout3D; element: HTMLElement }[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly onPick: (centre: Vec2) => void,
  ) {}

  /** Shows `callouts` (placed again whenever `version` changes) at their points for this frame. */
  update(
    callouts: readonly Callout3D[],
    version: number,
    toScreen: (spot: Callout3D['anchor']) => { x: number; y: number } | null,
  ) {
    if (version !== this.version) {
      this.version = version;
      this.build(callouts);
    }
    for (const { callout, element } of this.items) {
      const at = toScreen(callout.anchor);
      element.hidden = !at;
      if (at) element.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
    }
  }

  clear() {
    if (this.version === -1 && !this.items.length) return;
    this.version = -1;
    this.build([]);
  }

  private build(callouts: readonly Callout3D[]) {
    this.root.replaceChildren();
    this.items = callouts.map((callout) => {
      const element = document.createElement('div');
      element.className = 'map-callout';
      element.dataset.kind = callout.subject.kind;
      if (!callout.overIcon) {
        const dot = document.createElement('span');
        dot.className = 'map-callout-dot';
        element.append(dot);
      }
      const leader = document.createElement('span');
      leader.className = 'map-callout-leader';
      const top = callout.dy + callout.height;
      leader.style.top = `${top}px`;
      leader.style.height = `${callout.slot.leaderPx}px`;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'map-callout-chip';
      chip.textContent = callout.text;
      chip.title = callout.subject.text;
      chip.style.left = `${callout.dx}px`;
      chip.style.top = `${callout.dy}px`;
      chip.style.width = `${callout.width}px`;
      chip.style.height = `${callout.height}px`;
      chip.addEventListener('click', () => this.onPick(callout.subject.pos));
      element.append(leader, chip);
      this.root.append(element);
      return { callout, element };
    });
    this.root.dataset.callouts = String(callouts.length);
  }
}
