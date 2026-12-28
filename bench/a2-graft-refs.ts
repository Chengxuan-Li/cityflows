import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { optionsOf } from './tiles-pool';

// TASK-707: a unit's refs grafted into a copy of its current project. The unit is imported again
// with refs into a scratch folder (bench/a2-import.ts run); its current project may carry changes
// made after its import (connectors dropped, FRA's stand codes re-derived), so rather than take the
// new import, the two projects are walked together: wherever an object of the current project
// equals the re-imported one with `ref` stripped, the re-imported one (with its refs) is taken; any
// other difference keeps the current project's value and is reported. A unit is written only when
// its roads and nodes are identical and each difference lies under an allowed path (--allow).
//   node --max-old-space-size=32000 --experimental-transform-types --import ./bench/register.ts \
//     bench/a2-graft-refs.ts --unit z11-1072-694 --current <projects dir> --import <projects dir> \
//     --out <projects dir> [--allow city.airport.stands,city.places] [--check]
// --check: compare and report, write nothing. The report (one JSON line, and <out>/<unit>.graft.json)
// counts the refs taken, the re-import's refs left out (in objects that differ) and the differing
// paths, their array indices and map keys folded.

const option = optionsOf(process.argv.slice(2));
const check = process.argv.includes('--check');
const unit = option('unit');
const current = option('current');
const fresh = option('import');
const out = option('out');
if (!unit || !current || !fresh || (!out && !check))
  throw new Error('--unit <name> --current <dir> --import <dir> --out <dir>');
const allow = (option('allow') ?? '').split(',').filter(Boolean);

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const isObject = (v: Json): v is { [k: string]: Json } =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const readGz = (file: string) =>
  JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as Json;

let taken = 0;
let refsOf = 0;
const diffs = new Map<string, number>();
const examples: string[] = [];
/** A path with its array indices and map keys (`r:12`, `p:3`, `0-1`) folded, to count by. */
const fold = (path: string) =>
  path
    .replace(/\[\d+\]/g, '[]')
    .replace(/\.[a-z]+:[^.[\]]+/g, '.*')
    .replace(/\.\d+-\d+/g, '.*');
const differ = (path: string, what: string) => {
  const key = fold(path);
  diffs.set(key, (diffs.get(key) ?? 0) + 1);
  if (examples.length < 40) examples.push(`${path}: ${what}`);
};
/** A feature's ref (`osm:way/123`), not a platform's track numbers (`1;2`). */
const isRef = (v: Json | undefined) => typeof v === 'string' && /^[a-z][a-z0-9-]*:/.test(v);
const countRefs = (v: Json): number =>
  Array.isArray(v)
    ? v.reduce<number>((n, x) => n + countRefs(x), 0)
    : isObject(v)
      ? (isRef(v.ref) ? 1 : 0) +
        Object.entries(v).reduce((n, [k, x]) => n + (k === 'ref' ? 0 : countRefs(x)), 0)
      : 0;

/** `a` (current) with `b`'s (re-imported) refs where the two are equal without them: the grafted
 * value and whether `a` equals `b` with refs stripped. */
function graft(a: Json, b: Json, path: string): { value: Json; same: boolean } {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      differ(path, `length ${a.length} vs ${b.length}`);
      return { value: a, same: false };
    }
    let same = true;
    const value = a.map((x, i) => {
      const g = graft(x, b[i]!, `${path}[${i}]`);
      same &&= g.same;
      return g.value;
    });
    return same ? { value: b, same } : { value, same };
  }
  if (isObject(a) && isObject(b)) {
    // A `ref` the current project has already (a platform's track numbers) is a field as any other.
    const own = Object.hasOwn(a, 'ref');
    const ka = Object.keys(a);
    const kb = Object.keys(b).filter((k) => own || k !== 'ref');
    const missing = ka.filter((k) => !Object.hasOwn(b, k));
    const extra = kb.filter((k) => !Object.hasOwn(a, k));
    let same = !missing.length && !extra.length && ka.every((k, i) => k === kb[i]);
    if (!same && !missing.length && !extra.length) differ(path, 'key order');
    if (missing.length || extra.length)
      differ(
        path,
        `keys ${missing.length ? `current only ${missing.slice(0, 5).join(' ')}` : ''}${extra.length ? ` import only ${extra.slice(0, 5).join(' ')}` : ''}`,
      );
    const value: { [k: string]: Json } = {};
    for (const k of ka) {
      if (!Object.hasOwn(b, k)) {
        value[k] = a[k]!;
        continue;
      }
      const g = graft(a[k]!, b[k]!, `${path}.${k}`);
      same &&= g.same;
      value[k] = g.value;
    }
    return same ? { value: b, same } : { value, same };
  }
  if (a !== b) {
    differ(path, `${JSON.stringify(a)?.slice(0, 60)} vs ${JSON.stringify(b)?.slice(0, 60)}`);
    return { value: a, same: false };
  }
  return { value: a, same: true };
}

const t0 = performance.now();
const dirA = `${current}/${unit}`;
const dirB = `${fresh}/${unit}`;
type Core = {
  manifest: {
    files: Record<string, string>;
    shards: { tiles: { file: string; sha256: string }[]; base?: { file: string; sha256: string } };
  };
  city: Json;
  population: Json;
  scenarios: Json;
} & Record<string, Json>;
const coreA = readGz(`${dirA}/core.cityflows.json.gz`) as unknown as Core;
const coreB = readGz(`${dirB}/core.cityflows.json.gz`) as unknown as Core;
refsOf += countRefs(coreB.city);
const city = graft(coreA.city, coreB.city, 'city');
taken += countRefs(city.value) - countRefs(coreA.city);
for (const k of ['population', 'scenarios'] as const)
  if (JSON.stringify(coreA[k]) !== JSON.stringify(coreB[k])) differ(k, 'differs');
const members = [
  ...coreA.manifest.shards.tiles,
  ...(coreA.manifest.shards.base ? [coreA.manifest.shards.base] : []),
];
const membersB = [
  ...coreB.manifest.shards.tiles,
  ...(coreB.manifest.shards.base ? [coreB.manifest.shards.base] : []),
];
if (JSON.stringify(members.map((m) => m.file)) !== JSON.stringify(membersB.map((m) => m.file)))
  differ('manifest.shards', `tiles ${members.length} vs ${membersB.length}`);
const tiles: { member: { file: string; sha256: string }; text: string }[] = [];
for (const member of members) {
  const a = readGz(`${dirA}/${member.file}.gz`);
  const b = existsSync(`${dirB}/${member.file}.gz`) ? readGz(`${dirB}/${member.file}.gz`) : null;
  if (!b) {
    differ(member.file, 'missing in the import');
    tiles.push({ member, text: JSON.stringify(a) });
    continue;
  }
  refsOf += countRefs(b);
  const g = graft(a, b, member.file).value;
  taken += countRefs(g) - countRefs(a);
  tiles.push({ member, text: JSON.stringify(g) });
}
const roadsSame = ![...diffs.keys()].some((k) => /^city\.(roads|nodes)\b/.test(k));
const outside = [...diffs.keys()].filter(
  (k) => !allow.some((p) => k === p || k.startsWith(`${p}.`) || k.startsWith(`${p}[`)),
);
const ok = roadsSame && !outside.length;
const report = {
  unit,
  ok,
  roadsSame,
  refsTaken: taken,
  refsInImport: refsOf,
  refsLeft: refsOf - taken,
  differences: Object.fromEntries(diffs),
  notAllowed: outside,
  examples,
  s: Math.round((performance.now() - t0) / 100) / 10,
};

if (!check && ok) {
  // A fresh folder, renamed into place once whole (a run that stops leaves no half project).
  const dir = `${out}/${unit}`;
  const part = `${dir}.part`;
  mkdirSync(`${part}/tiles`, { recursive: true });
  for (const { member, text } of tiles) {
    member.sha256 = sha(text);
    writeFileSync(`${part}/${member.file}.gz`, gzipSync(text, { level: 9 }));
  }
  coreA.city = city.value;
  coreA.manifest.files['city.json'] = sha(JSON.stringify(coreA.city));
  writeFileSync(`${part}/core.cityflows.json.gz`, gzipSync(JSON.stringify(coreA), { level: 9 }));
  copyFileSync(`${dirA}/shard.json`, `${part}/shard.json`);
  if (existsSync(dir)) throw new Error(`${dir} exists`);
  renameSync(part, dir);
}
if (out) {
  mkdirSync(out, { recursive: true });
  writeFileSync(
    `${out}/${unit}.graft${check ? '-check' : ''}.json`,
    JSON.stringify(report, null, 1),
  );
}
console.info(JSON.stringify(report));
if (!ok) process.exit(2);
