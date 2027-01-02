// Place files (src/earth/places/README.md): finds a building, checks a file, takes a proposal from a GitHub
// issue, and writes down what was decided of it.
//   npm run place -- <command>, which is
//   node --experimental-transform-types --no-warnings --import ./bench/register.ts bench/earth-place.ts <command>
//     building <lat,lon>
//       what the map has there, what to write in an entry's "affects", and a model's origin
//     check <file.json> [--offline]
//       a place file or one entry; the models beside it, and with the map what it would be drawn on
//     propose <issue number | saved.json> <place> [--area="lon,lat lon,lat lon,lat" | --around <metres>]
//       [--name "A new place"] [--commit]
//     decide <place> <entry id> accepted|replaced --person "Name" | --ai "exact model"
//       [--why "..."] [--for <entry id>]
// <place> is a file's name in src/earth/places/files without `.json`. `propose` never accepts: it
// writes the entry as proposed and shows it. With --commit it makes the branch `place/issue-<n>` from
// a clean tree and commits the file there; it pushes nothing and tells nobody.
// A saved issue is what `gh issue view <n> --json number,author,body,url,createdAt` prints.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { format, resolveConfig } from 'prettier';
import { applyPlaces } from '../src/earth/places/apply';
import { flagsOf } from '../src/earth/places/decide';
import { wrongWith } from '../src/earth/places/model';
import { standsOn } from '../src/earth/places/stands';
import { move } from '../src/earth/places/move';
import { decidedByPerson, proposalOf, spotOf, type Issue } from '../src/earth/places/propose';
import { readPlace } from '../src/earth/places/read';
import { noteOf } from '../src/earth/places/card';
import { FORMAT, isModel, type Entry, type LonLat, type Place } from '../src/earth/places/types';
import { rulesFor } from '../src/earth/rules/regional';
import { createTiles } from '../src/earth/tiles';
import { createGeoReference, localToLonLat } from '../src/geo/projection';
import { facadeLayout } from '../src/render3d/facade-style';
import { tileAt, TILE_Z } from '../src/earth/contract';
import { inFrame, matchBuilding } from '../src/earth/places/match';
import type { ContextAreaFeature } from '../src/schema/city';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    ...{ area: { type: 'string' }, around: { type: 'string' }, name: { type: 'string' } },
    ...{ person: { type: 'string' }, why: { type: 'string' }, for: { type: 'string' } },
    ...{ ai: { type: 'string' }, offline: { type: 'boolean' } },
    commit: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});
/** Of a text with a stranger's words, what is safe to print: no escape or other unseen character. */
const printable = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '))
    .join('\n');
const say = (...lines: string[]) => console.log(lines.map(printable).join('\n'));
function stop(...why: string[]): never {
  console.error(why.map(printable).join('\n'));
  process.exit(1);
}
const run = (program: string, ...args: string[]) =>
  execFileSync(program, args, { encoding: 'utf8' }).trim();

const fileOf = (place: string | undefined) =>
  place && /^[a-z0-9-]{1,60}$/.test(place)
    ? `src/earth/places/files/${place}.json`
    : stop('Name a place file: small letters, digits and hyphens.');
function placeIn(file: string): Place {
  const read = readPlace(readFileSync(file, 'utf8'));
  return read.ok ? read.place : stop(`${file} is not in order:`, ...read.errors);
}
async function write(file: string, place: Place) {
  const read = readPlace(JSON.stringify(place));
  if (!read.ok) stop('The file would not be in order:', ...read.errors);
  const config = await resolveConfig(file);
  writeFileSync(file, await format(JSON.stringify(place, null, 2), { ...config, parser: 'json' }));
}

function issueOf(from: string | undefined): Issue {
  const numbered = /^\d{1,7}$/.test(from ?? '');
  if (!numbered && !(from && existsSync(from)))
    stop('Name an issue by its number, or a saved one.');
  const text = numbered
    ? run('gh', 'issue', 'view', from!, '--json', 'number,author,body,url,createdAt')
    : readFileSync(from!, 'utf8');
  const { number, author, body, url, createdAt } = JSON.parse(text) as {
    number: number;
    author: { login: string };
    body: string;
    url: string;
    createdAt: string;
  };
  return { number, login: author.login, body, url, date: createdAt.slice(0, 10) };
}

/** The blocks that the reviewer names: corners, or a square round the middle of the view. */
function areaFor(at: LonLat | undefined): LonLat[] | undefined {
  if (values.area)
    return values.area
      .trim()
      .split(/\s+/)
      .map((p) => p.split(',').map(Number) as LonLat);
  if (!values.around) return undefined;
  const half = Number(values.around) / 2;
  if (!at || !(half > 0)) stop('--around needs metres, and an issue that says where it is.');
  const [lon, lat] = at;
  const [dx, dy] = [half / (111_320 * Math.cos((lat * Math.PI) / 180)), half / 111_130];
  const corner = (x: number, y: number): LonLat => [
    Number((lon + x * dx).toFixed(6)),
    Number((lat + y * dy).toFixed(6)),
  ];
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

const tiles = createTiles({ woods: false });
const isBuilding = (f: { kind: string; class?: string }): f is ContextAreaFeature =>
  f.kind === 'area' && f.class === 'building';

/** What the map has at a point, for who writes an entry. */
async function building(at: string | undefined) {
  const [lat, lon] = (at ?? '').split(',').map(Number) as [number, number];
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) stop('Give a point as <lat,lon>.');
  const { x, y } = tileAt(lon, lat);
  const tile = await tiles.fetchTile(TILE_Z, x, y);
  const [point] = inFrame(tile.frame, [[lon, lat]]);
  const { found, note } = matchBuilding({}, { at: point }, tile.features.filter(isBuilding));
  if (!found) stop(`${note}. Try a point nearer its middle.`);
  const { ref, sources, sub, heightM, levels, colour, material, roof, rings } = found;
  const osm = sources?.rings?.source;
  const mark = { at: [lon, lat], ...(osm?.startsWith('osm:') && { osm }), ref };
  say(JSON.stringify({ affects: { building: mark } }, null, 2), '');
  say('The map has:', JSON.stringify({ sub, heightM, levels, colour, material, roof, sources }));
  const [xs, ys] = [rings[0]!.map(({ x }) => x), rings[0]!.map(({ y }) => y)];
  const [minX, maxX, minY, maxY] = [
    ...[Math.min(...xs), Math.max(...xs)],
    ...[Math.min(...ys), Math.max(...ys)],
  ] as [number, number, number, number];
  const origin = localToLonLat(createGeoReference(tile.frame), {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
  });
  say(
    `\nA model's origin is the middle of its box, [longitude, latitude] ${JSON.stringify([origin.lon, origin.lat].map((n) => +n.toFixed(7)))}. The box is ${(maxX - minX).toFixed(1)} m east to west and ${(maxY - minY).toFixed(1)} m north to south. Its corners from there, [x east, z south]:`,
    JSON.stringify(
      rings[0]!
        .slice(0, -1)
        .map((p) => [p.x - (minX + maxX) / 2, p.y - (minY + maxY) / 2].map((n) => +n.toFixed(2))),
    ),
  );
}

const pointsOf = ({ affects }: Entry): LonLat[] =>
  'area' in affects
    ? affects.area
    : 'junction' in affects
      ? [affects.junction.at]
      : [
          ...(affects.building.outline ?? []),
          ...(affects.building.at ? [affects.building.at] : []),
        ];

/** One entry as a file of its own. */
function around(entry: unknown): unknown {
  const wide = (place: LonLat[]) => ({ format: FORMAT, name: 'One entry', area: place });
  const first = readPlace({
    ...wide([
      [0, 0],
      [0.1, 0],
      [0, 0.1],
    ]),
    entries: [entry],
  });
  if (!first.ok) return { ...wide([]), entries: [entry] };
  const points = pointsOf(first.place.entries[0]!);
  const [lons, lats] = [points.map(([lon]) => lon), points.map(([, lat]) => lat)];
  const far = 0.002;
  const [w, e] = [Math.min(...lons) - far, Math.max(...lons) + far];
  const [s, n] = [Math.min(...lats) - far, Math.max(...lats) + far];
  return { ...wide([[w, s], [e, s], [e, n], [w, n]]), entries: [entry] }; // prettier-ignore
}

/** Of so many entries, the last ones, `check` says where to look. */
const SHOWN = 10;
async function check(path: string | undefined) {
  if (!path || !existsSync(path)) stop('Name the file to check.');
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    stop(`It is no JSON: ${String(error)}`);
  }
  const read = readPlace(
    json && typeof json === 'object' && 'affects' in json ? around(json) : json,
  );
  if (!read.ok) stop('Not in order:', ...read.errors.map((error) => `  ${error}`));
  const { place } = read;
  say(`The form is in order: ${place.entries.length} entries.`);
  const wrong: string[] = [];
  const glbs = new Map<string, ArrayBuffer>();
  for (const entry of place.entries.filter(isModel)) {
    const { model } = entry.edit;
    const file = join(dirname(path), model.file);
    const bytes = existsSync(file) && readFileSync(file);
    const glb = bytes && (new Uint8Array(bytes).buffer as ArrayBuffer);
    const why = !glb
      ? `there is no ${file}`
      : wrongWith(model, glb, createHash('sha256').update(new Uint8Array(glb)).digest('hex'));
    if (glb && !why) glbs.set(entry.history.id, glb);
    if (why) wrong.push(`${entry.history.id}: ${model.file}: ${why}`);
  }
  if (!values.offline) {
    // As if all that is proposed were accepted.
    const entries = place.entries.map((entry) =>
      entry.history.state === 'proposed'
        ? { ...entry, history: { ...entry.history, state: 'accepted' as const } }
        : entry,
    );
    const keys = new Map(
      [...entries.flatMap(pointsOf), ...place.area].map(([lon, lat]) => {
        const tile = tileAt(lon, lat);
        return [`${tile.x}/${tile.y}`, tile];
      }),
    );
    const read = await Promise.all(
      [...keys.values()].map(({ x, y }) => tiles.fetchTile(TILE_Z, x, y)),
    );
    for (const tile of read) {
      const { told, standings } = applyPlaces(tile, [{ ...place, entries: entries as Entry[] }]);
      for (const { entry, what, note } of told)
        if (what === 'missing') wrong.push(`${entry}: ${note}`);
        else say(`Note: ${entry}: ${what}: ${note}`);
      for (const [ref, standing] of standings) {
        for (const flag of flagsOf(standing)) say(`For the reviewer: ${ref}: ${flag}`);
        const outline = tile.features.filter(isBuilding).find((f) => f.ref === ref)?.rings[0];
        const { model, values: known } = standing;
        const [id, glb] = [model?.entry?.history.id, glbs.get(model?.entry?.history.id ?? '')];
        if (model?.value && id && glb && outline) {
          const { wrong: why, look } = standsOn(model.value, glb, outline);
          if (why) wrong.push(`${id}: ${model.value.file}: ${why}`);
          if (look) say(`Look at ${id}: ${look}`);
        }
        const { heightM, levels } = known.height?.value ?? {};
        if (!model && heightM && levels) {
          const wallM = heightM - (known['roof.height']?.value?.heightM ?? 0);
          const { storeys } = facadeLayout(wallM, levels, false, 1, 0);
          if (known.height?.entry && storeys !== levels)
            say(
              `Look at ${known.height.entry.history.id}: walls of ${wallM.toFixed(1)} m are drawn with ${storeys} rows of windows, not ${levels}: a storey is drawn 2.8 to 4.2 m high. Are both right?`,
            );
        }
      }
    }
  }
  if (wrong.length) stop('To be put right:', ...wrong.map((one) => `  ${one}`));
  say(values.offline ? 'The map was not asked.' : 'Every building was found on the map.');
  say(
    'To see it: put the file, and its models, into src/earth/places/files/, run `npm run dev`, and open',
    ...place.entries.slice(-SHOWN).map((entry) => {
      const points = pointsOf(entry);
      const mean = (of: 0 | 1) =>
        (points.reduce((sum, p) => sum + p[of], 0) / points.length).toFixed(5);
      return `  http://localhost:5173/earth.html#at=${mean(1)},${mean(0)},19,0,55&places=1  (${entry.history.id})`;
    }),
    'and the same with &scene=app, the other view. 0 looks north: turn to its front, from -180 to 180.',
  );
}

const HELP = `npm run -s place -- <command>     (src/earth/places/README.md has the rest)
  building <lat,lon>            what the map has there, how to name it, and where a model's origin is
  check <file.json> [--offline] whether a place file or one entry, and its models, are in order
  decide <place> <entry id> accepted|replaced --person "Name" | --ai "exact model" [--why "..."]
                                for reviewers: write down what was decided
  propose <issue> <place>       for reviewers: put an issue's entry into a place file, as proposed`;
const [what, ...rest] = positionals;
if (values.help || !what) say(HELP);
else if (what === 'building') await building(rest[0]);
else if (what === 'check') await check(rest[0]);
else if (what === 'propose') {
  const [from, name] = rest;
  const file = fileOf(name);
  const issue = issueOf(from);
  const spot = spotOf(issue.body);
  const area = areaFor(spot.at);
  const old = existsSync(file) ? placeIn(file) : undefined;
  if (!old && !(values.name && area))
    stop(`There is no ${file}. For a new place give its --name and an area.`);
  const proposal = proposalOf(issue, rulesFor(spot.country, spot.subdivision), {
    ...(area && { area }),
    ...(old && { place: old }),
  });
  if (!proposal.ok) stop('Not taken:', ...proposal.errors);
  const branch = `place/issue-${issue.number}`;
  if (values.commit) {
    if (run('git', 'status', '--porcelain')) stop('--commit needs a clean tree.');
    run('git', 'switch', '-c', branch);
  }
  const place = old ?? { format: FORMAT, name: values.name!, area: area!, entries: [] };
  await write(file, { ...place, entries: [...place.entries, ...proposal.entries] });
  for (const entry of proposal.entries) {
    const { title, said, terms } = noteOf(entry);
    say(`\n${entry.history.id}: ${JSON.stringify(entry.edit)}`);
    say(
      `  by ${title}`,
      ...said.map(([name, text]) => `  ${name || 'Why'}: ${text}`),
      `  ${terms}`,
    );
  }
  for (const note of proposal.notes) say(`\nLook at this: ${note}`);
  if (values.commit) {
    run('git', 'add', file);
    run('git', 'commit', '-m', `feat(earth): the proposal of issue ${issue.number}, not accepted`);
    say(`\nCommitted on ${branch}, nothing pushed.`);
  }
  say(`\nProposed in ${file}, not accepted and not drawn. To accept an entry:`);
  say(`  earth-place.ts decide ${name} <id> accepted --person "Your name"`);
} else if (what === 'decide') {
  const [name, id, to] = rest;
  const file = fileOf(name);
  if (to !== 'accepted' && to !== 'replaced') stop('Decide accepted or replaced.');
  const step = {
    date: new Date().toISOString().slice(0, 10),
    ...(values.why && { why: values.why }),
    ...(values.for && { for: values.for }),
  };
  const moved = values.ai
    ? move(placeIn(file), id ?? '', to, { by: values.ai, reviewer: 'AI', ...step })
    : decidedByPerson(placeIn(file), id ?? '', to, { person: values.person ?? '', ...step });
  if (!moved.ok) stop(moved.reason);
  await write(file, moved.place);
  say(`${id} is ${to}, in ${file}.`);
} else stop(`There is no command ${what}.`, HELP);
