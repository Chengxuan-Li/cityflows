import { nearestOnPolyline } from '../geo/polyline';
import { compile, type CompileOptions, type CompileResult, type Diagnostic } from '../network';
import { railPlatformWarnings } from '../network/trains';
import type { City, Connector, Node } from '../schema';

const FITTED = ['connector_invalid', 'parking_invalid'];

/** Whether the compiler rejects a city for its connectors alone. */
export const connectorsOnly = (diagnostics: Diagnostic[]) =>
  diagnostics.every((d) => d.severity !== 'error' || FITTED.includes(d.code));

/** TASK-431: a saved city whose connectors no longer lie on their lanes, because the compiler now
 * lays a lane out shorter than when it was saved, with those connectors moved: to the lane's end,
 * or, for a lot's mapped portal, to the station beside its mouth. */
export function fitConnectors(city: City): { city: City; moved: Diagnostic[] } {
  const moved: Diagnostic[] = [];
  // Only lane lines are read: no connectors, rail, airside or walk graph (as `relocateConnectors`).
  const bare = compile(
    {
      ...city,
      rail: undefined,
      airport: undefined,
      places: Object.fromEntries(
        Object.entries(city.places).map(([id, place]) => [id, { ...place, connectors: [] }]),
      ),
      parking: {},
    },
    () => {},
  );
  if (!bare.ok) return { city, moved };
  const { lanes, index } = bare.compiled;
  const fit = (connector: Connector, owner: string, mouth?: Node): Connector => {
    const lane = lanes[index.lane.get(`${connector.roadId}#${connector.lane}`) ?? -1];
    if (!lane) return connector;
    const beyond = connector.positionM > lane.lengthM;
    const station = mouth && nearestOnPolyline(lane.polyline, mouth.pos).along;
    // A mapped portal keeps within 1 m of its mouth (`compileParking`).
    if (!beyond && (station === undefined || Math.abs(station - connector.positionM) <= 1))
      return connector;
    moved.push({
      severity: 'warning',
      code: 'connector_moved',
      refs: [connector.id, owner, connector.roadId],
      message: `Connector ${connector.id} of ${owner} moved to ${mouth ? 'its mouth' : 'the end'} on ${lane.id}, which is now ${lane.lengthM.toFixed(1)} m long`,
    });
    return { ...connector, positionM: station ?? lane.lengthM };
  };
  const places = Object.fromEntries(
    Object.entries(city.places).map(([id, place]) => [
      id,
      { ...place, connectors: place.connectors.map((c) => fit(c, id)) },
    ]),
  );
  const parking = Object.fromEntries(
    Object.entries(city.parking ?? {}).map(([id, facility]) => [
      id,
      {
        ...facility,
        connectors: facility.connectors.map((c) => {
          const portal = facility.mappedPortals?.find((p) => p.connectorId === c.id);
          return fit(c, id, portal && city.nodes[portal.nodeId]);
        }),
      },
    ]),
  );
  return { city: { ...city, places, ...(city.parking && { parking }) }, moved };
}

/** Compiles a project's city as opened, including rail service warnings. Where the compiler rejects
 * its connectors, it compiles with them fitted (`fitConnectors`), each reported as a warning.
 * Other errors stand. */
export function compileOpened(
  city: City,
  deferWalk?: (finish: () => void) => void,
  options?: CompileOptions,
): { city: City; validation: CompileResult; moved: Diagnostic[] } {
  const validate = (city: City) => {
    const result = compile(city, deferWalk, options);
    if (result.ok && result.compiled.rail)
      result.diagnostics.push(...railPlatformWarnings(result.compiled.rail));
    return result;
  };
  const validation = validate(city);
  if (validation.ok || !connectorsOnly(validation.diagnostics))
    return { city, validation, moved: [] };
  const fitted = fitConnectors(city);
  if (!fitted.moved.length) return { city, validation, moved: [] };
  const second = validate(fitted.city);
  if (second.ok) second.diagnostics.push(...fitted.moved);
  return { city: fitted.city, validation: second, moved: fitted.moved };
}
