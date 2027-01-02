/** The models of the place files on the page: each file is read once, checked against what its entry says
 * of it, and made ready to stand in either view. One that fails is told of once, and its building stays as
 * it is generated. */
import {
  BufferAttribute,
  Color,
  DoubleSide,
  FrontSide,
  Mesh,
  MeshLambertMaterial,
  type BufferGeometry,
  type Material,
  type MeshStandardMaterial,
  type Object3D,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { modelMatrix, MODEL_BYTES, wrongWith } from './model';
import type { Model } from './types';

/** A part of a model: metres about the middle of its building's box, x east, y up from the ground, z
 * south. */
export interface ModelPart {
  geometry: BufferGeometry;
  material: MeshLambertMaterial;
}
/** A model that a tile or a piece has in place of a building. */
export interface ModelMark {
  /** The id of its entry. */
  entry: string;
  /** The building. */
  ref: string;
  model: Model;
  /** The middle of the building's box, in the frame of the tile or the piece. */
  x: number;
  y: number;
  /** How high it stands there, where the ground has heights. */
  groundM?: number;
  /** What is under it on a slope: corners of triangles in that frame, height in the middle. */
  plinth?: Float32Array;
}

/** So long a file may take, ms: then the building stays. */
const PATIENCE_MS = 20_000;

/** The parts of a glTF scene for the page's light: all that has one colour as one mesh, and a mesh for each
 * part with a picture. */
export function partsOf(root: Object3D, model: Partial<Model>): ModelPart[] {
  const stand = modelMatrix(model);
  root.updateMatrixWorld(true);
  const plain: BufferGeometry[] = [];
  const parts: ModelPart[] = [];
  let sided = true;
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const { geometry: given, material, matrixWorld } = node as Mesh<BufferGeometry, Material>;
    const { color, map, opacity, alphaTest, side, vertexColors } = material as MeshStandardMaterial;
    // Every corner by itself: only so do all parts fit together.
    const geometry = given.index ? given.toNonIndexed() : given.clone();
    const keep = new Set(['position', 'normal', ...(map ? ['uv'] : [])]);
    const corners = vertexColors ? geometry.getAttribute('color') : undefined;
    for (const name of Object.keys(geometry.attributes))
      if (!keep.has(name)) geometry.deleteAttribute(name);
    const whole = stand.clone().multiply(matrixWorld);
    geometry.applyMatrix4(whole);
    // A mirrored part has its triangles the other way round.
    if (whole.determinant() < 0) turned(geometry);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    if (map || (opacity < 1 && material.transparent)) {
      const look = { side, alphaTest, opacity, transparent: material.transparent };
      parts.push({
        geometry,
        material: new MeshLambertMaterial({ ...look, color, ...(map && { map }) }),
      });
      return;
    }
    const tone = color ?? new Color(1, 1, 1);
    const count = geometry.getAttribute('position').count;
    const colours = new Float32Array(3 * count);
    for (let i = 0; i < count; i++) {
      colours[3 * i] = tone.r * (corners?.getX(i) ?? 1);
      colours[3 * i + 1] = tone.g * (corners?.getY(i) ?? 1);
      colours[3 * i + 2] = tone.b * (corners?.getZ(i) ?? 1);
    }
    geometry.setAttribute('color', new BufferAttribute(colours, 3));
    sided &&= side === FrontSide;
    plain.push(geometry);
  });
  if (plain.length) {
    const geometry = mergeGeometries(plain.map(floats))!;
    const side = sided ? FrontSide : DoubleSide;
    parts.unshift({ geometry, material: new MeshLambertMaterial({ vertexColors: true, side }) });
  }
  return parts;
}
/** Numbers of one kind, for meshes that are to be one. */
function floats(geometry: BufferGeometry) {
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (attribute.array instanceof Float32Array && !('isInterleavedBufferAttribute' in attribute))
      continue;
    const array = new Float32Array(attribute.count * 3);
    for (let i = 0; i < attribute.count; i++)
      array.set([attribute.getX(i), attribute.getY(i), attribute.getZ(i)], 3 * i);
    geometry.setAttribute(name, new BufferAttribute(array, 3));
  }
  return geometry;
}
function turned(geometry: BufferGeometry) {
  for (const attribute of Object.values(geometry.attributes))
    for (let i = 0; i < attribute.count; i += 3)
      for (let k = 0; k < attribute.itemSize; k++) {
        const one = attribute.getComponent(i, k);
        attribute.setComponent(i, k, attribute.getComponent(i + 2, k));
        attribute.setComponent(i + 2, k, one);
      }
}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** What the models cost: for the page's own numbers. */
export interface ModelsReport {
  drawn: number;
  failed: string[];
  /** Of the files. */
  bytes: number;
  triangles: number;
  /** From the question to the answer, the longest; and what the reading held the page for in all. */
  ms: { longest: number; held: number };
}

export class Models {
  private readonly asked = new Map<string, Promise<ModelPart[] | undefined>>();
  private readonly there = new Map<string, ModelPart[]>();
  private readonly cost: ModelsReport = {
    ...{ drawn: 0, failed: [], bytes: 0, triangles: 0 },
    ms: { longest: 0, held: 0 },
  };

  constructor(
    /** The address of a model that lies beside the place files. */
    private readonly urlOf: (file: string) => string | undefined,
  ) {}

  /** A model that is there. */
  get = (model: Model) => this.there.get(JSON.stringify(model));

  /** The same once it is there; undefined where it cannot be had. Never rejects. */
  load(model: Model): Promise<ModelPart[] | undefined> {
    const key = JSON.stringify(model);
    const known = this.asked.get(key);
    if (known) return known;
    const made = this.read(model).then(
      (parts) => {
        this.there.set(key, parts);
        this.cost.drawn++;
        return parts;
      },
      (error: unknown) => {
        console.warn('model', model.file, error);
        this.cost.failed.push(`${model.file}: ${String(error)}`);
        return undefined;
      },
    );
    this.asked.set(key, made);
    return made;
  }

  report = (): ModelsReport => structuredClone(this.cost);

  private async read(model: Model) {
    const start = performance.now();
    const url = this.urlOf(model.file);
    if (!url) throw new Error('there is no such file beside the place files');
    const answer = await fetch(url, { signal: AbortSignal.timeout(PATIENCE_MS) });
    if (!answer.ok) throw new Error(`the server says ${answer.status}`);
    if (Number(answer.headers.get('content-length')) > MODEL_BYTES)
      throw new Error('it is too large');
    const bytes = await answer.arrayBuffer();
    // Of a page without https the browser has no such sum: the file is the page's own all the same.
    const sum = globalThis.crypto?.subtle && hex(await crypto.subtle.digest('SHA-256', bytes));
    const wrong = wrongWith(model, bytes, sum || model.sha256);
    if (wrong) throw new Error(wrong);
    const { readModel } = await import('../drop/read');
    const before = performance.now();
    const file = { name: model.file, size: bytes.byteLength, arrayBuffer: async () => bytes };
    const parts = partsOf(await readModel(file), model);
    if (!parts.length) throw new Error('there is no surface in it');
    const now = performance.now();
    const { cost } = this;
    cost.bytes += bytes.byteLength;
    cost.triangles += parts.reduce((n, { geometry }) => n + trianglesOf(geometry), 0);
    cost.ms.held += Math.round(now - before);
    cost.ms.longest = Math.max(cost.ms.longest, Math.round(now - start));
    return parts;
  }
}
const trianglesOf = (geometry: BufferGeometry) => geometry.getAttribute('position').count / 3;
