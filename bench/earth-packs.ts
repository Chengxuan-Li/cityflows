/** Makes the regional rules of the preview (src/earth/rules/packs.json, pack-digests.json) from the building packs of
 * 3DGeo-Tiles: `node --experimental-strip-types --import ./bench/register.ts bench/earth-packs.ts
 * <folder of packs/*.json>`, then Prettier. It reads the pack files alone (CC BY 4.0, "3DGeo-Tiles building style
 * library"); of a look that a pack takes from its shared files, only what the pack itself says of
 * it. What finds no place in the rules is counted and printed.
 *
 * A pack describes nine classes of building; the rules know homes and blocks. Houses weigh 0.45,
 * row houses 0.3 and blocks of flats 0.25 in the colours and the pitch of all; the mean heights and
 * the roof shapes of houses (3 to 2) and of blocks are kept apart. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RuleColour, RuleRoof, Rules } from '../src/earth/contract';
import { named, plain } from '../src/earth/rules';
import { storeysM } from '../src/render3d/building-look';
import { packTerms } from '../src/earth/rules/credit';
import { encodeValues } from '../src/earth/rules/link';
import { markOf } from '../src/earth/rules/origin';

type Shares = Record<string, number>;
interface Palette {
  colour: string;
  weight?: number;
}
interface Look {
  weight: number;
  wall_palette?: Palette[];
  wall?: { material?: string; palette?: Palette[] };
  roof?: { materials?: Shares; fallback_palette?: Palette[] };
}
interface Pack {
  id: string;
  name: string;
  no_lidar: Record<
    string,
    { storeys: Shares; storey_m: number; roof_forms: Shares; pitch_deg?: [number, number] }
  >;
  looks: Record<string, Look[]>;
}

const classes = { detached_house: 0.45, attached_house: 0.3, apartment_block: 0.25 } as const;
const names = Object.keys(classes) as (keyof typeof classes)[];
const forms: Record<string, RuleRoof> = {
  ...{ flat: 'flat', gable: 'gabled', hip: 'hipped', shed: 'skillion' },
  ...{ half_hip: 'half-hipped', pyramid: 'pyramidal', gambrel: 'gambrel', mansard: 'mansard' },
};
/** Coverings of flat roofs; the others lie on slopes. */
const flatCovers = new Set(['concrete_slab', 'membrane', 'gravel', 'green_roof']);
/** Colours kept of each list, and the least share worth keeping. */
const MOST = 7;
const LEAST = 0.02;

const missing = new Map<string, string[]>();
const miss = (what: string, id: string) => missing.set(what, [...(missing.get(what) ?? []), id]);

const sum = (shares: Shares) => Object.values(shares).reduce((a, b) => a + b, 0);
const round = (n: number, step: number) => Number((Math.round(n / step) * step).toFixed(3));
const mean = (parts: [number, number][]) =>
  parts.reduce((s, [v, w]) => s + v * w, 0) / parts.reduce((s, [, w]) => s + w, 0);

/** The mean height of its storeys, each building as tall as the app needs to draw that many. */
function heightOf({ storeys, storey_m }: Pack['no_lidar'][string]) {
  const total = sum(storeys);
  return Object.entries(storeys).reduce(
    (s, [n, w]) => s + Math.max(Number(n) * storey_m, storeysM(Number(n))) * (w / total),
    0,
  );
}

/** The commonest colours of a tally, their shares to the hundredth. */
function commonest(tally: Map<string, number>): RuleColour[] {
  const total = [...tally.values()].reduce((a, b) => a + b, 0);
  const kept = [...tally]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .filter(([, w]) => w / total >= LEAST)
    .slice(0, MOST);
  const of = kept.reduce((s, [, w]) => s + w, 0);
  return kept.map(([colour, w]) => ({ colour, share: round(w / of, 0.01) }));
}

function convert(pack: Pack): Rules {
  const { id, no_lidar: guess, looks } = pack;
  const mixOf = (of: typeof names) => {
    const mix: Rules['roofShapes'] = {};
    const total = of.reduce((s, name) => s + classes[name], 0);
    for (const name of of) {
      const shares = guess[name]!.roof_forms;
      for (const [form, w] of Object.entries(shares)) {
        const shape = forms[form];
        if (!shape) miss(`roof form ${form}`, id);
        else mix[shape] = (mix[shape] ?? 0) + (w / sum(shares)) * (classes[name] / total);
      }
    }
    for (const shape of Object.keys(mix) as RuleRoof[]) {
      const share = round(mix[shape]!, 0.01);
      if (share) mix[shape] = share;
      else delete mix[shape];
    }
    return mix;
  };
  const pitches = names.flatMap((name) => {
    const range = guess[name]!.pitch_deg;
    return range ? [[(range[0] + range[1]) / 2, classes[name]] as [number, number]] : [];
  });
  if (!pitches.length) miss('no roof pitch', id);

  const tallies = { wall: new Map(), roof: new Map(), flat: new Map() } as Record<
    'wall' | 'roof' | 'flat',
    Map<string, number>
  >;
  const count = (tally: Map<string, number>, palette: Palette[] | undefined, weight: number) => {
    const total = (palette ?? []).reduce((s, { weight: w = 1 }) => s + w, 0);
    for (const { colour, weight: w = 1 } of palette ?? [])
      if (weight * w) {
        const key = colour.toLowerCase();
        tally.set(key, (tally.get(key) ?? 0) + (weight * w) / total);
      }
  };
  let seen = 0;
  for (const name of names) {
    const of = looks[name]!;
    const total = of.reduce((s, { weight }) => s + weight, 0);
    for (const look of of) {
      const weight = (look.weight / total) * classes[name];
      const walls = look.wall_palette ?? look.wall?.palette;
      if (walls?.length) seen += weight;
      count(tallies.wall, walls, weight);
      const covers = look.roof?.materials ?? {};
      const flat = Object.entries(covers).reduce((s, [m, w]) => s + (flatCovers.has(m) ? w : 0), 0);
      const share = sum(covers) ? flat / sum(covers) : 0;
      count(tallies.flat, look.roof?.fallback_palette, weight * share);
      count(tallies.roof, look.roof?.fallback_palette, weight * (1 - share));
    }
  }
  const [wallColours, roofColours, flatRoofColours] = [
    ...[tallies.wall, tallies.roof, tallies.flat].map(commonest),
  ] as [RuleColour[], RuleColour[], RuleColour[]];
  if (!wallColours.length) miss('no wall colours of its own: the generator’s', id);
  else if (seen < 0.6) miss('wall colours for under 60 % of its homes', id);
  if (!roofColours.length) miss('no colours for pitched roofs: the generator’s', id);
  if (!flatRoofColours.length) miss('no colours for flat roofs: those of `plain`', id);

  return named({
    name: pack.name,
    ...packTerms,
    defaultHeightM: round(
      mean([
        [heightOf(guess.detached_house!), classes.detached_house],
        [heightOf(guess.attached_house!), classes.attached_house],
      ]),
      0.1,
    ),
    apartmentHeightM: round(heightOf(guess.apartment_block!), 0.1),
    roofShapes: mixOf(['detached_house', 'attached_house']),
    apartmentRoofShapes: mixOf(['apartment_block']),
    roofPitchDeg: pitches.length ? Math.round(mean(pitches)) : 0,
    roofColours,
    flatRoofColours: flatRoofColours.length ? flatRoofColours : plain.flatRoofColours!,
    wallColours,
  });
}

const folder = process.argv[2]!;
const packs = readdirSync(folder)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .map((file) => JSON.parse(readFileSync(join(folder, file), 'utf8')) as Pack);
const sets = packs.map((pack) => [pack.id, convert(pack)] as const);
const write = (file: string, entries: (readonly [string, unknown])[]) =>
  writeFileSync(`src/earth/rules/${file}`, JSON.stringify(Object.fromEntries(entries)));
write(
  'packs.json',
  sets.map(([id, rules]) => [id, [rules.name, encodeValues(rules)]]),
);
// By name, for origin.ts.
write(
  'pack-digests.json',
  sets.map(([, rules]) => [rules.name, markOf(rules)]),
);
console.log(packs.length, 'packs');
for (const [what, ids] of missing) console.log(`${ids.length} × ${what}: ${ids.join(' ')}`);
