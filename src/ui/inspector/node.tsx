import { useState } from 'react';
import { generateGroupSignalProgram, generateSignalProgram } from '../../network/signal-program';
import type { CNode, CompiledCity, Turn } from '../../network';
import {
  crossingArms,
  crossingDefault,
  crossingEnabled,
  crossingPlacement,
} from '../../render/layers/roads';
import {
  movementId,
  nodeSchema,
  type City,
  type Command,
  type Control,
  type JunctionGroup,
  type Node,
  type SignalProgram,
} from '../../schema';
import { featureEnabled } from '../features';
import { useAppStore } from '../store';
import { isMiniRoundabout } from '../../network/junctions';
import { MakeMiniRoundabout, MiniRoundaboutSection, RoundaboutInspector } from './roundabout';
import { SignalInspector } from './signal';

type RoadPair = SignalProgram['phases'][number]['groups'][number];
const arrow: Record<Turn, string> = {
  through: '↑',
  left: '↰',
  right: '↱',
  uturn: '↶',
  merge: '↑',
  diverge: '↑',
};

function samePair(a: RoadPair, b: RoadPair) {
  return a.from === b.from && a.to === b.to;
}

/** The node's arms with their crossing state (TASK-091): checked where a road end of the arm
 * has a crossing, disabled where none fits. Decorative: no simulation effect. */
function Crossings({ node, compiled, city }: { node: CNode; compiled: CompiledCity; city: City }) {
  const { commit } = useAppStore.getState();
  const arms = crossingArms(compiled, node).map((ends) => {
    const roads = ends.map(({ road }) => road);
    const names = [...new Set(roads.map((road) => city.roads[road.id]?.name ?? null))];
    const placements = ends.map(({ road, atEnd }) =>
      crossingPlacement(compiled, road, atEnd, city),
    );
    const short = ends.every(({ road }, k) =>
      road.lanes.every((i) => compiled.lanes[i]!.lengthM < placements[k]!.nearM + 9.75),
    );
    return {
      ends,
      label: `${names.filter((name) => name !== null).join(' / ') || 'Road'} (${roads.map((road) => road.id).join(', ')})`,
      checked: ends.some(({ road, atEnd }) => crossingEnabled(compiled, road, atEnd, city)),
      reason: placements.some((p) => p.stripes.length)
        ? null
        : short
          ? 'Road too short'
          : 'No room outside the junction',
    };
  });
  return (
    <details className="disclosure">
      <summary>Crossings</summary>
      <ul className="item-list">
        {arms.map(({ ends, label, checked, reason }) => (
          <li key={label}>
            <label className="phase-pair" title={reason ?? undefined}>
              <input
                type="checkbox"
                aria-label={`Crossing on ${label}`}
                checked={checked && !reason}
                disabled={reason !== null}
                onChange={(event) => {
                  const crossing = event.currentTarget.checked;
                  const commands: Command[] = ends.map(({ road, atEnd }) => ({
                    kind: 'setCrossing',
                    roadId: road.id,
                    end: atEnd ? 'end' : 'start',
                    crossing:
                      crossing === crossingDefault(compiled, road, atEnd, city) ? null : crossing,
                  }));
                  void commit({ kind: 'batch', label: 'Crossing', commands });
                }}
              />
              {label}
            </label>
            {reason && <span className="muted">{reason}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function NodeInspector({
  node,
  source,
  compiled,
}: {
  node: CNode;
  source: Node;
  compiled: CompiledCity;
}) {
  const { commit } = useAppStore.getState();
  const city = useAppStore((state) => state.session!.project.city);
  if (source.roundabout)
    return <RoundaboutInspector target={{ nodeId: node.id }} city={city} compiled={compiled} />;
  const nodeId = node.id;
  const incoming = compiled.roads.filter(({ to }) => to === node.idx);
  const outgoing = compiled.roads.filter(({ from }) => from === node.idx);
  const byPair = new Map<string, number[]>();
  for (const index of node.movements) {
    const { fromLane, toLane } = compiled.movements[index]!;
    const key = `${compiled.lanes[fromLane]!.road}>${compiled.lanes[toLane]!.road}`;
    const movements = byPair.get(key);
    if (movements) movements.push(index);
    else byPair.set(key, [index]);
  }
  const roadPairs = incoming.flatMap((from) =>
    outgoing.map((to) => ({
      from,
      to,
      roads: { from: from.id, to: to.id },
      movements: byPair.get(`${from.idx}>${to.idx}`) ?? [],
    })),
  );
  // TASK-131: a member's control and program are its junction group's (read-only program).
  const group = Object.values(city.junctionGroups ?? {}).find((g) => g.nodes.includes(nodeId));
  const signal = group ? group.signal : source.signal;
  const mini = isMiniRoundabout(source);
  // TASK-527: a build without editing shows the junction's facts and signal phases only.
  const editing = featureEnabled('editing');

  return (
    <>
      <h2>
        {mini ? 'Mini-roundabout' : signal ? 'Signal' : 'Junction'} {nodeId}
      </h2>
      {mini && <MiniRoundaboutSection node={node} city={city} compiled={compiled} />}
      {editing && !mini && (
        <div className="edit-fields">
          <label className="edit-field">
            Control
            <select
              value={source.control}
              onChange={(event) => {
                const control = event.currentTarget.value as Control;
                void commit({
                  kind: 'setControl',
                  nodeId,
                  control,
                  ...(control === 'signal' && {
                    signal: group
                      ? generateGroupSignalProgram(group.id, compiled, [])
                      : generateSignalProgram(
                          useAppStore.getState().session!.project.city,
                          source,
                          incoming.length,
                          compiled,
                          [],
                        ),
                  }),
                });
              }}
            >
              {nodeSchema.shape.control.options.map((control) => (
                <option key={control} value={control} className="capitalize">
                  {control}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {editing && !mini && node.outline.length > 0 && (
        <MakeMiniRoundabout nodeId={nodeId} city={city} />
      )}
      {group && (
        <p className="muted" aria-label="Junction group">
          Junction {group.id}: {group.nodes.join(', ')}
        </p>
      )}
      {editing && (
        <JunctionGroupControls nodeId={nodeId} group={group} compiled={compiled} node={node} />
      )}
      {signal && (
        <SignalInspector
          node={node}
          source={source}
          compiled={compiled}
          {...(group && { group })}
        />
      )}
      {editing && node.outline.length > 0 && (
        <Crossings node={node} compiled={compiled} city={city} />
      )}
      {editing && (
        <details className="disclosure">
          <summary>Turns</summary>
          <p className="muted">Incoming → outgoing · lane 1 is leftmost</p>
          {roadPairs.length === 0 && <p className="muted">No road pairs at this node.</p>}
          <ul className="item-list turn-list">
            {roadPairs.map(({ from, to, roads, movements }) => (
              <li key={`${from.id}>${to.id}`}>
                <strong>
                  {from.id} → {to.id}
                </strong>
                <div className="controls">
                  {from.lanes.flatMap((fromIndex) =>
                    to.lanes.map((toIndex) => {
                      const a = compiled.lanes[fromIndex]!;
                      const b = compiled.lanes[toIndex]!;
                      if (!a.allowed.some((vehicle) => b.allowed.includes(vehicle))) return null;
                      const id = movementId(a.id, b.id);
                      const movementIndex = compiled.index.movement.get(id);
                      const allowed = movementIndex !== undefined;
                      const turn = movements.length
                        ? compiled.movements[movements[0]!]!.turn
                        : undefined;
                      const rule = { ...roads, fromLane: a.lane, toLane: b.lane };
                      const overridden = source.turnRules.some(
                        (entry) =>
                          samePair(entry, rule) &&
                          entry.fromLane === a.lane &&
                          entry.toLane === b.lane,
                      );
                      const label = `${from.id} lane ${a.lane + 1} → ${to.id} lane ${b.lane + 1}`;
                      return (
                        <div className="turn-toggle" key={id}>
                          <button
                            type="button"
                            aria-label={label}
                            aria-pressed={allowed}
                            title={`${allowed ? 'Ban' : 'Allow'} ${label}`}
                            onClick={() =>
                              void commit({
                                kind: 'setTurnRule',
                                nodeId,
                                rule: {
                                  ...rule,
                                  allowed: !allowed,
                                  provenance: { source: 'authored' },
                                },
                              })
                            }
                          >
                            {a.lane + 1} {turn ? arrow[turn] : '→'} {b.lane + 1}
                          </button>
                          {overridden && (
                            <button
                              type="button"
                              aria-label={`Reset ${label}`}
                              title="Clear turn override"
                              onClick={() => void commit({ kind: 'clearTurnRule', nodeId, rule })}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    }),
                  )}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** TASK-131: join this junction with a neighbouring one (a node one road away, or its group), or
 * take it out of its group; both undo as one step. */
function JunctionGroupControls({
  nodeId,
  group,
  compiled,
  node,
}: {
  nodeId: string;
  group: JunctionGroup | undefined;
  compiled: CompiledCity;
  node: CNode;
}) {
  const busy = useAppStore((state) => state.busy);
  const neighbours = [
    ...new Set(
      compiled.roads
        .filter((r) => r.from === node.idx || r.to === node.idx)
        .map((r) => compiled.nodes[r.from === node.idx ? r.to : r.from]!.id),
    ),
  ]
    .filter((id) => id !== nodeId && !group?.nodes.includes(id))
    .sort();
  const [other, setOther] = useState('');
  const target = neighbours.includes(other) ? other : (neighbours[0] ?? '');
  const { commit } = useAppStore.getState();
  return (
    <>
      {neighbours.length > 0 && (
        <div className="edit-fields">
          <label className="edit-field">
            Join with
            <select
              aria-label="Junction to join"
              value={target}
              onChange={(event) => setOther(event.currentTarget.value)}
            >
              {neighbours.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="controls">
        {neighbours.length > 0 && (
          <button
            type="button"
            disabled={busy || !target}
            onClick={() => void commit({ kind: 'joinJunctions', nodeIds: [nodeId, target] })}
          >
            Join junction
          </button>
        )}
        {group && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void commit({ kind: 'leaveJunctionGroup', nodeId })}
          >
            Leave junction group
          </button>
        )}
      </div>
    </>
  );
}
