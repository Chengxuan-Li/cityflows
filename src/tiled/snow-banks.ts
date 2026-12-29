import {
  BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshLambertMaterial,
  Sphere,
  Vector3,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { PlainMesh } from './geometry3d';

/**
 * TASK-716 (docs/decisions/2026-12-29-snow-puddles.md): the snow the ploughs and shovels throw off
 * the carriageway and the walks, lying in low banks along the kerbs, in the tiled view. The city
 * mode's banks (render3d/snow-banks.ts) are sampled against the walks', the carriageway's and the
 * free ground's meshes of the whole place; the tiled page has none of that together, but each
 * street tile carries its kerbs (the street layer's `curbs` mesh: `buildStreet`'s 20 cm strips,
 * broken at crossings and entrances, on every road at ground level), and a kerb is where the snow
 * from both sides meets: the plough's along the gutter, the shovel's along the walk's edge.
 *
 * - The kerb lines: a strip's top faces (normal up) each have the strip's side as their second
 *   longest edge (the longest is the quad's diagonal, the shortest its 20 cm across); vertical
 *   faces and caps are skipped (`kerbLines`).
 * - The piles: mounds along those lines every `bankShape.spacingM`, jittered by a hash of their
 *   place (the same every time), long along the kerb so neighbours run into one lumpy bank, and
 *   centred on it, so a bank covers the gutter and the walk's edge alike; a mound already lying
 *   within reach (the strip's other side) takes the place of a second (`kerbPiles`).
 * - Drawn as instances of one low dome a tile (`bankDome`), scaled in the vertex shader by
 *   `cfxBank`: 0 none, 1 the banks as the morning after a fall leaves them. The weather sets it from
 *   the snow lying and, after snow, the day clock (weather.ts); the street layer builds a tile's
 *   piles once the snow lies, nearest the camera's target first, a few milliseconds a frame, and
 *   shows them within `bankShape.rangeM` of it.
 * - None on rail, water or roofs: they have no kerbs. The roofs keep their snow as before.
 * - Each tile's mesh is made with the tile, hidden and empty, so its program compiles with the
 *   tile's (view3d.ts prepares a tile's hidden parts too): the weather still compiles nothing.
 */

/** The banks' sizes and their sampling, metres. */
export const bankShape = {
  /** Between mounds along a kerb, before the jitter. */
  spacingM: 1.1,
  /** A mound's radius along the kerb and across it, and its height, each from a jittered range. */
  alongM: [1.0, 1.6] as const,
  acrossM: [0.45, 0.65] as const,
  heightM: [0.24, 0.46] as const,
  /** A kerb side shorter than this gives no line (a strip's 20 cm across, its caps). */
  minLineM: 0.25,
  /** A mound within this of one already placed is not placed again (the strip's other side). */
  mergeM: 0.6,
  /** How far under the kerb's foot a mound's base lies (its skirt goes a little further). */
  sinkM: 0.04,
  /** The kerb's height over its foot (render3d/street.ts: a 12 cm top). */
  kerbM: 0.12,
  /** Tiles whose kerbs reach within this of the camera's target are built and shown. */
  rangeM: 400,
  /** Main-thread milliseconds a frame for building tiles' piles. */
  budgetMs: 2,
};

/** Kerb triangles sampled between looks at the clock. */
const CHUNK = 600;

/** The amount of the banks drawn (0 to 1), shared by every tile's material. */
export const bankUniforms = { cfxBank: { value: 0 } };

/** Floats a pile: x, y, z (from its tile's corner), the angle of its kerb (rad, about up from x
 * toward z), its radii along and across and its height. */
export const PILE_STRIDE = 7;

/** Corners (index entries, or vertices without an index) of a kerb mesh: three a triangle. */
export const kerbCorners = (position: ArrayLike<number>, index: ArrayLike<number> | null) =>
  index ? index.length : Math.floor(position.length / 3);

/** The kerb lines of a kerb mesh (positions from the tile's corner, `index` its triangles), of the
 * triangles from corner `from` to `to` (all by default): six floats a line, its ends' x, y (the
 * kerb's top) and z. */
export function kerbLines(
  position: ArrayLike<number>,
  index: ArrayLike<number> | null,
  minLineM = bankShape.minLineM,
  from = 0,
  to = kerbCorners(position, index),
): Float32Array {
  const count = Math.min(to, kerbCorners(position, index));
  const out: number[] = [];
  const at = (k: number) => 3 * (index ? index[k]! : k);
  for (let t = from - (from % 3); t + 2 < count; t += 3) {
    const a = at(t),
      b = at(t + 1),
      c = at(t + 2);
    const ux = position[b]! - position[a]!,
      uy = position[b + 1]! - position[a + 1]!,
      uz = position[b + 2]! - position[a + 2]!;
    const vx = position[c]! - position[a]!,
      vy = position[c + 1]! - position[a + 1]!,
      vz = position[c + 2]! - position[a + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const n = Math.hypot(nx, ny, nz);
    // A top face: its normal (either way round) within some 25 degrees of up.
    if (!(n > 0) || Math.abs(ny) < 0.9 * n) continue;
    const edges: [number, number, number][] = [
      [a, b, 0],
      [b, c, 0],
      [c, a, 0],
    ];
    for (const e of edges)
      e[2] = Math.hypot(
        position[e[1]]! - position[e[0]]!,
        position[e[1] + 2]! - position[e[0] + 2]!,
      );
    edges.sort((p, q) => q[2] - p[2]);
    const [i, j, length] = edges[1]!;
    if (length < minLineM) continue;
    out.push(
      position[i]!,
      position[i + 1]!,
      position[i + 2]!,
      position[j]!,
      position[j + 1]!,
      position[j + 2]!,
    );
  }
  return Float32Array.from(out);
}

/** A hash of a place to the centimetre, 0 to 1 (render3d/snow-banks.ts `pileHash`). */
export function bankHash(x: number, z: number, salt = 0) {
  let h =
    Math.imul(Math.round(x * 100) | 0, 0x27d4eb2d) ^ Math.imul(Math.round(z * 100) | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15) ^ salt, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The mounds along `lines` (`kerbLines`), `PILE_STRIDE` floats each. `ox`, `oz`: the tile's corner,
 * so a mound's jitter hashes its place in the world (the same in every tile that holds it). */
export function kerbPiles(lines: Float32Array, ox = 0, oz = 0): Float32Array {
  const sampler = pileSampler(ox, oz);
  sampler.add(lines);
  return sampler.piles();
}

/** `kerbPiles` a few lines at a time: `add` them as they are found, `piles` at the end. */
export function pileSampler(ox = 0, oz = 0) {
  const { spacingM, alongM, acrossM, heightM, mergeM, sinkM, kerbM } = bankShape;
  const out: number[] = [];
  // Placed mounds by cell of `mergeM`, to keep one where the strip's two sides both give one.
  const cells = new Map<number, number[]>();
  const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  const near = (x: number, z: number) => {
    const i = Math.floor(x / mergeM),
      j = Math.floor(z / mergeM);
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++)
        for (const p of cells.get(key(i + di, j + dj)) ?? [])
          if (Math.hypot(out[p]! - x, out[p + 2]! - z) < mergeM) return true;
    return false;
  };
  const lerp = ([lo, hi]: readonly [number, number], k: number) => lo + (hi - lo) * k;
  const add = (lines: Float32Array) => {
    for (let l = 0; l + 5 < lines.length; l += 6) {
      const ax = lines[l]!,
        ay = lines[l + 1]!,
        az = lines[l + 2]!;
      const dx = lines[l + 3]! - ax,
        dy = lines[l + 4]! - ay,
        dz = lines[l + 5]! - az;
      const length = Math.hypot(dx, dz);
      const n = Math.max(1, Math.round(length / spacingM));
      const angle = Math.atan2(dz, dx);
      for (let s = 0; s < n; s++) {
        const wx = ax + ox + (dx * (s + 0.5)) / n,
          wz = az + oz + (dz * (s + 0.5)) / n;
        const f = Math.min(1, Math.max(0, (s + 0.5 + 0.6 * (bankHash(wx, wz, 1) - 0.5)) / n));
        const x = ax + dx * f,
          y = ay + dy * f - kerbM - sinkM,
          z = az + dz * f;
        if (near(x, z)) continue;
        const along = lerp(alongM, bankHash(wx, wz, 2)),
          across = lerp(acrossM, bankHash(wx, wz, 3)),
          height = lerp(heightM, bankHash(wx, wz, 4));
        const p = out.length;
        out.push(x, y, z, angle + 0.25 * (bankHash(wx, wz, 5) - 0.5), along, across, height);
        const c = key(Math.floor(x / mergeM), Math.floor(z / mergeM));
        const list = cells.get(c);
        if (list) list.push(p);
        else cells.set(c, [p]);
      }
    }
  };
  return { add, piles: () => Float32Array.from(out) };
}

/** A unit mound: 1 along x and z, 1 high, its profile 1 - r², with a skirt under the ground so it
 * meets the ground's snow cleanly; normals the profile's. Eight sides, four rings and the top. */
export function bankDome() {
  const sides = 8;
  const rings: [number, number][] = [
    [0.45, 1 - 0.45 * 0.45],
    [0.75, 1 - 0.75 * 0.75],
    [0.95, 1 - 0.95 * 0.95],
    [1.08, -0.3],
  ];
  const position = [0, 1, 0];
  const normal = [0, 1, 0];
  for (const [r, y] of rings)
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const x = Math.cos(a),
        z = Math.sin(a);
      position.push(r * x, y, r * z);
      // The paraboloid's normal (2r along out, 1 up); the skirt's as its rim's.
      const s = Math.min(r, 0.95) * 2;
      const l = Math.hypot(s, 1);
      normal.push((s * x) / l, 1 / l, (s * z) / l);
    }
  const index: number[] = [];
  for (let k = 0; k < sides; k++) index.push(0, 1 + ((k + 1) % sides), 1 + k);
  for (let ring = 0; ring + 1 < rings.length; ring++)
    for (let k = 0; k < sides; k++) {
      const a = 1 + ring * sides + k,
        b = 1 + ring * sides + ((k + 1) % sides);
      const c = a + sides,
        d = b + sides;
      index.push(a, b, d, a, d, c);
    }
  return {
    position: new Float32Array(position),
    normal: new Float32Array(normal),
    index: new Uint16Array(index),
  };
}

/** The fresh snow's albedo, as the city's banks' (render3d/snow-banks.ts `snowColour`). */
const SNOW = [0.83, 0.86, 0.9] as const;

/** The banks' vertex code: each instance placed, turned along its kerb and scaled, rising with
 * `cfxBank`; its normals with it. */
export function bankShader(shader: WebGLProgramParametersWithUniforms) {
  shader.uniforms.cfxBank = bankUniforms.cfxBank;
  shader.vertexShader =
    `uniform float cfxBank;\nattribute vec4 bankAt;\nattribute vec3 bankSize;\n${shader.vertexShader}`
      .replace(
        '#include <beginnormal_vertex>',
        `float cfxBankK = max(cfxBank, 0.02);
  vec3 cfxBankScale = vec3(bankSize.x, bankSize.z * cfxBankK, bankSize.y) * vec3(0.7 + 0.3 * cfxBankK, 1.0, 0.7 + 0.3 * cfxBankK);
  vec2 cfxBankTurn = vec2(cos(bankAt.w), sin(bankAt.w));
  vec3 objectNormal = normalize(normal / cfxBankScale);
  objectNormal = vec3(objectNormal.x * cfxBankTurn.x - objectNormal.z * cfxBankTurn.y, objectNormal.y, objectNormal.x * cfxBankTurn.y + objectNormal.z * cfxBankTurn.x);`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = position * cfxBankScale;
  transformed = vec3(transformed.x * cfxBankTurn.x - transformed.z * cfxBankTurn.y, transformed.y, transformed.x * cfxBankTurn.y + transformed.z * cfxBankTurn.x) + bankAt.xyz;`,
      );
}

/** A street tile's banks: its root (shown with the tile by the host), its mesh (shown while the
 * banks are), its kerbs until built, and its piles' place. */
interface BankTile {
  root: Group;
  mesh: Mesh<InstancedBufferGeometry, MeshLambertMaterial>;
  kerbs: { position: ArrayLike<number>; index: ArrayLike<number> | null } | null;
  /** While its piles are sampled: the next corner of its kerb mesh, and the sampler. */
  next: number;
  sampler: ReturnType<typeof pileSampler> | null;
  /** The kerbs' middle and reach round it, world x and z. */
  x: number;
  z: number;
  reach: number;
  built: boolean;
  piles: number;
}

/** The kerb banks of the street tiles shown (see above). */
export function createKerbBanks() {
  const tiles = new Set<BankTile>();
  const dome = bankDome();
  const material = new MeshLambertMaterial();
  material.color.setRGB(SNOW[0], SNOW[1], SNOW[2]);
  material.onBeforeCompile = bankShader;
  material.customProgramCacheKey = () => 'cf-kerb-banks';
  const stats = { tiles: 0, built: 0, shown: 0, piles: 0, buildMs: 0, frameMs: 0 };
  let shownAmount = 0;

  /** Samples `tile`'s kerbs `CHUNK` triangles at a time until done or past `untilMs`; whether it
   * was finished (its mesh filled). */
  function build(tile: BankTile, untilMs: number) {
    const t0 = performance.now();
    const { position, index } = tile.kerbs!;
    const origin = tile.mesh.position;
    tile.sampler ??= pileSampler(origin.x, origin.z);
    const corners = kerbCorners(position, index);
    const sampled = tile.next < corners;
    while (tile.next < corners) {
      const to = Math.min(corners, tile.next + 3 * CHUNK);
      tile.sampler.add(kerbLines(position, index, bankShape.minLineM, tile.next, to));
      tile.next = to;
      if (performance.now() >= untilMs) break;
    }
    stats.buildMs += performance.now() - t0;
    if (tile.next < corners) return false;
    // Its arrays are made in a frame of their own when the sampling used up this one's time.
    if (sampled && performance.now() >= untilMs) return false;
    const piles = tile.sampler.piles();
    tile.sampler = null;
    tile.kerbs = null;
    tile.built = true;
    const count = piles.length / PILE_STRIDE;
    tile.piles = count;
    if (count) {
      const at = new Float32Array(count * 4),
        size = new Float32Array(count * 3);
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      for (let k = 0; k < count; k++) {
        const p = k * PILE_STRIDE;
        at.set([piles[p]!, piles[p + 1]!, piles[p + 2]!, piles[p + 3]!], 4 * k);
        size.set([piles[p + 4]!, piles[p + 5]!, piles[p + 6]!], 3 * k);
        minX = Math.min(minX, piles[p]!);
        maxX = Math.max(maxX, piles[p]!);
        minY = Math.min(minY, piles[p + 1]!);
        maxY = Math.max(maxY, piles[p + 1]!);
        minZ = Math.min(minZ, piles[p + 2]!);
        maxZ = Math.max(maxZ, piles[p + 2]!);
      }
      const g = tile.mesh.geometry;
      g.setAttribute('bankAt', new InstancedBufferAttribute(at, 4));
      g.setAttribute('bankSize', new InstancedBufferAttribute(size, 3));
      g.instanceCount = count;
      const centre = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
      g.boundingSphere = new Sphere(
        centre,
        Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + bankShape.alongM[1] + 1,
      );
    }
    stats.built++;
    stats.piles += count;
    return true;
  }

  return {
    material,
    /** A street tile's banks from its kerbs (`curbs`, positions from its corner at `origin`): the
     * root to add with the tile's objects (empty and hidden until the snow lies), or null. */
    add(curbs: PlainMesh | undefined, origin: { x: number; z: number }): Group | null {
      const position = curbs?.attributes.position;
      if (!position || position.itemSize !== 3 || !position.array.length) return null;
      const p = position.array;
      let minX = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxZ = -Infinity;
      for (let k = 0; k < p.length; k += 3) {
        minX = Math.min(minX, p[k]!);
        maxX = Math.max(maxX, p[k]!);
        minZ = Math.min(minZ, p[k + 2]!);
        maxZ = Math.max(maxZ, p[k + 2]!);
      }
      const geometry = new InstancedBufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(dome.position, 3));
      geometry.setAttribute('normal', new BufferAttribute(dome.normal, 3));
      geometry.setIndex(new BufferAttribute(dome.index, 1));
      geometry.instanceCount = 0;
      const mesh = new Mesh(geometry, material);
      mesh.name = 'kerb-banks';
      mesh.position.set(origin.x, 0, origin.z);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      const root = new Group();
      root.name = 'kerb-banks';
      root.userData.styleRole = 'other';
      root.add(mesh);
      const tile: BankTile = {
        root,
        mesh,
        kerbs: { position: p, index: curbs!.index ?? null },
        next: 0,
        sampler: null,
        x: origin.x + (minX + maxX) / 2,
        z: origin.z + (minZ + maxZ) / 2,
        reach: Math.hypot(maxX - minX, maxZ - minZ) / 2,
        built: false,
        piles: 0,
      };
      tiles.add(tile);
      stats.tiles = tiles.size;
      // Let go with its tile (the host disposes its geometry).
      geometry.addEventListener('dispose', () => {
        tiles.delete(tile);
        stats.tiles = tiles.size;
        if (tile.built) stats.piles -= tile.piles;
      });
      return root;
    },
    /** Each frame, at the amount the weather set (`bankUniforms`): the tiles round `target` (x, z)
     * built within `budgetMs`, nearest first, and shown. Nothing while there are none. */
    frame(target: { x: number; z: number }, budgetMs = bankShape.budgetMs) {
      const amount = bankUniforms.cfxBank.value;
      const on = amount > 0.01;
      if (!on && shownAmount <= 0.01) return;
      shownAmount = amount;
      const t0 = performance.now();
      const waiting: [BankTile, number][] = [];
      let shown = 0;
      for (const tile of tiles) {
        const d = Math.hypot(tile.x - target.x, tile.z - target.z) - tile.reach;
        const near = on && d < bankShape.rangeM;
        if (near && !tile.built) waiting.push([tile, d]);
        const visible = near && tile.built && tile.piles > 0;
        tile.mesh.visible = visible;
        if (visible) shown++;
      }
      waiting.sort((a, b) => a[1] - b[1]);
      for (const [tile] of waiting) {
        if (performance.now() - t0 >= budgetMs) break;
        if (!build(tile, t0 + budgetMs)) break;
        tile.mesh.visible = tile.piles > 0;
        if (tile.mesh.visible) shown++;
      }
      stats.shown = shown;
      stats.frameMs = Math.max(stats.frameMs, performance.now() - t0);
    },
    /** For the page's tests and probes: tiles held, built and shown, piles, ms. */
    stats() {
      return { ...stats, amount: +bankUniforms.cfxBank.value.toFixed(3) };
    },
    dispose() {
      material.dispose();
      tiles.clear();
    },
  };
}
export type KerbBanks = ReturnType<typeof createKerbBanks>;

/** The tiled view's kerb banks, made by the street layer and drawn at the weather's amount. */
export const kerbBanks = createKerbBanks();

/** The banks' amount: the snow lying (0 to 1) times, after snow, how far the day has thinned them
 * (`thinBanks`); 0 with the surfaces switched off. */
export function bankAmount(snow: number, afterSnow: boolean, dayTimeS: number, on = true) {
  if (!on || snow <= 0) return 0;
  return Math.min(1, snow * 1.2) * (afterSnow ? thinBanks(dayTimeS) : 1);
}

/** After snow, the banks settle and melt through the day: as left at dawn until 07:00, down to
 * `BANKS_EVENING` of that by 17:00 (smoothly), and so through the night. */
export const BANKS_EVENING = 0.45;
export function thinBanks(dayTimeS: number) {
  const h = (((dayTimeS / 3600) % 24) + 24) % 24;
  const k = Math.min(1, Math.max(0, (h - 7) / 10));
  return 1 - (1 - BANKS_EVENING) * k * k * (3 - 2 * k);
}
