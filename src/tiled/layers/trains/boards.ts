import { displayRowCount, type DepartureDisplay } from '../../../render/station-furniture';
import { boardKey } from './files';
import { boardRow, shortPlace, type TrainsModel } from './model';

/**
 * TASK-578: the stations' departure boards (the transit layer's furniture) read the trains'
 * timetable once the trains layer has it: the next departures at the board's platform by the
 * day's clock, as time, line and destination.
 */

let source: TrainsModel | null = null;
export const setBoardSource = (model: TrainsModel | null) => {
  source = model;
};

/** The board whose display stands at (x, y) at `timeS`, or null where the timetable has none. */
export function liveBoard(x: number, y: number, timeS: number): DepartureDisplay | null {
  const found = source?.departures(boardKey(x, y), timeS, displayRowCount);
  if (!found) return null;
  const rows = found.rows.map(boardRow);
  while (rows.length < displayRowCount) rows.push('');
  const services = found.rows.map((r) => ({
    line: r.line,
    destination: shortPlace(r.dest),
    timeS: r.departureS,
    note: r.departureS - timeS < 60 ? 'now' : '',
  }));
  return { header: found.header, rows, services };
}
