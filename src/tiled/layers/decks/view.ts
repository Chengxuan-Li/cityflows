import { DataTexture, LinearFilter, RedFormat, UnsignedByteType } from 'three';
import { profileHeightAt, type RoadProfile } from '../../../network/heights';
import type { LayerTile, LayerView, LayerViewModule } from '../types';
import type { DensityBlock } from './build';

/**
 * Tiled region, phase D: the views of the look's data layers (build.ts). They draw nothing: a
 * tile's data joins what the view keeps as it is decoded, and stays (it never changes, and is
 * small: the raised roads' profiles, a byte a texel of the density grid), so `objects` returns
 * none. The 3D view (view3d.ts) reads them: the cars' height on a road, the density texture for
 * the model city's lawns.
 */

export interface RoadHeightsView extends LayerView {
  /** The height of road `road`'s surface at `share` of its length (0 where it is not raised or
   * its tile is not in). */
  heightAt(road: number, share: number): number;
  /** Whether road `road` is a raised road whose tile is in. */
  has(road: number): boolean;
  /** Raised roads known. */
  readonly roads: number;
}

export interface DensityView extends LayerView {
  /** The density grid as a texture and its rect (`StylePass.setDensity`), once a tile is in. */
  readonly texture: DataTexture | null;
  readonly rect: [number, number, number, number];
}

/** A raised road's profile: the grade's, or its bridge's samples (render3d/heights.ts). */
interface Profile extends RoadProfile {
  lift?: Float32Array;
}

/** render3d/heights.ts `heightAt` on flat ground (the region has no terrain): `gradeAt`, the lift
 * profile where it has one (its samples evenly from 0 to the length), else the grade profile. */
export function profileAt(road: Profile, s: number) {
  const lift = road.lift;
  if (!lift) return profileHeightAt(road, s);
  const x = (Math.max(0, Math.min(road.lengthM, s)) / road.lengthM) * (lift.length - 1);
  const i = Math.min(lift.length - 2, Math.floor(x));
  return lift[i]! + (lift[i + 1]! - lift[i]!) * (x - i);
}

const roadHeights: LayerViewModule = {
  name: 'road-heights',
  grid: 'ground',
  create(): RoadHeightsView {
    const profiles = new Map<number, Profile>();
    return {
      objects(tile: LayerTile) {
        const roads = tile.instances.roads;
        if (!roads) return [];
        const id = roads.id!.array,
          profile = roads.profile!.array,
          lift = roads.lift!.array;
        const samples = tile.instances.lift?.h?.array;
        for (let k = 0; k < id.length; k++) {
          const p = (i: number) => profile[6 * k + i]!;
          const height: Profile = {
            lengthM: p(0),
            deckM: p(1),
            fromM: p(2),
            toM: p(3),
            fromSlope: p(4),
            toSlope: p(5),
          };
          const count = lift[2 * k + 1]!;
          if (count && samples) {
            const start = lift[2 * k]!;
            height.lift = (samples as Float32Array).slice(start, start + count);
          }
          profiles.set(id[k]!, height);
        }
        return [];
      },
      has: (road) => profiles.has(road),
      heightAt(road, share) {
        const height = profiles.get(road);
        return height ? profileAt(height, share * height.lengthM) : 0;
      },
      get roads() {
        return profiles.size;
      },
    };
  },
};

/** The texture is uploaded again at most this often while tiles come in, ms. */
const UPLOAD_EVERY_MS = 300;

const builtDensity: LayerViewModule = {
  name: 'built-density',
  grid: 'ground',
  create(): DensityView {
    let texture: DataTexture | null = null;
    let data: Uint8Array | null = null;
    let rect: [number, number, number, number] = [0, 0, 0, 0];
    let dirty = false;
    let uploaded = -Infinity;
    return {
      objects(tile: LayerTile) {
        const block = tile.extra as DensityBlock | undefined;
        const v = tile.instances.texels?.v?.array;
        if (!block || !v) return [];
        if (!texture || texture.image.width !== block.w || texture.image.height !== block.h) {
          texture?.dispose();
          data = new Uint8Array(block.w * block.h);
          // As builtDensity makes it.
          texture = new DataTexture(data, block.w, block.h, RedFormat, UnsignedByteType);
          texture.magFilter = texture.minFilter = LinearFilter;
          texture.unpackAlignment = 1;
          rect = block.rect;
        }
        for (let j = 0; j < block.bh; j++)
          data!.set(
            v.subarray(j * block.bw, (j + 1) * block.bw),
            (block.j0 + j) * block.w + block.i0,
          );
        dirty = true;
        return [];
      },
      frame({ nowMs }) {
        if (!dirty || !texture || nowMs - uploaded < UPLOAD_EVERY_MS) return;
        dirty = false;
        uploaded = nowMs;
        texture.needsUpdate = true;
      },
      get texture() {
        return texture;
      },
      get rect() {
        return rect;
      },
      dispose() {
        texture?.dispose();
      },
    };
  },
};

/** Tiled region, phase D: the decks layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [roadHeights, builtDensity];
