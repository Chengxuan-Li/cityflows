/** TASK-529: the stages of opening a city, as the loading screen names them. Pure: the store
 * records when each stage starts and ends and what it has done; this turns that into rows. */

export type StageId = 'download' | 'roads' | 'map' | 'walk' | 'trips' | 'view3d';

export interface StageState {
  startMs?: number;
  endMs?: number;
  /** What the stage works on or has done, in plain words ("6,778 roads"). */
  detail?: string;
  /** Progress where it is counted: bytes for the download, parts for the views. */
  done?: number;
  total?: number;
}

export interface Opening {
  name: string;
  note?: string;
  /** Seconds a large airport takes on a fast computer, shown before it starts. */
  largeS?: number;
  /** The view the city opens in: 3D builds its view as the last stage, 2D draws the map first. */
  view: '2d' | '3d';
  download: boolean;
  /** The 3D view alone, built for a city opened before in 2D. */
  only3D?: boolean;
  /** Traffic cells, phase 4: a large place (one with a walk detail) opening in 3D draws no map. */
  unmapped?: boolean;
  startMs: number;
  stages: Partial<Record<StageId, StageState>>;
  /** Shown once known: when the day runs, its flights and trips. */
  fact?: string;
  airport?: boolean;
  failed?: { stage: StageId; message: string };
}

export interface StageRow {
  id: StageId;
  label: string;
  state: 'done' | 'now' | 'ahead' | 'failed';
  /** "1.3 s" once done, whole seconds while under way. */
  time: string;
  /** Of the bar, 0 to 1; undefined where the stage has no count. */
  fraction?: number;
  detail?: string;
}

/** The three large airports and their opening time to playing in 3D on a fast computer (TASK-529:
 * a desktop with an RTX 4070 SUPER, 36 to 49 s, 43 to 61 s and 55 to 77 s as other work loaded it). */
export const largeCities: Record<string, number> = {
  'boston-logan': 45,
  'zurich-airport': 50,
  heathrow: 65,
};

const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1);

export function stageIds(
  opening: Pick<Opening, 'view' | 'download' | 'only3D' | 'unmapped'>,
): StageId[] {
  if (opening.only3D) return ['view3d'];
  const ids: StageId[] =
    opening.view === '3d'
      ? ['download', 'roads', 'map', 'walk', 'trips', 'view3d']
      : ['download', 'roads', 'map', 'walk', 'trips'];
  const shown = opening.download ? ids : ids.slice(1);
  return opening.unmapped ? shown.filter((id) => id !== 'map') : shown;
}

function label(id: StageId, stage: StageState) {
  switch (id) {
    case 'download':
      return stage.total
        ? `Downloading the city (${megabytes(stage.total)} MB)`
        : 'Downloading the city';
    case 'roads':
      return 'Building roads and junctions';
    case 'map':
      return 'Drawing the map';
    case 'walk':
      return 'Laying out footpaths and crossings';
    case 'trips':
      return 'Planning the day’s trips';
    case 'view3d':
      return 'Building the 3D view';
  }
}

export const seconds = (ms: number, decimals = 1) => `${(ms / 1000).toFixed(decimals)} s`;

function progress(id: StageId, stage: StageState): Pick<StageRow, 'fraction' | 'detail'> {
  if (id === 'download') {
    if (stage.done === undefined) return {};
    return stage.total
      ? {
          fraction: Math.min(1, stage.done / stage.total),
          detail: `${megabytes(stage.done)} of ${megabytes(stage.total)} MB`,
        }
      : { detail: `${megabytes(stage.done)} MB` };
  }
  const fraction =
    stage.total && stage.done !== undefined ? Math.min(1, stage.done / stage.total) : undefined;
  return { fraction, detail: stage.detail };
}

/** The rows in the order they read: the stages done in the order they ended, then the open ones
 * (the map draws on the page while the open worker goes on, so two can be under way and either
 * can end first), then those ahead; no ticked row ever sits below an open one. */
export function stageRows(opening: Opening, nowMs: number): StageRow[] {
  const ends = new Map<StageId, number>();
  const rows = stageIds(opening).map((id): StageRow => {
    const stage = opening.stages[id] ?? {};
    const row = { id, label: label(id, stage) };
    if (stage.endMs !== undefined) {
      ends.set(id, stage.endMs);
      return { ...row, state: 'done', time: seconds(stage.endMs - stage.startMs!) };
    }
    if (opening.failed?.stage === id) return { ...row, state: 'failed', time: 'Stopped' };
    if (stage.startMs !== undefined && !opening.failed)
      return {
        ...row,
        state: 'now',
        time: seconds(nowMs - stage.startMs, 0),
        ...progress(id, stage),
      };
    return { ...row, state: 'ahead', time: '' };
  });
  const rank = { done: 0, now: 1, failed: 1, ahead: 2 } as const;
  // A stable sort: open and ahead rows keep their usual order, as do stages that ended together.
  return rows.sort(
    (a, b) => rank[a.state] - rank[b.state] || (ends.get(a.id) ?? 0) - (ends.get(b.id) ?? 0),
  );
}

/** "Stage 3 / 5" (the stages done and one) and "25 s so far", or on failure "Stage 5 / 5 stopped"
 * and "4 of 5 done". */
export function headline(opening: Opening, nowMs: number) {
  const rows = stageRows(opening, nowMs);
  const done = rows.filter(({ state }) => state === 'done').length;
  const at = `Stage ${Math.min(done + 1, rows.length).toLocaleString('en-US')} / ${rows.length}`;
  return opening.failed
    ? { stage: `${at} stopped`, aside: `${done} of ${rows.length} done` }
    : { stage: at, aside: `${seconds(nowMs - opening.startMs, 0)} so far` };
}

const clock = (s: number) => {
  const day = ((s % 86_400) + 86_400) % 86_400;
  if (day === 0 && s > 0) return 'midnight';
  return `${String(Math.floor(day / 3600)).padStart(2, '0')}:${String(Math.floor((day % 3600) / 60)).padStart(2, '0')}`;
};

/** "The day runs from 07:00 to midnight: 1,136 take-offs and landings and 11,508 trips." */
export function dayFact(startS: number, endS: number, flights: number, trips?: number) {
  const parts = [
    flights ? `${flights.toLocaleString('en-US')} take-offs and landings` : '',
    trips === undefined ? '' : `${trips.toLocaleString('en-US')} trips by road and rail`,
  ].filter(Boolean);
  return `The day runs from ${clock(startS)} to ${clock(endS)}${parts.length ? `: ${parts.join(' and ')}` : ''}.`;
}
