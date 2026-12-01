import { z } from 'zod';
import {
  citySchema,
  junctionGroupSchema,
  projectNodeSchema,
  placeSchema,
  roadSchema,
} from './city.schema';
import { airportSchema, runwayOperationsSchema } from './airport.schema';
import type { HistoryEntry } from './history';
import { operationsPlanSchema } from './transit.schema';

const nodeId = z.string().regex(/^n:\d+$/);
const roadId = z.string().regex(/^r:\d+$/);
const placeId = z.string().regex(/^p:\d+$/);
const parkingId = z.string().regex(/^pk:\d+$/);
const junctionGroupId = z.string().regex(/^jg:\d+$/);
const { nodes, edges, runways, holdingPositions, stands, roadCrossings } = airportSchema.shape;
const airportPatchSchema = z.object({
  set: z.object({
    nodes: nodes.optional(),
    edges: edges.optional(),
    runways: runways.optional(),
    holdingPositions: holdingPositions.optional(),
    stands: stands.optional(),
  }),
  remove: z.object({
    nodes: z.array(nodes.keyType).optional(),
    edges: z.array(edges.keyType).optional(),
    runways: z.array(runways.keyType).optional(),
    holdingPositions: z.array(holdingPositions.keyType).optional(),
    stands: z.array(stands.keyType).optional(),
  }),
  roadCrossings: roadCrossings.optional(),
  runwayOperations: runwayOperationsSchema.nullable().optional(),
});

const { stops, lines, vehicleTypes, depots, disruptions, source } = operationsPlanSchema.shape;
const transitPatchSchema = z.object({
  set: z.object({
    stops: stops.optional(),
    lines: lines.optional(),
    vehicleTypes: vehicleTypes.optional(),
    depots: depots.optional(),
  }),
  remove: z.object({
    stops: z.array(stops.keyType).optional(),
    lines: z.array(lines.keyType).optional(),
    vehicleTypes: z.array(vehicleTypes.keyType).optional(),
    depots: z.array(depots.keyType).optional(),
  }),
  disruptions: disruptions.nullable(),
  source: source.optional(),
});

export const patchSchema = z.object({
  markingTheme: citySchema.shape.markingTheme.nullable(),
  metadata: z
    .object({
      name: citySchema.shape.name,
      drivingSide: citySchema.shape.drivingSide,
      geo: citySchema.shape.geo,
    })
    .optional(),
  set: z.object({
    nodes: z.record(nodeId, projectNodeSchema).optional(),
    roads: z.record(roadId, roadSchema).optional(),
    places: z.record(placeId, placeSchema).optional(),
    parking: citySchema.shape.parking,
    junctionGroups: z.record(junctionGroupId, junctionGroupSchema).optional(),
  }),
  remove: z.object({
    nodes: z.array(nodeId).optional(),
    roads: z.array(roadId).optional(),
    places: z.array(placeId).optional(),
    parking: z.array(parkingId).optional(),
    junctionGroups: z.array(junctionGroupId).optional(),
  }),
  airport: airportPatchSchema.optional(),
  transit: transitPatchSchema.nullable().optional(),
  nextId: z.int().nonnegative().optional(),
});

export const historyEntrySchema = z.object({
  label: z.string(),
  patch: patchSchema,
  inverse: patchSchema,
  version: z.int().nonnegative(),
}) satisfies z.ZodType<HistoryEntry>;

/** Shape of history.json in a project (architecture section 12); versioned apart from the city. */
export const historyFileSchema = z.object({
  historyVersion: z.literal(1),
  entries: z.array(historyEntrySchema),
});
