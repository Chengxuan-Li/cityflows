/** The place files on the page: every tile is given its entries on its way to be built, a model stands in
 * the place of its building once it is there, and what was decided is kept for the building card. */
import type { ContextAreaFeature } from '../../schema/city';
import {
  frameOf,
  tileKey,
  type FetchTile,
  type Rules,
  type TileBuilt,
  type TileFeatures,
  type TileId,
} from '../contract';
import { unpack } from '../tiles/packed';
import { applyPlaces, modelsNear, touches, type Applied } from './apply';
import type { Standing } from './decide';
import type { PlaceFile } from './files';
import type { ModelMark, ModelPart, Models } from './models';
import { rulesByBuilding } from './ruled';
import type { Model, Place } from './types';

/** A building that an entry reaches. */
export interface PlacedBuilding {
  /** With what its entries gave it. */
  building: ContextAreaFeature;
  tile: TileFeatures;
  standing: Standing;
  /** Its model is what is drawn. */
  asModel: boolean;
  /** The rules it is drawn by, made from the tile's. */
  rules(rules: Rules): Rules;
}

/** A model that stands in a built tile, `building` being the place of its building in the tile's `ids`. */
export interface StandingModel {
  mark: ModelMark;
  building: number;
  parts: ModelPart[];
}
export type TileWithModels = TileBuilt & { models?: StandingModel[] };

/** A built tile with models in the place of their buildings: these are left out of its meshes. */
export function withModels(
  built: TileBuilt,
  marks: readonly ModelMark[],
  get: (model: Model) => ModelPart[] | undefined,
): TileWithModels {
  const models = marks.flatMap((mark): StandingModel[] => {
    const parts = get(mark.model),
      building = built.ids.indexOf(mark.ref);
    return parts && building >= 0 ? [{ mark, building, parts }] : [];
  });
  if (!models.length) return built;
  const gone = new Set(models.map(({ building }) => building));
  const meshes = built.meshes.map((mesh) => {
    const { owner, index } = mesh;
    if (!owner?.some((of) => gone.has(of))) return mesh;
    const stay = (_: number, i: number) => !gone.has(owner[Math.floor(i / 3)]!);
    return { ...mesh, index: index.filter(stay), owner: owner.filter((of) => !gone.has(of)) };
  });
  return { ...built, meshes, models };
}

export class PlacesOnPage {
  /** By tile, those alone that hold ground of a place. */
  private readonly applied = new Map<string, Applied>();

  constructor(
    private readonly files: readonly PlaceFile[],
    readonly models: Models,
  ) {}

  /** The places with ground in a square; their files are read once somebody comes near. */
  near(square: Pick<TileFeatures, 'frame'>): Promise<Place[]> | undefined {
    const near = this.files.filter((file) => touches(square, file));
    return near.length
      ? Promise.all(near.map((file) => file.load())).then((read) => read.filter((place) => !!place))
      : undefined;
  }

  /** The entries of the models in a square that are there, once each is or `patienceMs` are over. */
  async modelled(
    square: Pick<TileFeatures, 'frame'>,
    places: readonly Place[],
    patienceMs: number,
  ) {
    const models = modelsNear(square, places);
    const late = new Promise((resolve) => setTimeout(resolve, patienceMs));
    await Promise.race([late, Promise.all(models.map(({ edit }) => this.models.load(edit.model)))]);
    return models
      .filter(({ edit }) => this.models.get(edit.model))
      .map(({ history }) => history.id);
  }

  /** The same fetch, with the entries brought to what it gives. */
  on(fetchTile: FetchTile): FetchTile {
    return async (z, x, y, signal) => {
      const near = this.near({ frame: frameOf({ z, x, y }) });
      const [tile, places] = await Promise.all([fetchTile(z, x, y, signal), near]);
      if (!places?.length) return tile;
      const applied = applyPlaces(unpack(tile), places);
      const key = tileKey(tile.tile);
      // The quick first answer may come after the full one.
      if (!tile.partial || !this.applied.has(key)) this.applied.set(key, applied);
      if (applied.told.length) console.warn('places', key, applied.told);
      for (const { model } of applied.models) void this.models.load(model);
      return applied.tile;
    };
  }

  /** Has a town (page/town-layer.ts) draw a tile with its models. The buildings stand until all of them
   * are there or have failed: then the tile is given once more, if it is the one that stands still. */
  async add(
    town: { add(built: TileWithModels): void; remove(tile: TileId): void },
    built: TileBuilt,
  ) {
    const key = tileKey(built.tile);
    const marks = this.applied.get(key)?.models ?? [];
    const standing = this.standing.get(town) ?? new Map<string, TileBuilt>();
    this.standing.set(town, standing);
    standing.set(key, built);
    const get = (model: Model) => this.models.get(model);
    town.add(withModels(built, marks, get));
    if (marks.every(({ model }) => get(model))) return;
    await Promise.all(marks.map(({ model }) => this.models.load(model)));
    if (standing.get(key) === built && marks.some(({ model }) => get(model)))
      town.add(withModels(built, marks, get));
  }
  remove(town: { remove(tile: TileId): void }, tile: TileId) {
    this.standing.get(town)?.delete(tileKey(tile));
    town.remove(tile);
  }
  /** What each town was last given for each tile. */
  private readonly standing = new WeakMap<object, Map<string, TileBuilt>>();

  /** Undefined for a building without an entry. */
  of(id: TileId, ref: string): PlacedBuilding | undefined {
    const { tile, standings } = this.applied.get(tileKey(id)) ?? {};
    const standing = standings?.get(ref);
    const building = tile?.features.find((f) => f.kind === 'area' && f.ref === ref);
    if (!standing || building?.kind !== 'area') return undefined;
    const { model } = standing;
    return {
      building,
      tile: tile!,
      standing,
      asModel: !!model?.value && !!this.models.get(model.value),
      rules: (rules) => rulesByBuilding(tile!, rules)(ref),
    };
  }
}
