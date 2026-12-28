import type { PlacedVehicleLabel } from '../render/vehicle-labels';

/**
 * TASK-711: the vehicle labels as interface chips over the map, as the callouts are
 * (`callouts.ts`): a train's line badge (in the line's colour) and destination, or an aircraft's
 * callsign and registration over what it does, held over the vehicle on a leader.
 * The layout places them every frame (`VehicleLabelLayout`); here each placed label keeps its
 * element while it shows, moved to its vehicle's point each frame at sub-pixel steps, and a new
 * one fades in.
 */
export class VehicleLabelChips {
  private readonly items = new Map<
    string,
    { element: HTMLElement; chip: HTMLElement; leader: HTMLElement; text: string; key: string }
  >();
  private readonly spare: HTMLElement[] = [];
  private count = -1;

  constructor(private readonly root: HTMLElement) {}

  update(labels: readonly PlacedVehicleLabel[]) {
    const seen = new Set<string>();
    for (const label of labels) {
      seen.add(label.key);
      let item = this.items.get(label.key);
      if (!item) {
        const element = this.spare.pop() ?? this.make();
        element.hidden = false;
        element.dataset.kind = label.kind;
        element.dataset.key = label.key;
        // Shown again, its fade-in (app.css) starts over.
        this.root.append(element);
        item = {
          element,
          chip: element.querySelector('.map-vehicle-chip')!,
          leader: element.querySelector('.map-vehicle-leader')!,
          text: '',
          key: '',
        };
        this.items.set(label.key, item);
      }
      const slot = `${label.dx}/${label.dy}/${label.width}`;
      const badge = label.badge;
      const words = `${badge ? `${badge.text}|${badge.background}|${badge.color}|${badge.border}` : ''}/${label.text}/${label.aside ?? ''}/${label.detail ?? ''}`;
      if (item.text !== words) {
        item.text = words;
        const [badgeEl, textEl, asideEl, detailEl] = ['badge', 'text', 'aside', 'detail'].map(
          (part) => item.chip.querySelector<HTMLElement>(`.map-vehicle-${part}`)!,
        ) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
        badgeEl.hidden = !badge;
        if (badge) {
          badgeEl.textContent = badge.text;
          Object.assign(badgeEl.style, {
            background: badge.background,
            color: badge.color,
            borderColor: badge.border,
          });
        }
        textEl.textContent = label.text;
        asideEl.hidden = !label.aside;
        asideEl.textContent = label.aside ?? '';
        detailEl.hidden = !label.detail;
        detailEl.textContent = label.detail ?? '';
        item.chip.classList.toggle('two-lines', !!label.detail);
      }
      if (item.key !== slot) {
        item.key = slot;
        Object.assign(item.chip.style, {
          left: `${label.dx}px`,
          top: `${label.dy}px`,
          width: `${label.width}px`,
          height: `${label.height}px`,
        });
        Object.assign(item.leader.style, {
          top: `${label.dy + label.height}px`,
          height: `${-label.dy - label.height}px`,
        });
      }
      item.element.style.transform = `translate(${label.x.toFixed(2)}px, ${label.y.toFixed(2)}px)`;
    }
    for (const [key, item] of this.items)
      if (!seen.has(key)) {
        item.element.hidden = true;
        item.element.remove();
        this.spare.push(item.element);
        this.items.delete(key);
      }
    if (labels.length !== this.count) {
      this.count = labels.length;
      this.root.dataset.labels = String(labels.length);
    }
  }

  clear() {
    if (this.items.size || this.count !== 0) this.update([]);
  }

  private make() {
    const element = document.createElement('div');
    element.className = 'map-vehicle-label';
    const leader = document.createElement('span');
    leader.className = 'map-vehicle-leader';
    const chip = document.createElement('span');
    chip.className = 'map-vehicle-chip';
    const span = (name: string) => {
      const part = document.createElement('span');
      part.className = `map-vehicle-${name}`;
      return part;
    };
    const line = span('line');
    line.append(span('badge'), span('text'), span('aside'));
    chip.append(line, span('detail'));
    element.append(leader, chip);
    return element;
  }
}
