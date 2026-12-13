import { useMemo } from 'react';
import {
  miniRoundaboutFit,
  roundaboutFit,
  roundaboutLayout,
  type RoundaboutArm,
  type RoundaboutTarget,
} from '../../editor/commands/roundabout';
import { MIN_RADIUS_M } from '../../editor/commands/roundabout-fit';
import type { CNode, CompiledCity } from '../../network';
import { crossingEnabled, crossingPlacement } from '../../network/crossings';
import { miniRoundaboutStyle } from '../../render/marking-geometry';
import { markingThemes } from '../../render/style';
import type { City, Command, NodeId } from '../../schema';
import { cityMarkingTheme } from '../../schema/marking-theme';
import { SegmentedControl } from '../controls';
import { featureEnabled } from '../features';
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

/** Whether an arm draws a crossing at the ring (its override, else the default rule), and
 * whether one fits there. */
function armCrossing(arm: RoundaboutArm, compiled: CompiledCity, city: City) {
  const id = (arm.entry ?? arm.exit)!;
  const road = compiled.roads[compiled.index.road.get(id)!]!;
  const atEnd = arm.entry !== null;
  return {
    on: arm.crossing ?? crossingEnabled(compiled, road, atEnd, city),
    fits: crossingPlacement(compiled, road, atEnd, city).stripes.length > 0,
  };
}

/** TASK-389: a roundabout's radius, ring lanes and arms; each change is one undoable edit. An
 * imported ring (phase 2) is shown as found and adopted by its first edit. */
export function RoundaboutInspector({
  target,
  city,
  compiled,
}: {
  target: RoundaboutTarget;
  city: City;
  compiled: CompiledCity;
}) {
  const { commit } = useAppStore.getState();
  const busy = useAppStore((state) => state.busy);
  const title = 'nodeId' in target ? `Roundabout ${target.nodeId}` : 'Roundabout';
  let layout;
  try {
    layout = roundaboutLayout(city, target);
  } catch (error) {
    return (
      <>
        <h2>{title}</h2>
        <p className="muted">{error instanceof Error ? error.message : String(error)}</p>
      </>
    );
  }
  type Change = Pick<
    Extract<Command, { kind: 'editRoundabout' }>,
    'radiusM' | 'ringLanes' | 'arm' | 'pos'
  >;
  const edit = (change: Change) =>
    void commit({ kind: 'editRoundabout', ...target, ...change } as Command);
  // TASK-527: every field below is an edit; a build without editing shows the title.
  if (!featureEnabled('editing')) return <h2>{title}</h2>;
  return (
    <>
      <h2>{title}</h2>
      {'ringRoadId' in target &&
        !Object.values(city.nodes).some((node) =>
          node.roundabout?.ringRoads.includes(target.ringRoadId),
        ) && (
          <p className="muted">Imported ring: the first edit makes it an editable roundabout.</p>
        )}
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
          const crossing = armCrossing(arm, compiled, city);
          const fast = [arm.entry, arm.exit].some((id) =>
            ['motorway', 'trunk', 'ramp'].includes(city.roads[id ?? '']?.roadClass ?? ''),
          );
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
                    checked={crossing.on && crossing.fits}
                    disabled={busy || fast || (!crossing.fits && crossing.on)}
                    title={
                      fast
                        ? 'No walk crossing on a motorway, trunk road or ramp'
                        : crossing.on && !crossing.fits
                          ? 'No room for a crossing on this arm'
                          : undefined
                    }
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
          onClick={() => void commit({ kind: 'removeRoundabout', ...target } as Command)}
        >
          Remove roundabout
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void commit({ kind: 'addMiniRoundabout', ...target } as Command)}
        >
          Make mini-roundabout
        </button>
      </div>
    </>
  );
}

/** TASK-395: a mini-roundabout's style and its two edits: a ring where one fits (20 m, or the
 * largest that fits below that), or removal. */
export function MiniRoundaboutSection({
  node,
  city,
  compiled,
}: {
  node: CNode;
  city: City;
  compiled: CompiledCity;
}) {
  const { commit } = useAppStore.getState();
  const busy = useAppStore((state) => state.busy);
  const fit = useMemo(() => roundaboutFit(city, node.id), [city, node.id]);
  const style = miniRoundaboutStyle(compiled, node, markingThemes[cityMarkingTheme(city)]);
  const radiusM = fit.maxM === null ? null : Math.max(fit.minM, Math.min(MIN_RADIUS_M, fit.maxM));
  return (
    <>
      <p className="muted" aria-label="Mini-roundabout style">
        {style.kind === 'island'
          ? `Traversable island ${style.islandM.toFixed(1)} m in a ${style.outerM.toFixed(1)} m circle`
          : `Painted circle ${(2 * style.discM).toFixed(1)} m`}
        {' · every entry gives way'}
      </p>
      {featureEnabled('editing') && (
        <div className="controls">
          <button
            type="button"
            disabled={busy || radiusM === null}
            title={radiusM === null ? `No ring fits: ${fit.limit}` : undefined}
            onClick={() =>
              radiusM !== null && void commit({ kind: 'addRoundabout', nodeId: node.id, radiusM })
            }
          >
            {radiusM === null ? 'Make a ring' : `Make a ${radiusM} m ring`}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void commit({ kind: 'removeRoundabout', nodeId: node.id })}
          >
            Remove mini-roundabout
          </button>
        </div>
      )}
      {featureEnabled('editing') && radiusM === null && (
        <p className="muted">No ring fits: {fit.limit}</p>
      )}
    </>
  );
}

/** TASK-395: a junction's "Make mini-roundabout", disabled with the reason where none fits. */
export function MakeMiniRoundabout({ nodeId, city }: { nodeId: NodeId; city: City }) {
  const { commit } = useAppStore.getState();
  const busy = useAppStore((state) => state.busy);
  const fit = useMemo(() => miniRoundaboutFit(city, nodeId), [city, nodeId]);
  return (
    <div className="controls">
      <button
        type="button"
        disabled={busy || !fit.ok}
        title={fit.ok ? undefined : fit.reason}
        onClick={() => void commit({ kind: 'addMiniRoundabout', nodeId })}
      >
        Make mini-roundabout
      </button>
      {!fit.ok && <span className="muted">{fit.reason}</span>}
    </div>
  );
}
