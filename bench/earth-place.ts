// Takes a proposal from a GitHub issue into a place file, and writes down what a person decides of it.
//   node --experimental-strip-types --import ./bench/register.ts bench/earth-place.ts \
//     propose <issue number | saved.json> <place> [--area="lon,lat lon,lat lon,lat" | --around <metres>]
//       [--name "A new place"] [--commit]
//     decide <place> <entry id> accepted|replaced --person "Name" [--why "..."] [--for <entry id>]
// <place> is a file's name in src/earth/places/files without `.json`. `propose` never accepts: it
// writes the entry as proposed and shows it. With --commit it makes the branch `place/issue-<n>` from
// a clean tree and commits the file there; it pushes nothing and tells nobody.
// A saved issue is what `gh issue view <n> --json number,author,body,url,createdAt` prints.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { format, resolveConfig } from 'prettier';
import { decidedByPerson, proposalOf, spotOf, type Issue } from '../src/earth/places/propose';
import { readPlace } from '../src/earth/places/read';
import { noteOf } from '../src/earth/places/card';
import { FORMAT, type LonLat, type Place } from '../src/earth/places/types';
import { rulesFor } from '../src/earth/rules/regional';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    ...{ area: { type: 'string' }, around: { type: 'string' }, name: { type: 'string' } },
    ...{ person: { type: 'string' }, why: { type: 'string' }, for: { type: 'string' } },
    commit: { type: 'boolean' },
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

const [what, ...rest] = positionals;
if (what === 'propose') {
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
    const { title, why, evidence, terms } = noteOf(entry);
    say(`\n${entry.history.id}: ${JSON.stringify(entry.edit)}`);
    say(`  by ${title}\n  why: ${why}\n  evidence: ${JSON.stringify(evidence)}\n  ${terms}`);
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
  const moved = decidedByPerson(placeIn(file), id ?? '', to, {
    person: values.person ?? '',
    date: new Date().toISOString().slice(0, 10),
    ...(values.why && { why: values.why }),
    ...(values.for && { for: values.for }),
  });
  if (!moved.ok) stop(moved.reason);
  await write(file, moved.place);
  say(`${id} is ${to}, in ${file}.`);
} else stop('Say propose or decide; the head of bench/earth-place.ts has the rest.');
