import type { ReactNode } from 'react';
import type { LayerVisibility } from '../render/types';
import { PanelDisclosure } from './controls';
import { groups, labels, lower, type Layer } from './show-layers';

// The Show page's groups of layers and their switches, apart from the app's store: the globe's page
// shows some of them too (src/earth/scene/look-panel.tsx).

/** A layer's checkbox. */
export function LayerBox({
  layer,
  layers,
  label = labels[layer],
  onToggle,
}: {
  layer: Layer;
  layers: LayerVisibility;
  label?: string;
  onToggle: (layer: Layer) => void;
}) {
  return (
    <label className="check-row">
      <input
        type="checkbox"
        checked={layers[layer]}
        disabled={layer === 'overheadLines' && !layers.rail}
        onChange={() => onToggle(layer)}
      />
      {label}
    </label>
  );
}

/** The groups, each with a switch for all of its layers. */
export function LayerGroups({
  layers,
  available,
  expanded,
  onExpand,
  onChange,
  extra,
}: {
  layers: LayerVisibility;
  available: (layer: Layer) => boolean;
  /** Whether a group is open. */
  expanded: (group: string) => boolean;
  onExpand: (group: string) => void;
  onChange: (next: Partial<LayerVisibility>) => void;
  /** What stands under a group's own layers; `alone`, also where it has none. */
  extra?: (group: string) => { alone: boolean; content: ReactNode } | undefined;
}) {
  return groups.map(({ key, title, layers: all }) => {
    const shown = all.filter(available);
    const more = extra?.(key);
    if (!shown.length && !more?.alone) return null;
    const on = shown.filter((layer) => layers[layer]).length;
    return (
      <PanelDisclosure
        key={key}
        open={expanded(key)}
        onToggle={() => onExpand(key)}
        title={title}
        note={shown.length ? `${on} of ${shown.length}` : undefined}
        sub={
          shown.length
            ? shown
                .map((layer, index) => (index ? lower(labels[layer]!) : labels[layer]))
                .join(', ')
            : '3D view'
        }
        trailing={
          shown.length > 0 && (
            <input
              type="checkbox"
              role="switch"
              aria-label={`All ${title.toLowerCase()} layers`}
              checked={on > 0}
              onChange={() => onChange(Object.fromEntries(shown.map((layer) => [layer, on === 0])))}
            />
          )
        }
      >
        {shown.map((layer) => (
          <LayerBox
            key={layer}
            layer={layer}
            layers={layers}
            onToggle={() => onChange({ [layer]: !layers[layer] })}
          />
        ))}
        {more?.content}
      </PanelDisclosure>
    );
  });
}
