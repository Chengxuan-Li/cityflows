import { roundaboutLayout, type RoundaboutArm } from '../../editor/commands/roundabout';
import type { City, Command, Node } from '../../schema';
import { SegmentedControl } from '../controls';
import { useAppStore } from '../store';
import { NumberField } from './number-field';

const compass = [
  'East',
  'South-east',
  'South',
  'South-west',
  'West',
  'North-west',
  'North',
  'North-east',
];

/** The arm's direction from the center (x east, y south) and its street name. */
function armLabel(arm: RoundaboutArm) {
  const sector = Math.round(arm.bearing / (Math.PI / 4));
  const side = compass[(sector + 8) % 8]!;
  return arm.name ? `${side} · ${arm.name}` : side;
}

const laneOptions = (max: number) =>
  Array.from({ length: max }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));

/** TASK-389: a roundabout's radius, ring lanes and arms; each change is one undoable edit. */
export function RoundaboutInspector({ node, city }: { node: Node; city: City }) {
  const { commit } = useAppStore.getState();
  const busy = useAppStore((state) => state.busy);
  const nodeId = node.id;
  let layout;
  try {
    layout = roundaboutLayout(city, nodeId);
  } catch (error) {
    return (
      <>
        <h2>Roundabout {nodeId}</h2>
        <p className="muted">{error instanceof Error ? error.message : String(error)}</p>
      </>
    );
  }
  const edit = (change: Omit<Extract<Command, { kind: 'editRoundabout' }>, 'kind' | 'nodeId'>) =>
    void commit({ kind: 'editRoundabout', nodeId, ...change });
  return (
    <>
      <h2>Roundabout {nodeId}</h2>
      <div className="edit-fields">
        <NumberField
          label="Radius (m)"
          value={layout.radiusM}
          min={20}
          step={1}
          onCommit={(radiusM) => radiusM !== null && edit({ radiusM })}
        />
        <div className="edit-field">
          Ring lanes
          <SegmentedControl
            label="Ring lanes"
            disabled={busy}
            options={laneOptions(2)}
            value={String(layout.ringLanes)}
            onChange={(value) => edit({ ringLanes: Number(value) })}
          />
        </div>
      </div>
      <ul className="item-list">
        {layout.arms.map((arm) => {
          const roadId = (arm.entry ?? arm.exit)!;
          const label = armLabel(arm);
          return (
            <li key={roadId}>
              <strong>{label}</strong>
              <div className="edit-fields">
                {arm.entry && (
                  <div className="edit-field">
                    Entry lanes
                    <SegmentedControl
                      label={`Entry lanes, ${label}`}
                      disabled={busy || arm.maxEntryLanes < 2}
                      options={laneOptions(Math.max(arm.maxEntryLanes, arm.entryLanes))}
                      value={String(arm.entryLanes)}
                      onChange={(value) => edit({ arm: { roadId, entryLanes: Number(value) } })}
                    />
                  </div>
                )}
                {arm.exit && (
                  <div className="edit-field">
                    Exit lanes
                    <SegmentedControl
                      label={`Exit lanes, ${label}`}
                      disabled={busy || arm.maxExitLanes < 2}
                      options={laneOptions(Math.max(arm.maxExitLanes, arm.exitLanes))}
                      value={String(arm.exitLanes)}
                      onChange={(value) => edit({ arm: { roadId, exitLanes: Number(value) } })}
                    />
                  </div>
                )}
                <label className="phase-pair">
                  <input
                    type="checkbox"
                    aria-label={`Crossing, ${label}`}
                    checked={arm.crossing}
                    disabled={busy}
                    onChange={(event) =>
                      edit({ arm: { roadId, crossing: event.currentTarget.checked } })
                    }
                  />
                  Crossing
                </label>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="controls">
        <button
          type="button"
          disabled={busy}
          onClick={() => void commit({ kind: 'removeRoundabout', nodeId })}
        >
          Remove roundabout
        </button>
      </div>
    </>
  );
}
