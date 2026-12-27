import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  Object3D,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { AirsideGraph } from '../network/airside';
import {
  apronLayout,
  bridgeSize,
  cabBack,
  JetBridgeStates,
  type BridgePose,
  type JetBridge,
} from '../render/apron';
import type { AircraftPose } from '../render/types';
import { terminalTest } from '../render/terminals';
import type { Airport } from '../schema/airport';
import type { City } from '../schema/city';
import { wallRuns } from './context';
import { buildingHeights, buildingPieces } from './roofs';

// TASK-315: jet bridges, floodlight masts, stand guidance boards and terminal glazing in 3D.
// Every box-shaped part shares one instanced mesh and every round one another (instance colours
// tell the parts apart), the boards' displays a third and the glazing one merged mesh: four
// draw calls for an airport's whole apron. Only bridges in motion rewrite their instances.

const colors = {
  tunnel: [0xc6cbd1, 0xbcc2c9, 0xb2b9c1],
  cab: 0x9aa3ad,
  bellows: 0x2b2f35,
  drive: 0x50575f,
  rotunda: 0xaeb5bd,
  link: 0xc6cbd1,
  mast: 0x8b939b,
  lamp: 0x3d444b,
  board: 0x23272c,
};
const tunnel = [
  { width: 2.6, height: 2.85 },
  { width: 2.8, height: 3.0 },
  { width: 3.0, height: 3.15 },
];
const CAB_HEIGHT_M = 3.1;
const DRUM_HEIGHT_M = 3.3;
/** Moving box instances per bridge: three tunnels, cab, bellows, two drive legs, the bogie. */
const BRIDGE_BOXES = 8;
const POST_SPACING_M = 15;

/** Glass on each terminal building's facades, from just above the apron to below its roof.
 *
 * TASK-588: the terminals are render/terminals.ts's (`terminalTest`: a building marked
 * `terminal`, a station hall on the aerodrome, a hall within a terminal area). The glass follows
 * each piece's own walls (roofs.ts `buildingPieces`, `buildingHeights`), from its own base, not
 * the outline's height: Terminal 3's pier H carries the control tower's 69 m, and its glass rose
 * that high round the whole pier. Canopies and structures (the tower) get none. The panes are laid
 * along each wall run (context.ts `wallRuns`), a whole number of them to the run and split where
 * a facet ends, so a curved wall of short facets is glazed all along (facets under 3 m had none). */
export function terminalGlazing(
  airport: Airport,
  context: City['context'],
  groundAt: (x: number, y: number) => number,
) {
  const isTerminal = terminalTest(airport);
  const positions: number[] = [];
  for (const feature of context?.features ?? []) {
    if (feature.kind !== 'area' || feature.class !== 'building') continue;
    if (!isTerminal(feature.sub, feature.rings[0]!)) continue;
    const outline = feature.rings[0]!;
    const base = Math.min(...outline.map((p) => groundAt(p.x, p.y)));
    for (const piece of buildingPieces(feature)) {
      const sub = piece.sub ?? '';
      if (unglazed.has(sub) || sub.startsWith('structure_')) continue;
      const { wallM } = buildingHeights(piece);
      const low = piece === feature ? 0 : Math.min(piece.minHeightM ?? 0, wallM);
      // Panes a storey high between floor slabs (about 4 m), from 0.8 m over the piece's base to
      // 1.5 m under its roof, mullions about every 2.2 m: the wall shows between.
      const span = wallM - low - 1.5;
      if (span - 0.8 < 1.5) continue;
      const storeys = Math.max(1, Math.round(span / 4));
      const storeyM = (span - 0.8) / storeys;
      glazeRing(piece.rings[0]!, base + low + 0.8, storeys, storeyM, positions);
    }
  }
  if (!positions.length) return null;
  const geometry = new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(positions, 3),
  );
  geometry.computeVertexNormals();
  return geometry;
}

/** Canopies and carports: no walls to glaze. */
const unglazed = new Set(['roof', 'carport', 'canopy']);

/** A closed ring's panes (`terminalGlazing`), `storeys` rows from `from` up, out 12 cm. */
function glazeRing(
  ring: readonly Vec2[],
  from: number,
  storeys: number,
  storeyM: number,
  positions: number[],
) {
  let area = 0;
  for (let i = 0; i + 1 < ring.length; i++)
    area += ring[i]!.x * ring[i + 1]!.y - ring[i + 1]!.x * ring[i]!.y;
  // Out from the wall by the ring's winding (the shoelace sign), 12 cm.
  const sign = area > 0 ? 1 : -1;
  const runs = wallRuns(ring);
  let distance = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i]!,
      b = ring[i + 1]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const [runStart, runL] = runs[i]!;
    const u0 = distance - runStart;
    distance += length;
    if (length < 0.05) continue;
    const panes = Math.max(1, Math.round(runL / 2.2)),
      w = runL / panes;
    const nx = (sign * (b.y - a.y) * 0.12) / length,
      ny = (sign * -(b.x - a.x) * 0.12) / length;
    for (let k = Math.max(0, Math.floor(u0 / w)); k * w < u0 + length && k < panes; k++) {
      // The pane's share of this facet, as fractions along it.
      const t0 = (Math.max((k + 0.04) * w, u0) - u0) / length,
        t1 = (Math.min((k + 0.96) * w, u0 + length) - u0) / length;
      if (t1 - t0 < 0.01) continue;
      const p = { x: a.x + (b.x - a.x) * t0 + nx, y: a.y + (b.y - a.y) * t0 + ny },
        q = { x: a.x + (b.x - a.x) * t1 + nx, y: a.y + (b.y - a.y) * t1 + ny };
      // Wound so the front face looks out: left of the edge as written when `area` < 0.
      const [l, r] = area > 0 ? [q, p] : [p, q];
      for (let f = 0; f < storeys; f++) {
        const lo = from + f * storeyM,
          hi = lo + storeyM - 0.35;
        positions.push(
          l.x,
          lo,
          l.y,
          r.x,
          lo,
          r.y,
          r.x,
          hi,
          r.y,
          l.x,
          lo,
          l.y,
          r.x,
          hi,
          r.y,
          l.x,
          hi,
          l.y,
        );
      }
    }
  }
}

export class Apron3D {
  readonly group = new Group();
  readonly states: JetBridgeStates;
  private readonly boxes: InstancedMesh;
  private readonly rounds: InstancedMesh;
  private readonly displays: InstancedMesh | null;
  private readonly glazing: Mesh<BufferGeometry, MeshLambertMaterial> | null;
  private readonly transform = new Object3D();
  private readonly color = new Color();
  private readonly bridges: readonly JetBridge[];
  private readonly drawn: (BridgePose | null)[];
  private timeS = 0;
  private renderedS = NaN;
  private readonly elevationM: number;

  constructor(
    airport: Airport,
    graph: AirsideGraph,
    context: City['context'],
    elevationM: number,
    groundAt: (x: number, y: number) => number,
    /** TASK-586: `bridges: false` leaves the jet bridges out (the boards stay where the bridges
     * would be): the tiled view's airport layer, whose bridges the airport replay draws. */
    options: { bridges?: boolean } = {},
  ) {
    const glazing = terminalGlazing(airport, context, groundAt);
    this.elevationM = elevationM;
    this.group.name = 'apron';
    this.group.matrixAutoUpdate = false;
    const layout = apronLayout(airport, graph, context);
    const { masts, boards } = layout;
    const bridges = options.bridges === false ? [] : layout.bridges;
    this.bridges = bridges;
    this.drawn = bridges.map(() => null);
    this.states = new JetBridgeStates(bridges);
    const fixed = bridges.map(bridgeFixedParts);
    const links = fixed.flatMap((f) => f.links);
    const posts = fixed.flatMap((f) => f.posts);
    const box = new BoxGeometry(1, 1, 1);
    const round = new CylinderGeometry(1, 1, 1, 14);
    this.boxes = new InstancedMesh(
      box,
      new MeshLambertMaterial(),
      bridges.length * BRIDGE_BOXES + links.length + masts.length + boards.length,
    );
    this.boxes.instanceMatrix.setUsage(DynamicDrawUsage);
    this.rounds = new InstancedMesh(
      round,
      new MeshLambertMaterial(),
      bridges.length * 2 + posts.length + masts.length,
    );
    for (const mesh of [this.boxes, this.rounds]) {
      mesh.name = mesh === this.boxes ? 'apron-boxes' : 'apron-rounds';
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
    // Static parts: rotundas, link posts, masts with their lamp heads, boards.
    const e = elevationM;
    let r = 0;
    const put = (mesh: InstancedMesh, index: number, part: BridgePart) => {
      this.place(mesh, index, part.x, e + part.y, part.z, part.sx, part.sy, part.sz, part.yaw);
      this.paint(mesh, index, part.color);
    };
    for (const f of fixed) for (const part of f.rounds) put(this.rounds, r++, part);
    for (const part of posts) put(this.rounds, r++, part);
    let b = bridges.length * BRIDGE_BOXES;
    for (const part of links) put(this.boxes, b++, part);
    for (const mast of masts) {
      const top = mast.heightM - 0.4;
      this.place(this.rounds, r++, mast.pos.x, e + top / 2, mast.pos.y, 0.3, top, 0.3, 0);
      this.paint(this.rounds, r - 1, colors.mast);
      this.place(this.boxes, b++, mast.pos.x, e + top + 0.3, mast.pos.y, 0.9, 0.7, 2.6, 0);
      this.paint(this.boxes, b - 1, colors.lamp);
    }
    for (const board of boards) {
      const yaw = -board.facing;
      this.place(this.boxes, b++, board.pos.x, e + board.heightM, board.pos.y, 0.35, 1.3, 1.9, yaw);
      this.paint(this.boxes, b - 1, colors.board);
    }
    // Stand guidance displays: amber text panels, bright after dark.
    if (boards.length) {
      const material = new MeshLambertMaterial({ color: 0x1b1e22, emissive: 0xffb428 });
      material.userData.lit = true;
      this.displays = new InstancedMesh(box, material, boards.length);
      this.displays.name = 'apron-displays';
      this.displays.matrixAutoUpdate = false;
      this.displays.frustumCulled = false;
      for (const [i, board] of boards.entries()) {
        const fx = Math.cos(board.facing),
          fy = Math.sin(board.facing);
        this.place(
          this.displays,
          i,
          board.pos.x + fx * 0.19,
          e + board.heightM,
          board.pos.y + fy * 0.19,
          0.04,
          1.0,
          1.6,
          -board.facing,
        );
      }
      this.group.add(this.displays);
    } else this.displays = null;
    this.glazing = glazing
      ? new Mesh(glazing, new MeshLambertMaterial({ color: 0x7f97a7, emissive: 0xffe2b0 }))
      : null;
    if (this.glazing) {
      this.glazing.name = 'terminal-glazing';
      this.glazing.matrixAutoUpdate = false;
      this.group.add(this.glazing);
    }
    this.setLight(0);
  }

  private place(
    mesh: InstancedMesh,
    index: number,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    yaw: number,
    pitch = 0,
  ) {
    const { transform } = this;
    transform.position.set(x, y, z);
    transform.rotation.set(0, yaw, pitch, 'YXZ');
    transform.scale.set(sx, sy, sz);
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
  }

  private paint(mesh: InstancedMesh, index: number, hex: number) {
    mesh.setColorAt(index, this.color.setHex(hex));
  }

  /** Bridge parts for a cab pose (`bridgeMovingParts`). */
  private placeBridge(i: number, bridge: JetBridge, pose: BridgePose) {
    const e = this.elevationM;
    for (const [k, part] of bridgeMovingParts(bridge, pose).entries()) {
      const index = i * BRIDGE_BOXES + k;
      this.place(
        this.boxes,
        index,
        part.x,
        e + part.y,
        part.z,
        part.sx,
        part.sy,
        part.sz,
        part.yaw,
        part.pitch,
      );
      this.paint(this.boxes, index, part.color);
    }
  }

  /** The aircraft snapshot at `timeS`: which bridges dock and which retract. */
  update(poses: readonly AircraftPose[], timeS: number) {
    this.states.update(poses, timeS);
    this.timeS = timeS;
    this.renderedS = NaN;
  }

  /** Places the bridges `ageS` simulated seconds after the snapshot; true if any moved. */
  animate(ageS: number) {
    const t = this.timeS + ageS;
    if (t === this.renderedS) return false;
    this.renderedS = t;
    let moved = false;
    for (const [i, bridge] of this.bridges.entries()) {
      const pose = this.states.poseAt(i, t);
      const last = this.drawn[i];
      if (
        last &&
        last.cab.x === pose.cab.x &&
        last.cab.y === pose.cab.y &&
        last.floorM === pose.floorM
      )
        continue;
      this.drawn[i] = pose;
      this.placeBridge(i, bridge, pose);
      moved = true;
    }
    if (moved) {
      this.boxes.instanceMatrix.needsUpdate = true;
      if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
    }
    return moved;
  }

  private get drawnS() {
    return Number.isNaN(this.renderedS) ? this.timeS : this.renderedS;
  }

  /** Whether a bridge is between parked and docked, so the scene keeps drawing frames. */
  get moving() {
    return this.states.moving(this.drawnS);
  }

  setLight(on: number) {
    if (this.displays)
      (this.displays.material as MeshLambertMaterial).emissiveIntensity = 0.55 + 0.45 * on;
    if (this.glazing) this.glazing.material.emissiveIntensity = 0.42 * on;
  }

  counts() {
    return {
      ...this.states.counts(this.drawnS),
      links: this.bridges.filter((b) => b.link).length,
      glazing: Boolean(this.glazing),
      displays: this.displays?.count ?? 0,
    };
  }
}

function linkPosts(from: Vec2, to: Vec2) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const count = Math.max(1, Math.floor(length / POST_SPACING_M));
  return Array.from({ length: count }, (_, i) => {
    const t = (i + 0.5) / count;
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  });
}

/** One box or cylinder of a jet bridge (a unit box or cylinder scaled): its centre (`y` up, above
 * the apron the bridge stands on; `x` and `z` the map's x and y), size, yaw and pitch, colour. */
export interface BridgePart {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  pitch: number;
  color: number;
}

const part = (
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  yaw: number,
  color: number,
  pitch = 0,
): BridgePart => ({ x, y, z, sx, sy, sz, yaw, pitch, color });

/** A bridge's fixed parts: the rotunda's drive column and drum (cylinders), the fixed link's
 * spans (boxes) and its posts (cylinders). TASK-586: shared with the tiled view's airport replay. */
export function bridgeFixedParts(bridge: Pick<JetBridge, 'rotunda' | 'link'>) {
  const { x, y } = bridge.rotunda;
  const radius = bridgeSize.rotundaRadiusM;
  const rounds = [
    part(x, bridgeSize.floorM / 2, y, 1, bridgeSize.floorM, 1, 0, colors.drive),
    part(
      x,
      bridgeSize.floorM + DRUM_HEIGHT_M / 2,
      y,
      radius,
      DRUM_HEIGHT_M,
      radius,
      0,
      colors.rotunda,
    ),
  ];
  const link = bridge.link;
  const spans = link ? link.slice(1).map((to, i) => [link[i]!, to] as const) : [];
  const links = spans.map(([from, to]) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    return part(
      from.x + dx / 2,
      bridgeSize.floorM + 1.55,
      from.y + dy / 2,
      Math.hypot(dx, dy),
      3.1,
      3.0,
      -Math.atan2(dy, dx),
      colors.link,
    );
  });
  const posts = spans
    .flatMap(([from, to]) => linkPosts(from, to))
    .map((p) =>
      part(p.x, bridgeSize.floorM / 2, p.y, 0.35, bridgeSize.floorM, 0.35, 0, colors.drive),
    );
  return { rounds, links, posts };
}

/** Boxes a bridge's moving parts take (`bridgeMovingParts`). */
export const BRIDGE_MOVING_BOXES = BRIDGE_BOXES;

/** A bridge's moving parts for a cab pose: three tunnels from the rotunda to the cab, the cab and
 * its bellows, and the drive column under the last tunnel (two legs and the bogie); heights above
 * the apron under the rotunda, the cab's floor at `pose.floorM`. */
export function bridgeMovingParts(
  bridge: Pick<JetBridge, 'rotunda' | 'segmentM'>,
  pose: BridgePose,
): BridgePart[] {
  const back = cabBack(pose);
  const dx = back.x - bridge.rotunda.x,
    dy = back.y - bridge.rotunda.y;
  const span = Math.hypot(dx, dy);
  const ux = dx / span,
    uy = dy / span;
  const length = span - bridgeSize.rotundaRadiusM;
  const start = {
    x: bridge.rotunda.x + ux * bridgeSize.rotundaRadiusM,
    y: bridge.rotunda.y + uy * bridgeSize.rotundaRadiusM,
  };
  const low = bridgeSize.floorM,
    high = pose.floorM;
  const slope = Math.atan2(high - low, length);
  const yaw = -Math.atan2(uy, ux);
  const segment = Math.min(bridge.segmentM, length);
  const floorAt = (along: number) => low + ((high - low) * along) / length;
  const parts: BridgePart[] = [];
  for (let k = 0; k < 3; k++) {
    const middle = (k * (length - segment)) / 2 + segment / 2;
    const { width, height } = tunnel[k]!;
    parts.push(
      part(
        start.x + ux * middle,
        floorAt(middle) + height / 2,
        start.y + uy * middle,
        segment / Math.cos(slope),
        height,
        width,
        yaw,
        colors.tunnel[k]!,
        slope,
      ),
    );
  }
  const fx = Math.cos(pose.facing),
    fy = Math.sin(pose.facing);
  const depth = bridgeSize.cabDepthM;
  parts.push(
    part(
      pose.cab.x - fx * 0.25,
      high + CAB_HEIGHT_M / 2,
      pose.cab.y - fy * 0.25,
      depth - 0.5,
      CAB_HEIGHT_M,
      bridgeSize.cabWidthM,
      -pose.facing,
      colors.cab,
    ),
    part(
      pose.cab.x + fx * (depth / 2 - 0.25),
      high + 1.4,
      pose.cab.y + fy * (depth / 2 - 0.25),
      0.5,
      2.7,
      3.3,
      -pose.facing,
      colors.bellows,
    ),
  );
  // The drive column three quarters along the outer tunnel, on two legs.
  const along = length - segment / 4;
  const at = { x: start.x + ux * along, y: start.y + uy * along };
  const legHeight = floorAt(along);
  for (const side of [-1.1, 1.1])
    parts.push(
      part(
        at.x - uy * side,
        legHeight / 2,
        at.y + ux * side,
        0.35,
        legHeight,
        0.35,
        yaw,
        colors.drive,
      ),
    );
  parts.push(part(at.x, 0.45, at.y, 1.5, 0.9, 3.0, yaw, colors.bellows));
  return parts;
}
