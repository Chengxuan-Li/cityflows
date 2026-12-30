import type { Rules } from '../contract';
import { plain } from './index';
import { decodeValues } from './link';
import { asRegional } from './origin';
import { readRules } from './validate';
import packs from './packs.json';
import { middles, nations, regions } from './places';

const texts = packs as unknown as Record<string, [name: string, text: string]>;

interface Subdivision {
  pack: string;
  code: string;
  /** As `bare` writes it. */
  name: string;
  lon: number;
  lat: number;
}

/** A name as it is compared: no accents, no "state of", no "region". */
const bare = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\b(state|region|province|canton|community|autonomous|principality|of|the)\b/g, ' ')
    .replace(/[^a-z]+/g, ' ')
    .trim();

/** The national pack by alpha-2 code. */
const national = new Map<string, string>();
const words = nations.trim().split(/\s+/);
for (let i = 0; i < words.length; i += 2) {
  const pack = `${words[i]}-country`;
  if (texts[pack]) national.set(words[i + 1]!, pack);
}
/** The regional pack by ISO 3166-2 code. */
const byCode = new Map<string, string>();
for (const entry of regions.trim().split(/;\s*/)) {
  const [pack, country, ...codes] = entry.split(/\s+/);
  for (const code of codes) byCode.set(`${country}-${code}`, pack!);
}
/** The subdivisions of the countries that have regional packs only. */
const parted = new Map<string, Subdivision[]>();
for (const line of middles.trim().split('\n')) {
  const [, pack, country, rest] = /^(\S+) (\S+) (.*)$/.exec(line)!;
  for (const entry of rest!.split(',')) {
    const [, code, name, lon, lat] = /^ ?(\S*) (.+) (\S+) (\S+)$/.exec(entry)!;
    const list = parted.get(country!) ?? parted.set(country!, []).get(country!)!;
    list.push({ pack: pack!, code: code!, name: bare(name!), lon: Number(lon), lat: Number(lat) });
    if (code) byCode.set(`${country}-${code}`, pack!);
  }
}
/** Territories that the maps give a country code of their own. */
const territories: Record<string, string> = {
  ...{ HK: 'chn-south-coast', MO: 'chn-south-coast', PR: 'usa-florida' },
};
/** Where nothing but the country is known: the region that most of its people live like. */
const usual: Record<string, string> = {
  ...{ AU: 'aus-new-south-wales', BR: 'bra-southeast', CA: 'can-ontario', CH: 'che-mittelland' },
  ...{ DE: 'deu-rhine-ruhr', ES: 'esp-mediterranean', GB: 'gbr-midlands' },
  ...{ LU: 'lux-gutland-eislek', NZ: 'nzl-provincial-north', US: 'usa-midwest' },
};

function nearest(list: readonly Subdivision[], at: { lon: number; lat: number }) {
  const narrow = Math.cos((at.lat * Math.PI) / 180);
  const away = ({ lon, lat }: Subdivision) =>
    Math.hypot((((lon - at.lon + 540) % 360) - 180) * narrow, lat - at.lat);
  return list.reduce((best, s) => (away(s) < away(best) ? s : best));
}

const read = new Map<string, Rules>();
function rulesOf(pack: string): Rules {
  let rules = read.get(pack);
  if (!rules) {
    const [name, text] = texts[pack]!;
    const given = readRules({ ...decodeValues(text.split('~')), name });
    if (!given.ok) throw new Error(`${pack}: ${given.errors.join(' ')}`);
    rules = asRegional(given.rules);
    read.set(pack, rules);
  }
  return rules;
}

/** The rules of a place: the region's, else the country's, else `plain`. `country` is an ISO 3166-1
 * alpha-2 code, `subdivision` an ISO 3166-2 one, `subdivisionName` its English name. Ten countries
 * (AU BR CA CH DE ES GB LU NZ US) have regional sets only: there, without a code or a name that is
 * known, the region whose subdivision has its middle nearest to `at` is taken, and without that the
 * one in `usual`. The `name` of the rules says which it was. */
export function rulesFor(
  country: string | undefined,
  subdivision?: string,
  subdivisionName?: string,
  at?: { lon: number; lat: number },
): Rules {
  const land = country?.toUpperCase() ?? '';
  const code = subdivision?.toUpperCase();
  const known = code?.startsWith(`${land}-`) ? byCode.get(code) : undefined;
  if (known) return rulesOf(known);
  const list = parted.get(land);
  if (list) {
    const name = bare(subdivisionName ?? '');
    const named = name ? list.find((s) => s.name === name) : undefined;
    return rulesOf(named?.pack ?? (at ? nearest(list, at).pack : usual[land]!));
  }
  const pack = territories[land] ?? national.get(land);
  return pack ? rulesOf(pack) : plain;
}
