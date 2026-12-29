// Prototype (not for main): what of a near tile lies in its houses, of tiles that bench/globe-bake.mjs made
// (bench/globe-house-counts.ts counts it; dev/globe/detail.ts says why it is there).
//   node bench/globe-in-houses.mjs <baked dir> --store <its store> [14-8549-5695 ...] [--than <baked dir>] [--json]
// For each kind of surface it says in how many of the tile's own houses it lies, and how many square metres;
// and how many houses it comes out of, by how much at most, and where the worst are. Roofs on posts are counted
// by themselves: what runs under one is seen, and belongs there.
// `walls` is what lies against the houses from outside, which is seen as well: of a place every metre, 0.3 m
// outside of every wall, the highest of ground, banks of rails and streets. It says at how many houses less
// than a metre of a wall is left under the eaves; and with `--than` another bake of the tile, at how many it
// lies higher than in that one by over half a metre, one and two.
// `no ground` is under houses that stand on the tile alone: they lie over a cutting or a ramp.
// The mapped paths are those on the ground, and the same for every bake of a release.
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

const { positionals, values: flags } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean', default: false },
    store: { type: 'string' },
    than: { type: 'string' },
  },
});
const [from, ...named] = positionals;
if (!from || !flags.store) {
  console.error(
    'usage: node bench/globe-in-houses.mjs <baked dir> --store <dir> [14-x-y ...] [--than <baked dir>] [--json]',
  );
  process.exit(2);
}
const names = named.length ? named : readdirSync(from).filter((name) => /^14-\d+-\d+$/.test(name));

const root = fileURLToPath(new URL('..', import.meta.url));
const built = join(root, 'node_modules', '.globe-in-houses', String(process.pid));
const { build } = await import('vite');
await build({
  root,
  configFile: false,
  logLevel: 'error',
  build: {
    ssr: true,
    outDir: built,
    minify: false,
    copyPublicDir: false,
    target: 'node22',
    rolldownOptions: {
      input: {
        assemble: 'dev/globe/assemble.ts',
        cache: 'dev/globe/cache.ts',
        osm: 'dev/globe/osm.ts',
        overture: 'dev/globe/overture.ts',
        sheets: 'dev/globe/sheets.ts',
        count: 'bench/globe-house-counts.ts',
      },
      output: { entryFileNames: '[name].mjs' },
    },
  },
});
const load = (name) => import(pathToFileURL(join(built, `${name}.mjs`)).href);
const { assembleBuildings } = await load('assemble');
const { unpackTile } = await load('cache');
const { tileOsm } = await load('osm');
const { decodeLayer, lonLatToUnit, readTile, tileFrame, tilesRound, toLocal, unitToLonLat } =
  await load('overture');
const { worldSheet } = await load('sheets');
const counts = await load('count');
const { Surface, bareIn, inHouses, lengthIn, throughRoofs } = counts;
rmSync(built, { recursive: true, force: true });

const KERB_COLOUR = 0xc9c9bb,
  KERB_WIDE_M = 0.2;
const PATHS = ['footway', 'path', 'steps', 'pedestrian', 'cycleway'];

const types = { Float32Array, Uint32Array, Uint16Array };
const manifestOf = (from, name) =>
  JSON.parse(readFileSync(join(from, name, 'manifest.json'), 'utf8'));
/** The corners of what a layer draws in a bake, in the tile's frame, by the kind that `kindOf` gives an object. */
async function trianglesOf(from, name, layerName, kindOf) {
  const manifest = manifestOf(from, name);
  const record = manifest.made?.layers[layerName];
  const found = {};
  if (!record) return found;
  const { parts } = await unpackTile(new Uint8Array(readFileSync(join(from, name, record.file))));
  for (const { layer, about } of parts)
    layer.objects.forEach((object, i) => {
      const kind =
        object.kind === 'mesh' && kindOf(object, layer.materials[object.material], about, i);
      if (!kind) return;
      const { attributes, index } = layer.geometries[object.geometry];
      const arrayOf = ({ array: { buffer, offset, length, type } }) =>
        new types[type](layer.buffers[buffer], offset, length);
      const position = arrayOf(attributes.position),
        size = attributes.position.itemSize;
      const corners = index && arrayOf(index);
      const count = corners ? corners.length : position.length / size;
      const out = new Float32Array(count * 3);
      const { x, y, scale } = about.place,
        m = object.matrix;
      for (let k = 0; k < count; k++) {
        const at = (corners ? corners[k] : k) * size;
        const [px, h, py] = [position[at], position[at + 1], position[at + 2]];
        out[k * 3] = (m[0] * px + m[4] * h + m[8] * py + m[12]) * scale + x;
        out[k * 3 + 1] = m[1] * px + m[5] * h + m[9] * py + m[13];
        out[k * 3 + 2] = (m[2] * px + m[6] * h + m[10] * py + m[14]) * scale + y;
      }
      (found[kind] ??= []).push(out);
    });
  return found;
}
const surfaceOf = (lists = []) => {
  const all = new Float32Array(lists.reduce((n, list) => n + list.length, 0));
  let at = 0;
  for (const list of lists) {
    all.set(list, at);
    at += list.length;
  }
  return new Surface(all);
};

function factsOf(release, theme, layers, tile) {
  const path = join(flags.store, `overture-${release}`, `${theme}-${tile.z}-${tile.x}-${tile.y}`);
  if (!existsSync(path)) throw new Error(`${path} is not there`);
  const kept = readFileSync(path);
  if (!kept.length) return Object.fromEntries(Object.keys(layers).map((as) => [as, []]));
  const bytes = kept[0] === 0x1f && kept[1] === 0x8b ? gunzipSync(kept) : kept;
  const tiled = readTile(new Uint8Array(bytes).buffer);
  return Object.fromEntries(
    Object.entries(layers).map(([as, layer]) => [as, decodeLayer(tiled, layer, tile)]),
  );
}

/** What lies in the houses and against them, by kind. */
async function surfacesOf(from, name) {
  const lists = {
    ...(await trianglesOf(from, name, 'ground', () => 'ground')),
    ...(await trianglesOf(from, name, 'streets', ({ element }, material, { rest }, i) => {
      if (element === 'walk') return 'footpaths';
      if (element === 'lot') return 'parking';
      if (material.colours.color === KERB_COLOUR) return 'kerbs';
      return !rest && i === 0 && 'carriageways';
    })),
    ...(await trianglesOf(from, name, 'rail', () => 'rails')),
    ...(await trianglesOf(
      from,
      name,
      'airport',
      ({ element }) => element === 'airside' && 'airside',
    )),
  };
  return Object.fromEntries(Object.entries(lists).map(([kind, list]) => [kind, surfaceOf(list)]));
}
/** Those that can lie against a wall. */
const BESIDE = ['ground', 'rails', 'footpaths', 'parking', 'carriageways'];

async function measure(name) {
  const [z, x, y] = name.split('-').map(Number),
    tile = { z, x, y },
    frame = tileFrame(tile);
  const { release } = manifestOf(from, name);
  const [own, ...round] = tilesRound(tile).map((at) =>
    factsOf(release, 'buildings', { buildings: 'building', parts: 'building_part' }, at),
  );
  const { features } = assembleBuildings(frame, own, round, { world: worldSheet });
  const outlines = features.map(({ ref, rings, sub }) => ({ ref, rings, sub }));
  const houses = outlines.filter(({ sub }) => sub !== 'roof'),
    canopies = outlines.filter(({ sub }) => sub === 'roof');

  const placeOf = ({ x, y }) => {
    const { lon, lat } = unitToLonLat(frame.cx + x / frame.mPerUnit, frame.cy + y / frame.mPerUnit);
    return [lon, lat].map((n) => Number(n.toFixed(6)));
  };

  const drawn = await surfacesOf(from, name);
  const roofs = surfaceOf((await trianglesOf(from, name, 'buildings', () => 'all')).all);

  // Those that stand on the tile alone: past its edge the ground is the next one's.
  const half = frame.sideM / 2;
  const whole = houses.filter(({ rings }) =>
    rings[0].every((p) => Math.abs(p.x) < half && Math.abs(p.y) < half),
  );
  const kinds = {},
    open = { houses: 0, m2: 0, worst: [] };
  for (const [kind, surface] of Object.entries(drawn)) {
    const within = inHouses(surface, houses);
    if (kind === 'ground') {
      const bare = whole
        .map((house) => ({ ref: house.ref, m2: Math.round(bareIn(surface, house)), house }))
        .filter(({ m2 }) => m2 >= 1)
        .sort((a, b) => b.m2 - a.m2);
      open.houses = bare.length;
      open.m2 = bare.reduce((sum, { m2 }) => sum + m2, 0);
      open.worst = bare.slice(0, 5).map(({ ref, m2, house }) => {
        return { ref, m2, place: placeOf(house.rings[0][0]) };
      });
    }
    const through = throughRoofs(surface, roofs, houses).map(({ ref, byM, at, share }) => {
      const [by, part] = [byM.toFixed(2), share.toFixed(3)].map(Number);
      return { ref, byM: by, share: part, place: placeOf(at) };
    });
    kinds[kind] = {
      houses: within.houses,
      m2: Math.round(within.m2),
      ...(kind === 'kerbs' && { m: Math.round(within.m2 / KERB_WIDE_M) }),
      canopies: inHouses(surface, canopies).houses,
      most: within.most.slice(0, 3).map(({ ref, m2 }) => ({ ref, m2: Math.round(m2) })),
      through: through.length,
      worst: through.slice(0, 5),
    };
  }

  const inHouse = counts.anyHouseAt(houses);
  const isSeen = (p) => Math.abs(p.x) < half && Math.abs(p.y) < half && !inHouse(p);
  const besideOf = (surfaces) => BESIDE.flatMap((kind) => surfaces[kind] ?? []);
  const wallsOf = (found) => ({
    houses: found.length,
    m: found.reduce((sum, { m }) => sum + m, 0),
    worst: found.slice(0, 5).map(({ ref, byM, m, at }) => {
      return { ref, byM: Number(byM.toFixed(2)), m, place: placeOf(at) };
    }),
  });
  const walls = {
    covered: wallsOf(counts.coveredWalls(besideOf(drawn), roofs, houses, isSeen)),
  };
  if (flags.than) {
    const before = besideOf(await surfacesOf(flags.than, name));
    for (const least of [0.5, 1, 2])
      walls[`risen ${least} m`] = wallsOf(
        counts.risenAtWalls(besideOf(drawn), before, houses, isSeen, least),
      );
  }

  const { data } = tileOsm(frame, {
    ...{ land: [], landUse: [], water: [], infrastructure: [], landCover: [] },
    ...factsOf(release, 'transportation', { segments: 'segment', connectors: 'connector' }, tile),
  });
  const nodes = new Map(
    data.node.map(({ id, lon, lat }) => [id, toLocal(frame, lonLatToUnit(lon, lat))]),
  );
  let paths = 0,
    pathM = 0;
  for (const { tag, nd } of data.way) {
    if (!PATHS.includes(tag.highway) || tag.tunnel || tag.bridge || Number(tag.layer ?? 0))
      continue;
    const inside = lengthIn(
      nd.map((id) => nodes.get(id)),
      houses,
    );
    if (inside < 0.5) continue;
    paths++;
    pathM += inside;
  }
  return {
    houses: houses.length,
    canopies: canopies.length,
    open,
    paths,
    pathM: Math.round(pathM),
    walls,
    kinds,
  };
}

const out = {};
for (const name of names) {
  try {
    out[name] = await measure(name);
  } catch (error) {
    console.error(`${name}  ${error.stack}`);
    process.exitCode = 1;
    continue;
  }
  if (flags.json) continue;
  const { houses, canopies, open, paths, pathM, walls, kinds } = out[name];
  console.log(
    `${name}  ${houses} houses, ${canopies} roofs on posts; ${paths} mapped paths on the ground run ${pathM} m in houses`,
  );
  console.log(
    `  no ground: ${open.m2} m2 under ${open.houses} houses${open.worst.map(({ ref, m2, place }) => `; ${ref} ${m2} m2 at ${place.join(',')}`).join('')}`,
  );
  for (const [what, { houses, m, worst }] of Object.entries(walls)) {
    const places = worst.map(({ ref, byM, place }) => `${ref} by ${byM} m at ${place.join(',')}`);
    console.log(
      `  walls ${what}: at ${houses} houses, ${m} m${places.length ? `: ${places.join('; ')}` : ''}`,
    );
  }
  for (const [kind, { houses, m2, m, canopies, through, worst }] of Object.entries(kinds)) {
    const places = worst.map(({ ref, byM, place }) => `${ref} by ${byM} m at ${place.join(',')}`);
    console.log(
      `  ${kind}: ${m2} m2${m === undefined ? '' : ` (${m} m)`} in ${houses} houses, under ${canopies} roofs on posts; ` +
        `out of ${through} roofs${places.length ? `: ${places.join('; ')}` : ''}`,
    );
  }
}
if (flags.json) console.log(JSON.stringify(out, null, 1));
