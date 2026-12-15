import {
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  MeshLambertMaterial,
  Matrix4,
  Object3D,
} from 'three';
import type { CompiledCity } from '../network';
import type { Focus } from '../render/focus';
import { occupiedSpaces, parkedColour } from '../render/parked-cars';
import { style } from '../render/style';
import type { ParkedCarsSnapshot } from '../render/types';
import { vehicleClasses } from '../schema/city';
import { heightAt, roadStation, terrainVehicleOffset, type cityHeights } from './heights';
import { VehicleDetailBatches, type VehicleDetailView } from './vehicle-detail';
import {
  vehicleModelHeights,
  vehicleModelIndex,
  type VehicleModelSet,
  type VehicleRegion,
} from './vehicle-models';

export class ParkedCars3D {
  readonly mesh: InstancedMesh<BoxGeometry, MeshLambertMaterial>;
  readonly group = new Group();
  private readonly detail: VehicleDetailBatches;
  private readonly matrix = new Matrix4();
  private detailDirty = true;
  private snapshot: ParkedCarsSnapshot | null = null;
  private spaces: number[] = [];
  private readonly transform = new Object3D();
  private readonly color = new Color();
  private byClass = false;
  private zoom = 1;

  /** TASK-523: on a place built round the camera (render/focus.ts), the cars in its focus only,
   * and no dots: from afar, a whole region's parked cars drew as coloured specks and strips. */
  constructor(
    private readonly city: CompiledCity,
    private readonly heights: ReturnType<typeof cityHeights>,
    models: VehicleModelSet,
    private readonly region: VehicleRegion = 'eu',
    private focus?: Focus,
  ) {
    this.mesh = new InstancedMesh(
      new BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new MeshLambertMaterial(),
      city.parkingSpaces?.length ?? 0,
    );
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    // Static parked stock does not enter the moving-car shadow pass.
    this.mesh.receiveShadow = true;
    this.detail = new VehicleDetailBatches(this.mesh, models, true, {
      value: city.drivingSide === 'left' ? -1 : 1,
    });
    this.group.add(this.mesh, this.detail.group);
  }

  get count() {
    return this.spaces.length;
  }
  spaceAt(instance: number) {
    return this.spaces[instance]!;
  }
  instanceOf(space: number) {
    return this.spaces.indexOf(space);
  }

  setSnapshot(snapshot: ParkedCarsSnapshot | null) {
    this.snapshot = snapshot;
    const spaces = this.city.parkingSpaces ?? [];
    const focus = this.focus;
    this.spaces = occupiedSpaces(snapshot, spaces.length);
    if (focus)
      this.spaces = this.spaces.filter((index) => {
        const { x, y } = spaces[index]!.position;
        return x >= focus.minX && x <= focus.maxX && y >= focus.minY && y <= focus.maxY;
      });
    if (snapshot)
      this.detail.reserve(this.spaces.length, (i) => this.modelAt(snapshot, this.spaces[i]!));
    this.update();
  }

  setFocus(focus: Focus) {
    this.focus = focus;
    this.setSnapshot(this.snapshot);
  }

  private modelAt(snapshot: ParkedCarsSnapshot, space: number) {
    return vehicleModelIndex(snapshot.vclass[space]!, snapshot.id[space] || space, this.region);
  }

  setStyle(zoom: number, byClass: boolean) {
    if (
      this.byClass === byClass &&
      (this.zoom === zoom || (this.zoom >= style.detailZoom && zoom >= style.detailZoom))
    ) {
      this.zoom = zoom;
      return;
    }
    this.zoom = zoom;
    this.byClass = byClass;
    this.update();
  }

  private update() {
    this.detailDirty = true;
    const dots = this.zoom < style.detailZoom;
    this.mesh.count = this.focus && dots ? 0 : this.spaces.length;
    if (!this.snapshot || !this.mesh.count) return;
    for (const [instance, index] of this.spaces.entries()) {
      const space = this.city.parkingSpaces![index]!;
      const road = this.city.roads[this.city.lanes[space.lane]!.road]!;
      const z =
        heightAt(this.heights.roads[road.idx]!, roadStation(road, space.position)) +
        terrainVehicleOffset(this.city, this.heights, space.lane, space.position);
      this.transform.position.set(space.position.x, z + 0.015, space.position.y);
      this.transform.rotation.set(0, -space.heading, 0);
      const dimensions = style.vehicleClasses[vehicleClasses[this.snapshot.vclass[index]!]!];
      const dot = dots;
      const diameter = (2 * style.vehicleDotRadiusPx) / this.zoom;
      this.transform.scale.set(
        dot ? diameter : dimensions.lengthM,
        dot ? 0.2 : vehicleModelHeights[this.modelAt(this.snapshot, index)]!,
        dot ? diameter : dimensions.widthM,
      );
      this.transform.updateMatrix();
      this.mesh.setMatrixAt(instance, this.transform.matrix);
      this.color.setHex(parkedColour(this.snapshot, index, this.byClass));
      this.mesh.setColorAt(instance, this.color);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  setDetail(view: VehicleDetailView, viewChanged: boolean) {
    this.mesh.visible = !view.active;
    this.detail.group.visible = view.active;
    if (!view.active || (!this.detailDirty && !viewChanged)) return;
    this.detailDirty = false;
    this.detail.clear();
    const snapshot = this.snapshot;
    if (snapshot)
      for (let i = 0; i < this.spaces.length; i++) {
        this.mesh.getMatrixAt(i, this.matrix);
        this.detail.append(
          view,
          i,
          this.matrix,
          this.modelAt(snapshot, this.spaces[i]!),
          this.mesh.instanceColor!,
        );
      }
    this.detail.flush();
  }

  destroy() {
    this.group.removeFromParent();
    this.detail.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
