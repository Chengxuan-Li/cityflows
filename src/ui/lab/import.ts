import { importOsm } from '../../importers/osm';
import type { City } from '../../schema';
import { labCity, townImport, townXml, type LabTown } from './town';

/** The town read by the app's OSM importer on this thread: for the tests. The lab itself reads it
 *  in the importer's worker, which keeps the importer out of the chunk it shares with the app. */
export function importTown(town: LabTown): City {
  return labCity(town, importOsm(townXml(town), townImport));
}
