// R7 + TASK-718's MiD-shaped day: the R7 release with join.traffic taken from 718's test release.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [root, from] = process.argv.slice(2);
const cur = JSON.parse(readFileSync(`${root}/current.json`, 'utf8')).release;
const rel = JSON.parse(readFileSync(`${root}/${cur}`, 'utf8'));
const src = JSON.parse(
  readFileSync(
    `${from}/${JSON.parse(readFileSync(`${from}/current.json`, 'utf8')).release}`,
    'utf8',
  ),
);
rel.join.traffic = src.join.traffic;
const json = JSON.stringify(rel, null, 1);
const name = `releases/${createHash('sha256').update(json).digest('hex').slice(0, 16)}.json`;
writeFileSync(`${root}/${name}`, json);
writeFileSync(`${root}/current.json.new`, JSON.stringify({ release: name }));
renameSync(`${root}/current.json.new`, `${root}/current.json`);
console.log(cur, '->', name, JSON.stringify(rel.join.traffic).slice(0, 120));
