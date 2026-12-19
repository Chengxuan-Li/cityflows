import { DisclosureGroup } from './controls';
import { useAppStore } from './store';
import { PlaceOptions } from './tools/place-options';
import { RoadOptions } from './tools/road-options';
import { AirsideToolOptions } from './tools/airside-options';
import { TransitToolOptions } from './tools/transit-options';

const toolTitles = {
  road: 'Road',
  place: 'Place',
  ramp: 'Ramp',
  roundabout: 'Roundabout',
  airside: 'Airside',
  transit: 'Transit',
};

/** The active drawing tool's options (a preview build's editing tools), in the details panel's
 *  place while nothing is selected. */
export function ToolOptions() {
  const tool = useAppStore((state) => state.tool);
  const roadOptions = useAppStore((state) => state.roadOptions);
  const placeKind = useAppStore((state) => state.placeKind);
  const placeHint = useAppStore((state) => state.placeHint);
  const roundaboutHint = useAppStore((state) => state.roundaboutHint);
  const roundaboutOffer = useAppStore((state) => state.roundaboutOffer);
  const busy = useAppStore((state) => state.busy);
  const airsideOptions = useAppStore((state) => state.airsideOptions);
  if (tool === 'select') return null;
  return (
    <DisclosureGroup title={`${toolTitles[tool]} tool`}>
      {tool === 'road' && (
        <RoadOptions
          value={roadOptions}
          onChange={(roadOptions) => useAppStore.setState({ roadOptions })}
        />
      )}
      {tool === 'place' && (
        <PlaceOptions
          value={placeKind}
          onChange={(placeKind) => useAppStore.setState({ placeKind })}
          hint={placeHint}
        />
      )}
      {tool === 'airside' && (
        <AirsideToolOptions
          value={airsideOptions}
          onChange={(airsideOptions) => useAppStore.setState({ airsideOptions })}
        />
      )}
      {tool === 'transit' && <TransitToolOptions />}
      {tool === 'ramp' && (
        <p className="muted tool-help">
          Pick a start road, then an end road · Enter or click to build · Esc cancels
        </p>
      )}
      {tool === 'roundabout' && (
        <>
          <p className="muted tool-help">
            Drag from a junction to size a roundabout · Drag its handles to move or resize it ·
            Click its center to remove, a mini-roundabout's too · Esc cancels
          </p>
          {roundaboutHint && (
            <p className="tool-help" role="status" aria-label="Roundabout size">
              {roundaboutHint}
            </p>
          )}
          {roundaboutOffer && (
            <div className="tool-help" role="status" aria-label="Roundabout refused">
              <p>{roundaboutOffer.reason}</p>
              {roundaboutOffer.mini === null ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const { commit } = useAppStore.getState();
                    useAppStore.setState({ roundaboutOffer: null });
                    void commit({ kind: 'addMiniRoundabout', nodeId: roundaboutOffer.nodeId });
                  }}
                >
                  Mini-roundabout instead
                </button>
              ) : (
                <p className="muted">No mini-roundabout either: {roundaboutOffer.mini}</p>
              )}
            </div>
          )}
        </>
      )}
    </DisclosureGroup>
  );
}
