import {
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  RingGeometry,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { parkingColor, parkingRadiusM } from '../render/parking';
import { style } from '../render/style';

export class Parking3D {
  readonly group = new Group();
  private readonly mesh: InstancedMesh;
  private readonly ring = new Mesh(
    new RingGeometry(1, 1.15, 32).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({ color: style.selection, depthTest: false, depthWrite: false }),
  );
  private lastZoom = NaN;
  private lastSelected: number | null = null;
  /** TASK-523: the markers' radius as last laid out, and each facility's height, read once. */
  private lastRadius = NaN;
  private heights: Float64Array | undefined;
  /** TASK-523 (street): each facility's count as last coloured (NaN: none yet); a snapshot
   * recolours only the facilities whose count changed. */
  private coloured: Float64Array;

  constructor(
    private readonly city: CompiledCity,
    private readonly heightAt: (p: Vec2) => number,
  ) {
    this.mesh = new InstancedMesh(
      new BoxGeometry(2, 0.08, 2),
      new MeshBasicMaterial({ depthTest: false, depthWrite: false }),
      city.parking.length,
    );
    this.coloured = new Float64Array(city.parking.length).fill(NaN);
    this.mesh.renderOrder = 8;
    this.ring.renderOrder = 9;
    // TASK-163: map overlays keep their colours after dark.
    (this.mesh.material as MeshBasicMaterial).userData.lit = this.ring.material.userData.lit = true;
    this.ring.visible = false;
    this.group.add(this.mesh, this.ring);
    this.setCounts(null);
    this.update(1, null);
  }

  setCounts(counts: ArrayLike<number> | null) {
    const color = new Color();
    let changed = false;
    for (const facility of this.city.parking) {
      const count = counts?.[facility.idx] ?? 0;
      if (count === this.coloured[facility.idx]) continue;
      this.coloured[facility.idx] = count;
      this.mesh.setColorAt(facility.idx, color.setHex(parkingColor(count, facility.capacity)));
      changed = true;
    }
    if (changed && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(zoom: number, selected: number | null) {
    if (zoom === this.lastZoom && selected === this.lastSelected) return;
    this.lastZoom = zoom;
    this.lastSelected = selected;
    const radius = Math.max(parkingRadiusM, 7 / zoom);
    // TASK-523: zoom changes all the while the 3D camera moves; the markers are laid out (every
    // facility of a region, and uploaded whole) only when their radius does.
    if (radius !== this.lastRadius) {
      this.lastRadius = radius;
      let heights = this.heights;
      if (!heights) {
        heights = this.heights = new Float64Array(this.mesh.count);
        for (const facility of this.city.parking)
          heights[facility.idx] = this.heightAt(facility.centroid) + 1;
      }
      const transform = new Object3D();
      for (const facility of this.city.parking) {
        const p = facility.centroid;
        transform.position.set(p.x, heights[facility.idx]!, p.y);
        transform.scale.set(radius, 1, radius);
        transform.updateMatrix();
        this.mesh.setMatrixAt(facility.idx, transform.matrix);
      }
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.computeBoundingSphere();
    }
    const facility = selected === null ? undefined : this.city.parking[selected];
    this.ring.visible = Boolean(facility);
    if (facility) {
      const p = facility.centroid;
      this.ring.position.set(p.x, this.heightAt(p) + 1.1, p.y);
      this.ring.scale.setScalar(radius + 2 / zoom);
    }
  }
}
