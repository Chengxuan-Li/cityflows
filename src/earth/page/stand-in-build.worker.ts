/** Stand-in for `src/earth/build.worker.ts` until it lands: each building a box of its outline. */
import { ShapeUtils, Vector2 } from 'three';
import type { BuildReply, BuildRequest, BuildTile, TileMesh } from '../contract';

const colourOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const buildTile: BuildTile = ({ tile, frame, features }, rules) => {
  const make = () => ({
    p: [] as number[],
    n: [] as number[],
    c: [] as number[],
    i: [] as number[],
  });
  const [walls, roofs] = [make(), make()];
  const ids: string[] = [];
  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building') continue;
    const id = ids.push(feature.ref ?? '');
    const pick = (list: string[], salt: number) =>
      colourOf(list[(id * salt) % list.length] ?? '#ddd6c8');
    const [wall, roof] = [pick(rules.wallColours, 7), pick(rules.roofColours, 5)];
    const [top, base] = [feature.heightM ?? rules.defaultHeightM, feature.minHeightM ?? 0];
    const rings = feature.rings.map((ring) => ring.map(({ x, y }) => new Vector2(x, y)));
    for (const ring of rings)
      ring.forEach((a, k) => {
        const b = ring[(k + 1) % ring.length]!;
        const long = a.distanceTo(b) || 1;
        const at = walls.p.length / 3;
        for (const [q, h] of [
          [a, base],
          [b, base],
          [b, top],
          [a, top],
        ] as const) {
          walls.p.push(q.x, h, q.y);
          walls.n.push((b.y - a.y) / long, 0, (a.x - b.x) / long);
          walls.c.push(...wall);
        }
        walls.i.push(at, at + 2, at + 1, at, at + 3, at + 2);
      });
    const at = roofs.p.length / 3;
    for (const q of rings.flat()) {
      roofs.p.push(q.x, top, q.y);
      roofs.n.push(0, 1, 0);
      roofs.c.push(...roof);
    }
    for (const face of ShapeUtils.triangulateShape(rings[0]!, rings.slice(1))) {
      const [a, b, c] = face as [number, number, number];
      roofs.i.push(at + a, at + c, at + b);
    }
  }
  const mesh = (material: string, { p, n, c, i }: ReturnType<typeof make>): TileMesh => ({
    material,
    positions: new Float32Array(p),
    normals: new Float32Array(n),
    colours: new Uint8Array(c),
    index: new Uint32Array(i),
  });
  const meshes = [mesh('walls', walls), mesh('roofs', roofs)];
  const drawn = new Uint32Array(ids.length);
  const arrays = [
    drawn,
    ...meshes.flatMap(({ positions, normals, colours, index }) => [
      positions,
      normals,
      colours!,
      index,
    ]),
  ];
  return {
    tile,
    frame,
    rules: rules.version,
    meshes,
    ids,
    drawn,
    bytes: arrays.reduce((sum, { byteLength }) => sum + byteLength, 0),
    transfer: arrays.map(({ buffer }) => buffer as ArrayBuffer),
  };
};

self.onmessage = ({ data }: MessageEvent<BuildRequest>) => {
  if (data.type !== 'build') return;
  const from = performance.now();
  let reply: BuildReply;
  try {
    const built = buildTile(data.features, data.rules);
    reply = { type: 'built', job: data.job, built, ms: performance.now() - from };
  } catch (error) {
    reply = { type: 'failed', job: data.job, error: String(error) };
  }
  self.postMessage(reply, { transfer: reply.type === 'built' ? reply.built.transfer : [] });
};
