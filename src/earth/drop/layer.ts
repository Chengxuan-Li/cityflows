/** Draws the dropped model inside the map, as page/town-layer.ts draws the town: in the map's own GL
 * context and depth, so that houses hide it and it hides houses. */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import {
  Box3,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Scene,
  Texture,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import { skyLight, SUN, sunLight } from '../page/light';
import { cameraOf } from '../page/town-layer';
import { standingMatrix, type Standing } from './standing';

const EARTH_M = 2 * Math.PI * 6378137;
const RAD = Math.PI / 180;

export class ModelLayer implements CustomLayerInterface {
  readonly id = 'dropped-model';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;
  private map?: GlMap;
  private renderer?: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera();
  private model?: { root: Object3D; box: Box3 };
  private at = { lng: 0, lat: 0 };

  constructor() {
    const sun = sunLight();
    sun.position.copy(SUN);
    this.scene.add(skyLight(), sun);
    this.camera.matrixAutoUpdate = false;
  }

  onAdd(map: GlMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
  }

  onRemove() {
    this.clear();
    this.renderer?.dispose();
  }

  /** Shows a model in the place of the one before; gives its size in its own units. */
  show(root: Object3D) {
    this.clear();
    const box = new Box3().setFromObject(root);
    let triangles = 0;
    root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const { index, attributes } = (node as Mesh).geometry;
      triangles += Math.floor((index?.count ?? attributes.position?.count ?? 0) / 3);
    });
    if (box.isEmpty() || !triangles) throw new Error('There is no surface in this file.');
    root.matrixAutoUpdate = false;
    this.model = { root, box };
    this.scene.add(root);
    return { extent: box.getSize(new Vector3()), triangles };
  }

  /** The place on the ground that the model stands about. */
  moveTo({ lng, lat }: { lng: number; lat: number }) {
    this.at = { lng, lat };
    this.map?.triggerRepaint();
  }

  stand(standing: Standing) {
    if (!this.model) return;
    const { root, box } = this.model;
    root.matrix.copy(standingMatrix(box, standing));
    root.matrixWorldNeedsUpdate = true;
    this.map?.triggerRepaint();
  }

  clear() {
    if (!this.model) return;
    const { root } = this.model;
    this.scene.remove(root);
    root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const { geometry, material } = node as Mesh;
      geometry.dispose();
      for (const one of [material].flat()) {
        for (const value of Object.values(one)) if (value instanceof Texture) value.dispose();
        one.dispose();
      }
    });
    this.model = undefined;
    this.map?.triggerRepaint();
  }

  render(
    _gl: WebGL2RenderingContext | WebGLRenderingContext,
    { defaultProjectionData }: CustomRenderMethodInput,
  ) {
    const { map, renderer, camera } = this;
    if (!map || !renderer || !this.model || defaultProjectionData.projectionTransition > 0) return;
    // The map: x east, y south, z up, the world 1 across. The scene: metres about the place.
    const { lng, lat } = this.at;
    const unit = 1 / (EARTH_M * Math.cos(lat * RAD));
    const x = (lng + 180) / 360;
    const y = 0.5 - Math.asinh(Math.tan(lat * RAD)) / (2 * Math.PI);
    const toMap = new Matrix4().set(unit, 0, 0, x, 0, 0, unit, y, 0, unit, 0, 0, 0, 0, 0, 1);
    const whole = new Matrix4()
      .fromArray(defaultProjectionData.mainMatrix as unknown as number[])
      .multiply(toMap);
    // Over terrain the place is as high as its ground, on the scale of the middle of the view.
    const high = map.queryTerrainElevation(this.at);
    if (high) {
      const scale = Math.cos(lat * RAD) / Math.cos(map.getCenter().lat * RAD);
      whole.multiply(new Matrix4().makeTranslation(0, high * scale, 0));
    }
    const { world, projection } = cameraOf(whole, new Vector3());
    camera.matrix.copy(world);
    camera.matrixWorldNeedsUpdate = true;
    camera.projectionMatrix.copy(projection);
    camera.projectionMatrixInverse.copy(projection).invert();
    const { width, height } = map.getCanvas();
    renderer.resetState();
    renderer.setViewport(0, 0, width, height);
    renderer.render(this.scene, camera);
    renderer.resetState();
  }
}
