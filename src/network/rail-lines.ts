import type { City, Line, OperationsPlan, Pattern } from '../schema';
import type { RailGraph, RailLine } from './rail';
import { SERVICE_PERIOD_S, trainDefaults } from './trains';
import type { TransitProblem } from './types';

// TASK-454: rail lines of the operations plan on the rail graph.

type Tracks = Pick<RailGraph, 'nodes' | 'tracks' | 'connections'>;

/** Whether a pattern says which tracks its trains run on. */
export const namesTracks = ({ path }: Pattern) => path?.kind === 'rail' && path.over !== undefined;

/** A pattern that names its tracks as the trains run it, or what keeps them from it. */
export function railLine(
  rail: Tracks | undefined,
  plan: OperationsPlan,
  { mode, vehicleType }: Line,
  { id: pattern, path, stops, service }: Pattern,
): { line: RailLine | null; problems: [TransitProblem, string, string[]][] } {
  const problems: [TransitProblem, string, string[]][] = [];
  const broken = (message: string) =>
    problems.push(['transit_path_broken', `${pattern} ${message}`, [pattern]]);
  if (path?.kind !== 'rail' || !path.over || mode === 'bus') return { line: null, problems };
  const { from, tracks } = path.over;

  const trackOf = new Map(rail?.tracks.map((track) => [track.id, track]));
  const start = rail?.nodes.find(({ id }) => id === from);
  const gone = [...(start ? [] : [from]), ...new Set(tracks.filter((id) => !trackOf.has(id)))];
  for (const id of gone)
    problems.push(['transit_missing_ref', `${id} of ${pattern} is gone`, [pattern, id]]);
  const steps: RailLine['steps'] = [];
  if (rail && start && !gone.length) {
    let node = start.idx;
    for (const id of tracks) {
      const track = trackOf.get(id)!;
      const forward = track.fromNode === node;
      const last = steps.at(-1)?.track;
      const joins = (c: RailGraph['connections'][number]) =>
        c.node === node && c.from === last && c.to === track.idx;
      if (
        (!forward && track.toNode !== node) ||
        (mode === 'tram') !== (track.kind === 'tram') ||
        steps.some((step) => step.track === track.idx) ||
        (last !== undefined && !rail.connections.some(joins))
      ) {
        broken(`cannot run on to ${id}`);
        break;
      }
      steps.push({ track: track.idx, forward });
      node = forward ? track.toNode : track.fromNode;
    }
    const end = rail.nodes[node]!;
    const lengthM = steps.reduce((sum, { track }) => sum + rail.tracks[track]!.lengthM, 0);
    if (!tracks.length) broken('has no track');
    else if (!start.boundary) broken(`starts at ${from}, not at the edge of the map`);
    else if (steps.length < tracks.length) {
      // Said above.
    } else if (end.kind !== 'buffer_stop') {
      if (!end.boundary) broken(`ends at ${end.id}, neither at the edge of the map nor at buffers`);
    } else if (lengthM <= trainDefaults[mode].lengthM)
      broken('ends at buffers on less track than its train is long');
  }

  const calls = stops.flatMap(({ stop }) => {
    const at = plan.stops[stop]?.at;
    return at?.kind === 'platform' || at?.kind === 'tramStop' ? [at.id] : [];
  });
  const window = service.kind === 'headway' ? service.windows[0] : undefined;
  if (
    service.kind !== 'headway' ||
    service.windows.length !== 1 ||
    window!.fromS < 0 ||
    window!.fromS >= window!.headwayS ||
    window!.toS < 24 * 3600 ||
    SERVICE_PERIOD_S % window!.headwayS
  )
    problems.push([
      'transit_rail_service',
      `${pattern} does not run all day at a headway that divides ${SERVICE_PERIOD_S / 60} min`,
      [pattern],
    ]);
  if (
    problems.length ||
    !plan.vehicleTypes[vehicleType] ||
    calls.length < stops.length ||
    stops.some(({ minDwellS = 0 }) => minDwellS < 0)
  )
    return { line: null, problems };
  const { fromS: offsetS, headwayS } = window!;
  return { line: { pattern, kind: mode, steps, calls, offsetS, headwayS }, problems };
}

/** The rail lines of a plan that can run, in the order they were made; undefined where none names
 * its tracks. */
export function railLines(
  { transit: plan }: Pick<City, 'transit'>,
  rail: Tracks,
): RailLine[] | undefined {
  if (!plan) return undefined;
  const number = ({ id }: Line) => Number(id.slice(id.indexOf(':') + 1));
  const named = Object.values(plan.lines)
    .filter(({ mode }) => mode !== 'bus')
    .sort((a, b) => number(a) - number(b))
    .flatMap((line) => line.patterns.filter(namesTracks).map((pattern) => ({ line, pattern })));
  if (!named.length) return undefined;
  return named.flatMap(({ line, pattern }) => railLine(rail, plan, line, pattern).line ?? []);
}
