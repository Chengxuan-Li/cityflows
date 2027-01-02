/** Checks the files of the library and of the places, and says what is wrong in plain words. For the
 * tests and for whoever writes a file: the page does not load it. The two JSON Schemas beside the files
 * are written from here (tests/earth/types-files.test.ts). */
import { z } from 'zod';
import { buildingThemes } from '../../schema';
import { wallMaterials, type WallMaterial } from '../../render3d/facade-style';
import { finishNames } from '../../render3d/roof-finish';
import { roofOrder } from '../../render3d/building-look';
import { typed, type PlaceType, type PlaceTypes } from './choose';
import { laidOver, type TypeFile } from './read';
import { themes } from '../../render3d/themes';

const metres = (from: number, to: number, says: string) =>
  z.number().min(from).max(to).describe(`${says}, metres`);
const share = z.number().min(0).max(1000).describe('How common, against the others; any scale');
const part = (says: string) => z.number().min(0).max(1).describe(`${says}, 0 to 1`);
const hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .describe('A colour, sRGB');
const text = (says: string, most = 300) => z.string().min(1).max(most).describe(says);
const finishes = Object.values(finishNames).filter((one) => one !== undefined && one !== 'plain');
/** What may be added to a building. */
export const partNames = [
  ...(['chimney-stacks', 'fire-escape', 'water-tank', 'stoop', 'porch', 'lattice'] as const),
  ...(['deep-eaves', 'snow-guards'] as const),
];

type Shape = z.ZodRawShape;
/** The look, whole or, beside `like`, only what is different: then every field may be left out, and one
 * that need not be there may be `null`. */
function lookSchemas(whole: boolean, colour: z.ZodType) {
  const object = (must: Shape, may: Shape = {}) => {
    const each = (shape: Shape, change: (one: z.ZodType) => z.ZodType) =>
      Object.fromEntries(
        Object.entries(shape).map(([key, one]) => [key, change(one as z.ZodType)]),
      );
    const fields = whole
      ? { ...must, ...each(may, (one) => one.optional()) }
      : {
          ...each(must, (one) => one.optional()),
          ...each(may, (one) => one.nullable().optional()),
        };
    return z.strictObject(fields);
  };
  const colours = z.array(colour).min(1).max(12);
  const two = z.tuple([colour, colour]);
  const storeys = z
    .array(z.int().min(0).max(7))
    .max(8)
    .describe('Storeys, counted from 0 for the first over the street storey');
  const weights = z.partialRecord(z.enum(finishes), share);

  const facade = object(
    {
      wall: object(
        {
          material: z.enum(Object.keys(wallMaterials) as [WallMaterial, ...WallMaterial[]]),
          colours: colours.describe(
            'Each building takes one; a colour listed twice is twice as common',
          ),
        },
        { halfTimber: z.boolean().describe('A timber frame over the storeys above the street') },
      ),
      ground: object(
        {
          heightM: metres(2, 8, 'The street storey, from the ground to the next floor'),
          levels: z
            .union([z.literal(1), z.literal(2)])
            .describe(
              'How many mapped floors it stands for: 2 for a ground floor with a low floor over it',
            ),
          shop: object(
            {
              unitM: metres(2, 15, 'The width of one shop'),
              glazingM: metres(1, 6, 'How high its glass reaches'),
              fascia: two.describe('The colours of the signs'),
              frame: colour,
            },
            { arched: z.boolean() },
          ).describe(
            'The street storey of buildings mapped as shops or on shopping streets; give one that suits the place even where shops are rare',
          ),
          base: object({
            kind: z
              .enum(['base', 'void', 'garage', 'lattice'])
              .describe(
                'base: windows on a base, and doors; void: open between columns; garage: garage doors; lattice: timber lattice',
              ),
            colour,
            door: colour,
          }).describe('The street storey of all others'),
        },
        { rusticated: z.boolean().describe('Deep horizontal joints') },
      ),
      storeyM: metres(2.8, 4.2, 'One storey over the street storey'),
      windows: object(
        {
          widthM: metres(0.3, 6, 'One window, with its frame'),
          bayM: metres(0.8, 12, 'From the middle of one window to the next'),
          sillM: metres(0, 2, 'From the floor to the window'),
          headM: metres(0, 2, 'From the window to the next floor'),
          frame: object({ widthM: metres(0, 0.5, 'The frame'), colour }),
          panes: z
            .tuple([z.int().min(0).max(12), z.int().min(0).max(12)])
            .describe('Panes across and up'),
        },
        {
          heightScale: z
            .tuple([z.number(), z.number(), z.number(), z.number()])
            .describe('The height of the windows of the first four storeys, times'),
          french: storeys.describe(
            'Storeys whose windows reach the floor, 0 the first over the street',
          ),
          surround: object({
            widthM: metres(0, 0.6, 'The moulding round a window'),
            capM: metres(0, 1, 'What is over it'),
            cap: z.enum(['lintel', 'pediment', 'arch']),
          }),
        },
      ),
      trim: colour.describe('The colour of mouldings, string courses and the cornice'),
    },
    {
      courseM: metres(0, 1, 'A band at every floor'),
      corniceM: metres(0, 2, 'The cornice along the top of the wall'),
      quoinM: metres(0, 2, 'Corner stones'),
      balconettes: storeys.describe('Storeys with a rail across their French windows'),
      balconyLines: object({
        storeys,
        top: z.boolean().describe('On the top storey too'),
        depthM: metres(0.2, 3, 'How far they stand out'),
        rail: colour,
        slab: colour,
      }).describe('Balconies along the whole front'),
      shutters: object({
        kind: z.enum(['louvred', 'lattice']),
        share: part('How many windows have them'),
        colours: two,
      }),
    },
  );
  const roof = object(
    {
      shapes: z
        .partialRecord(z.enum(roofOrder), share)
        .describe('The shapes of the roofs that are not mapped, with their shares'),
      pitchDeg: z.number().min(0).max(70).describe('How steep, degrees'),
    },
    {
      ridge: z
        .literal('street')
        .describe(
          'In a row of houses the ridge runs along the street, whatever the longer side. Without it the ridge follows the longer side; a gable towards the street cannot be asked for',
        ),
      pitched: weights.describe('What sloping roofs are covered with'),
      mansard: weights.describe('What mansard roofs are covered with'),
      flat: weights.describe('What flat roofs are covered with'),
      colours: z.partialRecord(z.enum(finishes), colours).describe('The colours of each covering'),
      items: object(
        {},
        {
          chimney: z.number().min(0).max(10),
          dormer: z.number().min(0).max(10),
          window: z.number().min(0).max(10),
          dormerBayM: metres(1, 10, 'From one dormer to the next'),
        },
      ).describe('How many, against what is usual: 1 as usual, 0 none'),
    },
  );
  return { facade, roof };
}

const floors = z
  .array(z.tuple([z.int().min(1).max(100), share]))
  .min(1)
  .max(12)
  .describe(
    'Numbers of floors over the ground, the street storey counted, each with its share; only where the map has neither height nor floors',
  );
const said = {
  id: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .describe('The name of the file, without .json'),
  name: text('What people call it'),
  author: text('Who is to be credited; of an agent, the exact model too'),
  source: text('Where its look is known from', 1000),
  licence: text('On what terms you give it, such as CC BY 4.0'),
};
const parts = z
  .array(
    z
      .object({
        kind: z.enum(partNames),
        share: part('How many of the buildings have it'),
        colour: hex.optional(),
      })
      .catchall(z.union([z.number(), z.boolean(), hex])),
  )
  .max(8)
  .describe('What is added to the building');
const own = lookSchemas(true, hex),
  changes = lookSchemas(false, hex);
/** What an agent that has only the schema needs to know. */
const howToType = [
  'How one type of building looks, whatever the place. Save it as src/earth/types/library/<id>.json; no code is changed.',
  'Look at photographs or a survey of real buildings of the type first, and say in "source" what you looked at.',
  'Think of what tells the type from the others of its place at a glance: from the street, the wall, its colours, the windows, the ground floor and what stands out from the front; from above, the shape, the covering and the colours of the roof.',
  'Say only what holds for most buildings of the type. Colours are of weathered walls and roofs in daylight, muted; give 3 to 6 that differ a little.',
  'If one of the looks in "like" is near, start from it and give only what is different: an object is merged field by field, a list replaces the whole list, and null takes away a field that need not be there. Without "like", "facade" and "roof" must be whole.',
  'Heights follow from it: floors that are mapped take ground.heightM and storeyM. A height that was surveyed is never changed.',
].join(' ');
const howToPlace = [
  'Which types of the library a place uses, and which buildings get each. Save it as src/earth/types/places/<place>.json; no code is changed.',
  'A building gets a type at random, by "share", among those whose conditions it meets; the same building always gets the same one.',
  'On the map, use and age are mostly missing, and height and floors often: conditions on the size of the ground it covers, on its sides and on how much it touches its neighbours are always known.',
  'A fact that is not known breaks no condition in "where". So a type that would be unusual where it is wrong, such as a tower, needs "required": one of its entries must hold on facts that are known.',
  'Exactly one type has neither; it is for all that fits no other, so it must be the plainest.',
].join(' ');
/** A file of the library. */
export const typeSchema = z
  .union([
    z
      .strictObject({
        ...said,
        like: z
          .enum(buildingThemes)
          .describe('The look it starts from; facade and roof then hold only what is different'),
        facade: changes.facade.optional(),
        // Themes have no shares of shapes.
        roof: changes.roof.required({ shapes: true, pitchDeg: true }),
        ...{ parts: parts.optional(), floors },
      })
      .describe('A type that starts from a look that is there'),
    z
      .strictObject({ ...said, ...own, parts: parts.optional(), floors })
      .describe('A type with a look of its own'),
  ])
  .describe(howToType);

const range = z
  .tuple([z.number().nullable(), z.number().nullable()])
  .describe('From and to; a value equal to either end fits; null is open');
const kinds = [...typed].filter((kind) => kind !== 'yes') as [string, ...string[]];
const where = z.strictObject({
  use: z
    .array(z.enum(kinds))
    .min(1)
    .optional()
    .describe('The kind as mapped, such as house or apartments'),
  areaM2: range.optional().describe('The ground it covers, m²'),
  widthM: range.optional().describe('The shorter side of the narrowest box round it'),
  lengthM: range.optional().describe('The longer side'),
  fills: range.optional().describe('How much of that box it fills, 0 to 1'),
  touches: range
    .optional()
    .describe('How much of its outline stands against other buildings, 0 to 1'),
  built: range.optional().describe('How much of the ground round it is built on, 0 to 1'),
  heightM: range.optional().describe('Its height'),
  floors: range.optional().describe('Its floors over the ground'),
  inside: z.array(z.string()).min(1).optional().describe('In one of these areas of this file'),
});
const lonLat = z.tuple([z.number().min(-180).max(180), z.number().min(-85).max(85)]);
const outline = z
  .array(lonLat)
  .min(3)
  .max(200)
  .describe('Corners as [longitude, latitude], the first not repeated');
/** A place file. */
export const placeSchema = z
  .strictObject({
    name: text('The place'),
    at: z.strictObject({ outline }).describe('The ground it is for'),
    areas: z
      .record(z.string(), z.strictObject({ outline, source: text('Where the outline is from') }))
      .optional()
      .describe('Smaller areas that a condition may name'),
    types: z
      .array(
        z.strictObject({
          type: z.string().describe('The id of a type of the library'),
          where: where.optional().describe('All must hold. What the map does not know passes'),
          required: z
            .array(where)
            .min(1)
            .optional()
            .describe('One of these must hold, and the map must know all it asks for'),
          share: share.gt(0),
          floors: floors.optional().describe('Here in place of the floors of the type'),
        }),
      )
      .min(4)
      .max(8)
      .describe(
        '4 to 8 entries, each with a different type. Exactly one has neither where nor required: the type for all that fits no other',
      ),
  })
  .describe(howToPlace);

/** What a schema has against a file, each with the field it is about. */
function against(schema: z.ZodType, file: unknown): string[] {
  const read = schema.safeParse(file);
  if (read.success) return [];
  const tell = (issue: z.core.$ZodIssue, under: PropertyKey[] = []): string[] => {
    const path = [...under, ...issue.path];
    // Of the two forms of a type, the one that the file is nearer to.
    if (issue.code === 'invalid_union' && issue.errors.length) {
      const nearest = [...issue.errors].sort((a, b) => a.length - b.length)[0]!;
      return nearest.flatMap((one) => tell(one, path));
    }
    return [`${path.join('.') || 'the file'}: ${issue.message}`];
  };
  return read.error.issues.flatMap((issue) => tell(issue));
}

export function problemsOfType(file: unknown, name?: string): string[] {
  const like = (file as Partial<TypeFile> | null)?.like;
  const form = typeSchema.options[like === undefined ? 1 : 0];
  const found = against(form, file);
  if (found.length) return found;
  const type = file as TypeFile;
  if (name !== undefined && type.id !== name)
    found.push(`id: "${type.id}" must be the name of the file, "${name}"`);
  if (!Object.values(type.roof.shapes as Record<string, number>).some((one) => one > 0))
    found.push('roof.shapes: at least one shape needs a share over 0');
  if (like) {
    // What is left after the changes must still be a whole look.
    const whole = lookSchemas(true, z.union([hex, z.int().min(0).max(0xffffff)]));
    const theme = themes[like];
    found.push(
      ...against(whole.facade, laidOver(theme.facade, type.facade ?? {})).map((x) => `facade.${x}`),
      ...against(whole.roof, laidOver(theme.roof, type.roof)).map((x) => `roof.${x}`),
    );
  }
  return found;
}

/** Above these a building is unusual, and has to be known to be so. */
const TALL_FLOORS = 10,
  TALL_M = 30;
const reasonsTall = ({ where, floors }: PlaceType, own: TypeFile['floors'] | undefined) => [
  ...((floors ?? own ?? []).some(([n, share]) => n > TALL_FLOORS && share > 0)
    ? [`its floors go over ${TALL_FLOORS}`]
    : []),
  ...((where?.heightM?.[0] ?? 0) >= TALL_M
    ? [`it is for buildings from ${where!.heightM![0]} m`]
    : []),
  ...((where?.floors?.[0] ?? 0) > TALL_FLOORS
    ? [`it is for buildings from ${where!.floors![0]} floors`]
    : []),
];

/** `types`: the files of the library. */
export function problemsOfPlace(file: unknown, types: readonly TypeFile[]): string[] {
  const found = against(placeSchema, file);
  if (found.length) return found;
  const place = file as PlaceTypes;
  const ids = place.types.map(({ type }) => type);
  ids.forEach((id, i) => {
    if (!types.some((type) => type.id === id)) found.push(`types.${i}: the library has no "${id}"`);
    if (ids.indexOf(id) < i) found.push(`types.${i}: "${id}" is there twice`);
  });
  const open = place.types.filter(({ where, required }) => !where && !required).length;
  if (open !== 1)
    found.push(
      `types: exactly one must have neither "where" nor "required", for all that fits no other; here ${open} have`,
    );
  place.types.forEach((one, i) => {
    const all = [...(one.where ? [one.where] : []), ...(one.required ?? [])];
    for (const where of all) {
      if (!Object.keys(where).length) found.push(`types.${i}: a condition that asks for nothing`);
      for (const [key, value] of Object.entries(where))
        if (key !== 'use' && key !== 'inside') {
          const [from, to] = value as [number | null, number | null];
          if (from === null && to === null) found.push(`types.${i}.${key}: open at both ends`);
          if (from !== null && to !== null && from > to)
            found.push(`types.${i}.${key}: ${from} to ${to} holds nothing`);
        }
      for (const name of where.inside ?? [])
        if (!place.areas?.[name]) found.push(`types.${i}.inside: no area is called "${name}"`);
    }
    if (one.required) return;
    for (const why of reasonsTall(one, types.find(({ id }) => id === one.type)?.floors))
      found.push(
        `types.${i}: ${one.type} needs "required", so that it is only where it is known: ${why}`,
      );
  });
  return found;
}
