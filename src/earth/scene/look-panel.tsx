/** The app's own Look and Show pages over the town, with the app's own markup and parts. */
import { useState } from 'react';
import type { LonLat } from '../../geo/projection';
import { CloseButton, PanelDisclosure } from '../../ui/controls';
import { LayerGroups } from '../../ui/layer-groups';
import { RenderingSettings } from '../../ui/look-advanced';
import { LookBlocks } from '../../ui/look-blocks';
import { MoreLook } from '../../ui/look-more';
import { moreText, useUpdate } from '../../ui/visual-fields';
import { offers, useLayers } from './layers';

export type Page = 'look' | 'show';

export interface Shown {
  page: Page;
  origin: LonLat;
  /** Full pieces come here, not the plain town alone. */
  pieces: boolean;
  onClose(): void;
}

/** What is open, for as long as the panel is there. */
function useOpen() {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((was) => new Set(was.has(key) ? [...was].filter((k) => k !== key) : [...was, key]));
  return { open, toggle };
}
type Open = ReturnType<typeof useOpen>;

/** `aside.side-panel` as src/ui/side-panel.tsx has it, whose pages take the app's store. */
export function LookPanel({ page, origin, pieces, onClose }: Shown) {
  const open = useOpen();
  const title = page === 'look' ? 'Look' : 'Show';
  return (
    <aside className="side-panel" aria-label={title}>
      <div className="sheet-grabber-bar" aria-hidden="true" />
      <div className="panel-head">
        <h2 className="ui-label">{title}</h2>
        <CloseButton label={`Close ${title}`} onClick={onClose} />
      </div>
      <div className="panel-body" key={page}>
        {page === 'look' ? (
          <LookPage {...open} origin={origin} />
        ) : (
          <ShowPage {...{ ...open, pieces }} />
        )}
      </div>
    </aside>
  );
}

function LookPage({ origin, open, toggle }: Open & { origin: LonLat }) {
  const { update, confirm } = useUpdate();
  const part = (key: string) => ({ open: open.has(key), onToggle: () => toggle(key) });
  // No car, train or aircraft moves here.
  const without = { view3d: true, hasAirside: false, hasVehicles: false, update };
  return (
    <section className="look-page">
      <LookBlocks
        view3d
        gpu={null}
        origin={origin}
        clock="the time at this place now"
        where="under More"
        update={update}
      />
      <div className="sep" />
      <PanelDisclosure title="More" {...part('more')} sub={moreText(true)}>
        <MoreLook {...without} origin={origin} hasRail={false} />
      </PanelDisclosure>
      <PanelDisclosure
        title="Advanced"
        {...part('advanced')}
        sub="What the quality sets: shadows, occlusion, water, weather, render scale"
      >
        <RenderingSettings {...without} />
      </PanelDisclosure>
      {confirm}
    </section>
  );
}

function ShowPage({ pieces, open, toggle }: Open & { pieces: boolean }) {
  const { layers, buildings } = useLayers();
  const { setState } = useLayers;
  return (
    <section className="show-page" aria-label="Map layers">
      <LayerGroups
        layers={layers}
        available={offers(pieces)}
        expanded={(key) => open.has(key)}
        onExpand={toggle}
        onChange={(next) => setState({ layers: { ...layers, ...next } })}
        extra={(key) =>
          key === 'nature'
            ? {
                alone: true,
                content: (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={buildings}
                      onChange={() => setState({ buildings: !buildings })}
                    />
                    Buildings
                  </label>
                ),
              }
            : undefined
        }
      />
    </section>
  );
}
