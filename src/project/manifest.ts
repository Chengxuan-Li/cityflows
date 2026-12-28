import { z } from 'zod';
import { version } from '../../package.json';
import type { City } from '../schema';
import type { ProjectKey } from './types';

export type ProjectFile = `${ProjectKey}.json`;

const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);

/** TASK-523: one 2 km cell of a sharded place's context: the cell (`bounds`, local m), its
 * features' union box (`extent`), the member holding them and the SHA-256 of that member's JSON. */
export const tileShardSchema = z.object({
  id: z.string(),
  bounds: box,
  extent: box.nullable(),
  file: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  features: z.int().nonnegative(),
});
export type TileShard = z.infer<typeof tileShardSchema>;

export const manifestSchema = z.object({
  format: z.literal('cityflows'),
  schemaVersion: z.int().positive(), // the city schema version at save time; migrateCity handles it
  appVersion: z.string(),
  projectId: z.string(),
  name: z.string(),
  savedAt: z.iso.datetime(),
  files: z.partialRecord(
    z.enum([
      'city.json',
      'population.json',
      'scenarios.json',
      'history.json',
      'view.json',
      'baseline.json',
    ]),
    z.string().regex(/^[0-9a-f]{64}$/),
  ),
  licenses: z.array(z.string()),
  attribution: z.string().nullable(),
  /** TASK-523: a place too large for one file keeps its context in tiles; absent otherwise.
   * Traffic cells, phase 4: `base`, the member of what the compile reads of the tiles' content
   * (`shards.ts`); an archive written before it has none. */
  shards: z
    .object({
      tileM: z.number().positive(),
      tiles: z.array(tileShardSchema),
      base: z
        .object({
          file: z.string(),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
          features: z.int().nonnegative(),
        })
        .optional(),
      /** Stage 1, a joined region (2026-12-21): the city's records too large for one string (a
       * V8 string holds 512 MiB), in members of whole entries in their order, put back into the
       * city's record of `key` before the tiles; absent for every other place. */
      parts: z
        .array(
          z.object({
            key: z.enum(['nodes', 'roads', 'places', 'parking', 'junctionGroups']),
            file: z.string(),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
            entries: z.int().nonnegative(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export type Manifest = z.infer<typeof manifestSchema>;

export type SaveMetadata = Partial<Pick<Manifest, 'projectId' | 'savedAt' | 'licenses'>>;

export function createManifest(city: City, metadata: SaveMetadata): Manifest {
  return {
    format: 'cityflows',
    schemaVersion: city.schemaVersion,
    appVersion: version,
    projectId: metadata.projectId ?? globalThis.crypto.randomUUID(),
    name: city.name,
    savedAt: metadata.savedAt ?? new Date().toISOString(),
    files: {},
    licenses: metadata.licenses ?? (city.geo?.source.kind === 'osm' ? ['ODbL-1.0'] : []),
    attribution:
      [
        ...new Set(
          [
            city.geo?.source.attribution,
            city.terrain?.source,
            ...Object.values(city.sources ?? {}).map((source) => source.attribution),
          ].filter(Boolean),
        ),
      ].join('; ') || null,
  };
}
