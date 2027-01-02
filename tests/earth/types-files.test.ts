/** Every file of the library and of the places is right, and what is wrong with one is said plainly. */
import { format, resolveConfig } from 'prettier';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { allTypes, typeNamed, typeOf } from '../../src/earth/types';
import {
  placeSchema,
  problemsOfPlace,
  problemsOfType,
  typeSchema,
} from '../../src/earth/types/check';
import type { PlaceTypes } from '../../src/earth/types/choose';
import type { TypeFile } from '../../src/earth/types/read';
import { themes } from '../../src/render3d/themes';

const named = <T>(files: Record<string, T>) =>
  Object.entries(files).map(([path, file]) => [/([^/]+)\.json$/.exec(path)![1]!, file] as const);
const types = named(
  import.meta.glob<TypeFile>('../../src/earth/types/library/*.json', {
    ...{ eager: true, import: 'default' },
  }),
);
const places = named(
  import.meta.glob<PlaceTypes>('../../src/earth/types/places/*.json', {
    ...{ eager: true, import: 'default' },
  }),
);
const library = types.map(([, type]) => type);

describe('the files', () => {
  it.each(types)('library/%s.json is right', (name, type) => {
    expect(problemsOfType(type, name)).toEqual([]);
  });
  it.each(places)('places/%s.json is right', (_, place) => {
    expect(problemsOfPlace(place, library)).toEqual([]);
  });
  it('of the library are all used', () => {
    const used = new Set(places.flatMap(([, { types }]) => types.map(({ type }) => type)));
    expect(library.map(({ id }) => id).filter((id) => !used.has(id))).toEqual([]);
  });
  it('have schemas that say the same', async () => {
    const config = await resolveConfig('src/earth/types/type.schema.json');
    for (const [name, schema] of [
      ['type', typeSchema],
      ['place', placeSchema],
    ] as const)
      await expect(
        await format(JSON.stringify(z.toJSONSchema(schema, { io: 'input' })), {
          ...{ ...config, parser: 'json' },
        }),
      ).toMatchFileSnapshot(`../../src/earth/types/${name}.schema.json`);
  });
});

describe('a type that is read', () => {
  it('is whole: the theme it is like, with its own on top and its colours as numbers', () => {
    const machiya = typeNamed('kanazawa-machiya')!;
    expect(machiya.facade.ground.base.kind).toBe('lattice');
    expect(machiya.facade.storeyM).toBe(themes.machiya.facade!.storeyM);
    expect(machiya.facade.wall.colours[0]).toBe(0x5a4030);
    expect(machiya.roof.shapes).toEqual({ gabled: 1 });
    expect(themes.machiya.roof).not.toHaveProperty('shapes');
  });
  it('is found by the id on a building, and an id that is none is no type', () => {
    expect(typeOf({ type: 'nyc-loft' })?.name).toBe('Loft building');
    expect(typeOf({ type: 'nowhere' })).toBeUndefined();
    expect(typeOf({})).toBeUndefined();
    expect(allTypes.map(({ id }) => id)).toEqual(allTypes.map(({ id }) => id).sort());
  });
});

describe('what is wrong', () => {
  const type = library.find(({ id }) => id === 'kanazawa-machiya')!,
    place = places[0]![1];
  const told = (change: object) => problemsOfType({ ...type, ...change }).join('\n');

  it('with a type is said with the field', () => {
    expect(told({ licence: undefined })).toMatch(/^licence: /);
    expect(told({ like: 'baroque' })).toMatch(/^like: /);
    expect(told({ facade: { storeyM: 9 } })).toMatch(/^facade\.storeyM: /);
    expect(told({ facade: { trim: 'red' } })).toMatch(/^facade\.trim: /);
    expect(told({ facade: { colour: '#ffffff' } })).toMatch(/colour/);
    expect(told({ parts: [{ kind: 'moat', share: 1 }] })).toMatch(/^parts\.0\.kind: /);
    expect(problemsOfType(type, 'other')).toEqual([expect.stringContaining('name of the file')]);
  });
  it('with a type of its own that is not whole, too', () => {
    const { like, ...alone } = type;
    expect(like).toBe('machiya');
    expect(problemsOfType(alone).join()).toMatch(/facade/);
  });
  it('with a place is said with the entry', () => {
    const tell = (types: PlaceTypes['types'], more = {}) =>
      problemsOfPlace({ ...place, types, ...more }, library).join('\n');
    const [first, ...rest] = place.types;
    expect(tell([{ ...first!, type: 'paris-castle' }, ...rest])).toMatch(/no "paris-castle"/);
    expect(tell([first!, first!, ...rest])).toMatch(/twice/);
    expect(tell(place.types.filter(({ where, required }) => where ?? required))).toMatch(
      /exactly one/,
    );
    expect(tell([{ ...first!, where: { inside: ['atlantis'] } }, ...rest])).toMatch(/atlantis/);
    expect(tell([{ ...first!, where: { heightM: [9, 3] } }, ...rest])).toMatch(/holds nothing/);
    // A church never gets a type, so a condition that names one is a mistake.
    expect(tell([{ ...first!, where: { use: ['church'] } }, ...rest])).toMatch(/use/);
    expect(tell(place.types, { at: { country: 'FR' } })).toMatch(/^at/);
  });
  it('with a tall type that may stand where nothing is known is said', () => {
    const [first, ...rest] = place.types;
    const tell = (one: object) =>
      problemsOfPlace({ ...place, types: [{ ...first!, ...one }, ...rest] }, library).join('\n');
    const tall = { required: undefined, floors: [[12, 1]] };
    expect(tell(tall)).toMatch(/needs "required".*floors go over 10/);
    expect(tell({ required: undefined, where: { heightM: [45, null] } })).toMatch(/from 45 m/);
    expect(tell({ ...tall, required: [{ floors: [9, null] }] })).toBe('');
  });
});
