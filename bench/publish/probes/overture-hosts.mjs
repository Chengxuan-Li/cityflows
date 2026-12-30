// Cold reads of the same Overture building tiles from different hosts, from this machine, one
// process a run (nothing cached): the time to the first tile and to all of them, 6 at a time.
//   node overture-hosts.mjs <name>=<archive url>|tiles:<base url of /z/x/y> ... [--reps 3]
// An archive url is read with the pmtiles library (header, directories, then the tile); a
// tiles: base is read one request a tile (the Worker's tile route).
import { PMTiles } from 'file:///E:/cl_github/cityflows-scratch/wt-stream/node_modules/pmtiles/dist/esm/index.js';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const reps = Number(args[args.indexOf('--reps') + 1] || 3);
const hosts = args.filter((a) => a.includes('=')).map((a) => a.split(/=(.*)/s).slice(0, 2));
const PLACES = { freiburg: [8549, 5695], frankfurt: [8587, 5548], stmaergen: [8560, 5694] };

if (process.env.ONE) {
  const [kind, url, place] = JSON.parse(process.env.ONE);
  const [cx, cy] = PLACES[place];
  const tiles = [];
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) tiles.push([14, cx + dx, cy + dy]);
  const t0 = performance.now();
  let first = null;
  let bytes = 0;
  let requests = 0;
  const archive =
    kind === 'archive'
      ? new PMTiles({
          getKey: () => url,
          getBytes: async (offset, length) => {
            requests++;
            const res = await fetch(url, {
              headers: { range: `bytes=${offset}-${offset + length - 1}` },
            });
            const data = await res.arrayBuffer();
            bytes += data.byteLength;
            return { data, etag: res.headers.get('etag') ?? undefined };
          },
        })
      : null;
  const read = async ([z, x, y]) => {
    if (archive) await archive.getZxy(z, x, y);
    else {
      requests++;
      const res = await fetch(`${url}/${z}/${x}/${y}`);
      bytes += (await res.arrayBuffer()).byteLength;
    }
    first ??= performance.now() - t0;
  };
  let next = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (next < tiles.length) await read(tiles[next++]);
    }),
  );
  console.log(
    JSON.stringify({
      firstMs: Math.round(first),
      allMs: Math.round(performance.now() - t0),
      requests,
      kB: Math.round(bytes / 1e3),
    }),
  );
  process.exit(0);
}

for (let r = 0; r < reps; r++)
  for (const place of Object.keys(PLACES))
    for (const [name, spec] of hosts) {
      const kind = spec.startsWith('tiles:') ? 'tiles' : 'archive';
      const url = spec.replace(/^tiles:/, '');
      const out = execFileSync(process.execPath, [process.argv[1]], {
        env: { ...process.env, ONE: JSON.stringify([kind, url, place]) },
        encoding: 'utf8',
      });
      console.log(`rep ${r + 1} ${place.padEnd(9)} ${name.padEnd(12)} ${out.trim()}`);
    }
