import { MeshBasicMaterial } from 'three';
import { buildingSeed } from '../../src/render/lighting';
import { balconyPlan } from '../../src/render3d/balconies';
import type { RoofSource } from '../../src/render3d/context';
import {
  finishOf,
  guessedRoofs,
  guessRoof,
  modelRoof,
  sawtoothOf,
} from '../../src/render3d/guessed-roofs';
import { Parts } from '../../src/render3d/roof-accessories';
import {
  roofFinish,
  sawtoothFinish,
  solarShare,
  type FinishName,
} from '../../src/render3d/roof-finish';
import { buildRoof, tagTopM } from '../../src/render3d/roofs';
import {
  largePlantOf,
  penthousePlanKey,
  roofPlanKey,
  rooftopProps,
  type ModelRoofInfo,
} from '../../src/render3d/rooftops';
import { mappedRoofShape, penthouseOf, wallStyle } from '../../src/render3d/facade-style';
import { garageDoorPlan, withUnlabelledGarages } from '../../src/render3d/garage-doors';
import { segmentDistance } from '../../src/geo/polyline';
import type { City, ContextAreaFeature } from '../../src/schema';
import { buildingFacts, regionOf, type Facts } from './rules';
import { plotFeatures, specimenColumns, specimenLayout, specimenRows } from './specimen';

// TASK-545: the labels of the specimen boards and the relation charts, from the rule functions
// the Model city draws with (src/render3d). Run in the app's page (dev and test builds), on the
// city it has open.

type Area = ContextAreaFeature;

const sunOf = (city: City) => ((city.geo?.origin.lat ?? 1) < 0 ? -1 : 1);

/** A building's roof source as context.ts makes it for the Model city's roofs and balconies. */
export function sourceOf(feature: Area, facts: Facts): RoofSource {
  const built = buildRoof(feature);
  built.roof.dispose();
  built.infill.dispose();
  return {
    outline: feature,
    piece: feature,
    roof: feature,
    base: 0,
    topM: built.wallHeightM + built.roofHeightM,
    style: wallStyle(facts.outline, feature, false, facts.region, facts.office, facts.verdict),
    ...(facts.flats && { flats: facts.flats }),
    wallM: built.wallHeightM,
    office: facts.office,
    verdict: facts.verdict,
  };
}

/** What stands on a pitched roof, by the footprints `roofAccessories` returns: their sides along
 * and down the slope tell a vent (16 cm square), a roof window (78 by 118 cm), a solar array
 * (whole 1.05 by 1.75 m panels), a dormer (1.3 m wide or more) and a chimney (the rest). */
function accessoryKind(corners: { x: number; z: number }[]) {
  const side = (a: number, b: number) =>
    Math.hypot(corners[b]!.x - corners[a]!.x, corners[b]!.z - corners[a]!.z);
  const across = side(0, 1),
    down = side(1, 2);
  const whole = (v: number, unit: number) => Math.abs(v / unit - Math.round(v / unit)) < 0.01;
  if (across < 0.3) return 'vent';
  if (Math.abs(across - 0.78) < 0.01 && Math.abs(down - 1.18) < 0.01) return 'roof window';
  if (across >= 2 && whole(across, 1.05) && whole(down, 1.75)) return 'solar';
  return across >= 1.3 ? 'dormer' : 'chimney';
}

export interface RoofFacts {
  /** The roof as drawn: a mapped shape, a guessed one, a sawtooth or flat. */
  shape: string;
  source: 'mapped' | 'guessed' | 'default';
  /** A mapped shape the roof code could not build (it draws flat). */
  fallback?: string;
  finish: FinishName;
  colour: number;
  /** On a pitched roof: chimneys, dormers, roof windows, solar arrays, vents. */
  accessories: Record<string, number>;
  /** On a flat roof: the props (plant, skylights, panels, the industrial kit). */
  props: number;
  /** TASK-544: a flat roof's greening, its penthouse (sides, m), the big plant `largePlantOf`
   * puts on it, and the chance of solar on it (`solarShare`) with whether rows were drawn. */
  green?: 'extensive' | 'intensive';
  /** TASK-546: with its own roof's finish and the items on it (rooftops.ts). */
  penthouse?: { w: number; d: number; roof?: FinishName; items?: number };
  plant?: { plantRoom: boolean; handlers: number; towers: number };
  solar?: { share: number; drawn: boolean };
}

/** The roof the Model city draws on `feature`, and what stands on it, as guessed-roofs.ts and
 * rooftops.ts place them round `centre`. */
export function roofFacts(
  city: City,
  feature: Area,
  facts: Facts,
  centre: { x: number; y: number },
  flat: FlatRoofs,
): RoofFacts {
  const region = facts.region;
  const sun = sunOf(city);
  const seed = buildingSeed(feature.rings[0]!);
  const mapped = buildRoof(feature);
  mapped.roof.dispose();
  mapped.infill.dispose();
  const saw = sawtoothOf(feature, sun, facts.age);
  const source = sourceOf(feature, facts);
  const penthouse = saw ? undefined : penthouseOf(feature.rings, source.topM, source.flats);
  const parts = new Parts();
  const placed: { x: number; z: number }[][][] = [];
  const guessed =
    saw || penthouse ? undefined : modelRoof(source, region, sun, parts, centre, placed);
  guessed?.built.roof.dispose();
  guessed?.built.infill.dispose();
  const shape = saw ? 'sawtooth' : (guessed?.built.shape ?? mapped.shape);
  // TASK-546: a penthouse's block has a roof terrace (`finishOf`); a sawtooth's slopes take a
  // mapped roof:material.
  const finish = saw
    ? sawtoothFinish(feature, region, seed)
    : finishOf(source, guessed?.built.shape ?? mapped.shape, region);
  const accessories: Record<string, number> = {};
  for (const corners of placed[0] ?? []) {
    const kind = accessoryKind(corners);
    accessories[kind] = (accessories[kind] ?? 0) + 1;
  }
  const flatRoof = !saw && !guessed && shape === 'flat';
  const key = roofPlanKey(feature.rings[0]!, tagTopM(feature));
  const info = flat.info.get(key);
  // rooftops.ts plans the flat roofs it puts anything on (from 6 m; sheds and boxes from 4 m).
  const planned = flatRoof && flat.plans.has(key);
  const items = planned ? flat.plans.get(key)!.items : [];
  const plant =
    planned && !info?.green
      ? largePlantOf(feature.sub, facts.outline.areaM2, tagTopM(feature))
      : undefined;
  return {
    shape,
    source: saw || guessed ? 'guessed' : feature.roof?.shape ? 'mapped' : 'default',
    ...(mapped.fallbackReason && { fallback: `${feature.roof?.shape}: ${mapped.fallbackReason}` }),
    // A sawtooth's slopes are ribbed metal in its roof's colour, or the mapped material
    // (guessed-roofs.ts).
    finish: finish.finish,
    colour: finish.colour,
    accessories,
    // The penthouse stands among the roof's items; it is no prop.
    props: items.length - (info?.penthouse ? 1 : 0),
    ...(info?.green && { green: info.green }),
    ...(penthouse && {
      penthouse: {
        w: Math.round(penthouse.w),
        d: Math.round(penthouse.d),
        ...(info?.penthouseRoof && { roof: info.penthouseRoof }),
        ...(flat.plans.has(penthousePlanKey(penthouse, tagTopM(feature))) && {
          items: flat.plans.get(penthousePlanKey(penthouse, tagTopM(feature)))!.items.length,
        }),
      },
    }),
    ...(plant && { plant }),
    ...(planned && {
      solar: {
        share:
          Math.round(
            100 *
              solarShare(region, {
                pitched: false,
                sub: feature.sub,
                finish: info?.finish ?? finish.finish,
                areaM2: facts.outline.areaM2,
                newer: info?.newer ?? facts.age === 'modern',
              }),
          ) / 100,
        // rooftops.ts lays the panel rows as 1.7 m deep items, square to the axes, no gap.
        drawn: items.some((o) => o.d === 1.7 && o.angle === 0 && o.gapM === 0),
      },
    }),
  };
}

/** The flat roofs' plans and TASK-544 info, as the scene makes them: the guessed roofs first
 * (their `roofInfo`), then the roof props on the buildings they left. */
export interface FlatRoofs {
  info: ReadonlyMap<string, ModelRoofInfo>;
  plans: ReturnType<typeof rooftopProps>['plans'];
}

/** A building's balconies, as balconies.ts lays them. */
export function balconyFacts(city: City, feature: Area, facts: Facts) {
  if (!facts.balcony) return undefined;
  const source = sourceOf(feature, facts);
  const plan = balconyPlan(
    feature.rings,
    source.wallM! - (feature.minHeightM ?? 0),
    feature.levels,
    source.style!,
    facts.balcony,
    facts.outline.seed,
    sunOf(city),
  );
  return { ...facts.balcony, count: plan.length };
}

export interface SpecimenLabel {
  row: string;
  column: string;
  facts: Facts;
  roof: RoofFacts;
  /** TASK-544: the balconies drawn, by kind. */
  balconies?: { kind: string; railing: string; staggered: boolean; count: number };
  /** A row of cells: the cell's name. */
  cell?: string;
  /** TASK-552: a garage's doors (garage-doors.ts), facing the nearest street. */
  doors?: { kind: string; count: number; widthM: number; walls: number };
  /** TASK-555: mapped `building=yes`, taken for a garage (`unlabelledGarages`). */
  recognised?: string;
  inputs: {
    sub: string;
    areaM2: number;
    heightM: number;
    levels?: number;
    tags: [string, string][];
    built: number;
    commercialLand: boolean;
    seed: number;
  };
  /** Ground points for the overlay: the plot's street front and its footprint's corners. */
  front: { x: number; y: number };
  corners: { x: number; y: number }[];
}

/** Every specimen's label, and the board's layout, for the city open in the app. */
export function specimenReport(mapped: City) {
  // TASK-555: as the 3D view draws it, its unlabelled garages taken as garages.
  const city = withUnlabelledGarages(mapped);
  const region = regionOf(city);
  const { plots, streets, rowSpans, halfWidth } = specimenLayout();
  const features = plotFeatures(city);
  const mappedFeatures = plotFeatures(mapped);
  const centre = { x: 0, y: 0 };
  const facts = features.map((f) => buildingFacts(city, f));
  // The flat roofs, placed once for the whole town as the scene places them: the guessed roofs
  // (and their roof info), then the props on the buildings they left.
  const sun = sunOf(city);
  const material = new MeshBasicMaterial();
  const all = city.context?.features ?? [];
  const guessed = guessedRoofs(
    features.map((f, i) => sourceOf(f, facts[i]!)),
    all,
    centre,
    1500,
    material,
    region,
    sun,
  );
  const props = rooftopProps(guessed.kept, () => 0, centre, 1500, false, {
    region,
    sun,
    roofs: guessed.roofInfo,
  });
  const flat: FlatRoofs = { info: guessed.roofInfo, plans: props.plans };
  // TASK-552: the streets' segments, which garages' doors face.
  const roads = Object.values(city.roads).flatMap((r) =>
    r.centerline.slice(1).map((b, k) => ({ a: r.centerline[k]!, b })),
  );
  const labels: SpecimenLabel[] = plots.map((plot, i) => {
    const feature = features[i]!;
    const balconies = balconyFacts(city, feature, facts[i]!);
    const doors = garageDoorPlan(
      feature.rings[0]!,
      feature.sub,
      sourceOf(feature, facts[i]!).wallM!,
      region,
      facts[i]!.outline.seed,
      (p) => Math.min(...roads.map((r) => segmentDistance(p, r.a, r.b))),
    );
    const xs = feature.rings[0]!.map((p) => p.x),
      ys = feature.rings[0]!.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return {
      row: plot.row.id,
      column: plot.column.id,
      facts: facts[i]!,
      roof: roofFacts(city, feature, facts[i]!, centre, flat),
      ...(balconies && { balconies }),
      ...(doors.length && {
        doors: {
          kind: doors[0]!.kind,
          count: doors.length,
          widthM: Math.round(doors[0]!.widthM * 10) / 10,
          walls: new Set(doors.map((d) => `${d.a.x},${d.a.y}`)).size,
        },
      }),
      ...(feature.sub !== mappedFeatures[i]!.sub && { recognised: feature.sub }),
      ...(plot.cell && { cell: plot.cell.name }),
      inputs: {
        sub: feature.sub ?? 'yes',
        areaM2: Math.round(facts[i]!.outline.areaM2),
        heightM: facts[i]!.outline.heightM,
        ...(feature.levels !== undefined && { levels: feature.levels }),
        tags: plot.tags.filter(
          ([k]) => k !== 'building' && k !== 'building:levels' && k !== 'height',
        ),
        built: Math.round(facts[i]!.outline.built * 100) / 100,
        commercialLand: facts[i]!.outline.commercialLand,
        seed: facts[i]!.outline.seed,
      },
      front: { x: (x0 + x1) / 2, y: y1 + 3 },
      corners: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
    };
  });
  props.dispose();
  guessed.dispose();
  material.dispose();
  return {
    region,
    name: city.name,
    rows: specimenRows.map((row) => ({ id: row.id, name: row.name, building: row.building })),
    columns: specimenColumns.map(({ id, name, note }) => ({ id, name, note })),
    streets,
    rowSpans: rowSpans.map(({ row, north, south }) => ({ row: row.id, north, south })),
    halfWidth,
    labels,
  };
}

const count = (table: Record<string, number>, key: string) => (table[key] = (table[key] ?? 0) + 1);

/** For each row's base specimen (its first plot with no roof tags), what the rules choose across
 * `n` seeds: the plot moved in 10 cm steps within 2 m, every outcome counted by age band. Wall
 * and roof colours are kept per finish. */
export function specimenRelations(city: City, n = 400) {
  const region = regionOf(city);
  const { plots } = specimenLayout();
  const features = plotFeatures(city);
  const steps: [number, number][] = [];
  for (let i = -20; i <= 20 && steps.length < n; i++)
    for (let j = -20; j <= 20 && steps.length < n; j++) steps.push([i * 0.1 + 0.05, j * 0.1]);
  return {
    region,
    rows: specimenRows.map((row) => {
      const index = plots.findIndex((p) => p.row === row && p.column.id === 'old');
      const base = features[index]!;
      const ages: Record<string, number> = {};
      const byAge: Record<
        string,
        {
          n: number;
          wall: Record<string, number>;
          wallColours: Record<string, number[]>;
          kind: Record<string, number>;
          ground: Record<string, number>;
          shutters: number;
          roofShape: Record<string, number>;
          roofFinish: Record<string, number>;
          roofColours: Record<string, number[]>;
          /** TASK-544: new flats' facades, penthouses wanted, green roofs, balconies, and the
           * flat roofs' solar shares summed. */
          flats: Record<string, number>;
          penthouse: number;
          green: Record<string, number>;
          balcony: Record<string, number>;
          solar: number;
          flatRoofs: number;
        }
      > = {};
      for (const [dx, dy] of steps) {
        const feature: Area = {
          ...base,
          rings: base.rings.map((r) => r.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
        };
        const facts = buildingFacts(city, feature);
        count(ages, facts.age);
        const cell = (byAge[facts.age] ??= {
          n: 0,
          wall: {},
          wallColours: {},
          kind: {},
          ground: {},
          shutters: 0,
          roofShape: {},
          roofFinish: {},
          roofColours: {},
          flats: {},
          penthouse: 0,
          green: {},
          balcony: {},
          solar: 0,
          flatRoofs: 0,
        });
        cell.n++;
        count(cell.wall, facts.wall.material);
        (cell.wallColours[facts.wall.material] ??= []).push(facts.wall.colour);
        count(cell.kind, facts.kind);
        count(cell.ground, facts.ground);
        if (facts.shutters) cell.shutters++;
        const saw = sawtoothOf(feature, 1, facts.age);
        const shape = saw
          ? 'skillion'
          : (mappedRoofShape(feature.roof) ??
            guessRoof(feature, region, facts.verdict)?.shape ??
            'flat');
        count(cell.roofShape, saw ? 'sawtooth' : shape);
        const finish = saw
          ? sawtoothFinish(feature, region, buildingSeed(feature.rings[0]!))
          : roofFinish(feature, shape, region, buildingSeed(feature.rings[0]!), facts.age);
        const name = finish.finish;
        count(cell.roofFinish, name);
        (cell.roofColours[name] ??= []).push(finish.colour);
        count(cell.flats, facts.flats?.variant ?? 'none');
        if (facts.flats?.penthouse) cell.penthouse++;
        count(cell.balcony, facts.balcony ? facts.balcony.kind : 'none');
        if (!saw && shape === 'flat') {
          count(cell.green, facts.green ?? 'none');
          cell.flatRoofs++;
          cell.solar += solarShare(region, {
            pitched: false,
            sub: feature.sub,
            finish: finish.finish,
            areaM2: facts.outline.areaM2,
            newer: facts.age === 'modern',
          });
        }
      }
      return {
        row: row.id,
        name: row.name,
        building: row.building,
        areaM2: Math.round(buildingFacts(city, base).outline.areaM2),
        heightM: buildingFacts(city, base).outline.heightM,
        n: steps.length,
        ages,
        byAge,
      };
    }),
  };
}
