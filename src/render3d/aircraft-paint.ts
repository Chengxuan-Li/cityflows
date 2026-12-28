import { Color, DataTexture, DoubleSide, FloatType, MeshLambertMaterial, RGBAFormat } from 'three';
import { aircraftLayout, cabinFloor, modelSection } from '../render/aircraft-outline';
import type { AircraftLivery } from '../render/livery-schemes';
import type { AircraftType } from '../schema/aircraft';

// Aircraft paint, decided per pixel from the aircraft's own coordinates: +x forward from the
// middle of the length, +y up from the ground, +z to starboard. No line depends on how a mesh is
// cut into triangles. `paintAt` states the rule; `paintGlsl` is the same rule in the fragment
// shader, step for step, with each edge spread over one pixel. A scheme and a type each take a
// row of one small data texture (`PaintTable`), so an instance carries two row numbers.

/** What a triangle belongs to. The first four are the real models' parts, whose triangles overlap
 * their neighbours: the place decides among fuselage, wing, fin, tip and nacelle. The rest are the
 * procedural mesh's own parts, painted as they say. */
export const paintPart = {
  own: 0,
  hull: 1,
  wing: 2,
  tail: 3,
  engine: 4,
  fin: 5,
  tip: 6,
  body: 7,
  door: 8,
} as const;
export type PaintPart = (typeof paintPart)[keyof typeof paintPart];

/** The bare wing and tailplane colour of the real models (`wing` in the .glb files). */
export const wingGrey = 0xd1d6db;
/** Doors read as the paint under them drawn towards a grey, in linear light: a darker one on light
 * paint and a lighter one on dark, by the paint's luminance between `from` and `to`. */
const doorTone = { from: 0.3, to: 0.5, light: [0.2, 0.33], dark: [0.8, 0.16] } as const;

/** Where a type's painted places are, metres. */
export interface PaintPlan {
  lengthM: number;
  /** The mid-cabin section: centre height, half height, half width. */
  cabin: [y: number, height: number, width: number];
  fin: {
    /** The fin lies between these, aft of `fore`; `root` is the crown's height at even steps from
     * `fore` to `aft`. */
    fore: number;
    aft: number;
    root: readonly number[];
    /** The root's leading edge without its fillet, and the tip's height. */
    lead: number;
    top: number;
  };
  /** Winglets: the wing outside this distance from the centreline. */
  tipZ: number;
  /** Nacelles the source left among the wing's triangles: the box aft of the intake, |z| within
   * `half` of `z`, below `top`. */
  nacelles: readonly (readonly [aft: number, z: number, half: number, top: number])[];
  doors: { x: number; half: number; sill: number; top: number }[];
  /** Service doors to starboard as well as the port side's. */
  doorsBothSides: boolean;
}

type Measured = Pick<PaintPlan, 'nacelles'> & { fin: PaintPlan['fin']; tipZ?: number };
const measured = (
  fore: number,
  aft: number,
  lead: number,
  top: number,
  root: readonly number[],
  tipZ?: number,
  nacelles: PaintPlan['nacelles'] = [],
): Measured => ({ fin: { fore, aft, root, lead, top }, tipZ, nacelles });

/** Read off the near levels of `fixtures/aircraft`: the crown beside the fin (a few centimetres
 * above the skin), the winglets' feet, and the nacelles that the sources do not name. */
const measurements: Record<string, Measured> = {
  A388: measured(
    -19,
    -33.1,
    -24.5,
    24.51,
    [10.78, 10.72, 10.5, 10.25, 10.05, 9.8, 9.65, 9.55],
    39.1,
    [
      [7.7, 14.86, 1.95, 5.2],
      [-0.5, 25.42, 1.9, 6],
    ],
  ),
  B748: measured(
    -20.6,
    -34.7,
    -21.9,
    19.62,
    [9.62, 9.6, 9.58, 9.55, 9.55, 9.65, 9.8, 9.95],
    undefined,
    [
      [5.6, 11.93, 1.85, 4.75],
      [-1.6, 21.1, 1.85, 5.9],
    ],
  ),
  B77W: measured(-23.6, -33.6, -24, 18.52, [9.42, 9.3, 9.12, 8.96, 8.8, 8.7, 8.6, 8.5]),
  A359: measured(-20.7, -30.4, -21.4, 17.53, [8.68, 8.54, 8.41, 8.28, 8.13, 7.98, 7.8, 7.6], 30.9, [
    [5.6, 10.35, 2, 4.8],
  ]),
  A333: measured(-19.1, -29, -21.1, 16.74, [8.68, 8.66, 8.66, 8.65, 8.64, 8.6, 8.55, 8.46], 29.1, [
    [4.4, 9.47, 1.75, 4.45],
  ]),
  B789: measured(
    -17.9,
    -28.6,
    -19.2,
    15.8,
    [8.12, 8.04, 7.94, 7.72, 7.5, 7.3, 7.15, 7.05],
    undefined,
    [[5.6, 9.7, 2, 5.1]],
  ),
  A20N: measured(-10.7, -17.1, -11.6, 12.03, [5.84, 5.82, 5.78, 5.73, 5.68, 5.61, 5.54, 5.4]),
  B738: measured(-6.9, -18, -11.6, 13.23, [5.9, 5.9, 5.87, 5.83, 5.75, 5.62, 5.52, 5.45], 17.45),
  A21N: measured(-13.6, -20.2, -14.6, 12.16, [6.26, 6.24, 6.21, 6.17, 6.13, 6.07, 6.01, 5.93]),
  BCS3: measured(-10.4, -17.6, -11.4, 11.69, [5.6, 5.6, 5.57, 5.54, 5.51, 5.48, 5.41, 5.34], 16.4, [
    [3, 5.52, 1.27, 2.75],
  ]),
  E190: measured(-9.2, -16.5, -10.9, 11.09, [5.09, 5.08, 5.05, 5, 4.9, 4.85, 4.8, 4.74], 13.92),
  E175: measured(-7.8, -14.4, -9, 10.24, [4.98, 4.93, 4.86, 4.79, 4.75, 4.7, 4.66, 4.6], 12.6),
  CRJ9: measured(-10.9, -16.5, -11.7, 6.58, [3.49, 3.43, 3.36, 3.27, 3.15, 2.98, 2.8, 2.6], 12.08),
  AT76: measured(
    -3.9,
    -12.4,
    -7,
    7.24,
    [3.63, 3.56, 3.48, 3.4, 3.32, 3.23, 3.14, 3.05],
    undefined,
    [
      [3.2, 3.88, 0.5, 4.1],
      [1.2, 3.88, 0.5, 3.5],
    ],
  ),
  DH8D: measured(
    -5.2,
    -14.9,
    -10.4,
    8.74,
    [4.16, 4.18, 4.2, 4.22, 4.23, 4.19, 4.12, 4],
    undefined,
    [
      [2.9, 4.355, 0.52, 4.3],
      [-2.4, 4.355, 0.56, 3.85],
    ],
  ),
  C25C: measured(-2.3, -7.4, -4.6, 4.35, [2, 1.94, 1.89, 1.83, 1.77, 1.71, 1.62, 1.5]),
  EC45: measured(-4.6, -6.8, -4.9, 4.25, [3.4, 3.4, 3.4, 3.4, 3.4, 3.4, 3.4, 3.4]),
  A139: measured(-5.8, -8.35, -6, 5.35, [4.28, 4.28, 4.28, 4.28, 4.28, 4.28, 4.28, 4.28]),
};

const nowhere = 1e4;

/** The paint plan of a type's real model, or of its procedural mesh. */
export function paintPlan(type: AircraftType, model: boolean): PaintPlan {
  const layout = aircraftLayout(type);
  const { lengthM } = type;
  if (!model) {
    const { fin, bodyAt } = layout;
    const at = bodyAt(0);
    const crown = bodyAt(fin.baseX);
    return {
      lengthM,
      cabin: [at.y, at.height, at.width],
      fin: {
        fore: fin.baseX,
        aft: fin.baseX - fin.baseChord,
        root: Array.from({ length: 8 }, () => crown.y + crown.height),
        lead: fin.baseX,
        top: fin.tipY,
      },
      tipZ: nowhere,
      nacelles: [],
      doors: [],
      doorsBothSides: false,
    };
  }
  const { fin, tipZ, nacelles } = measurements[type.id]!;
  // Sections clear of the wing box: ahead of the wing, behind the 747's hump, a helicopter's cabin.
  const from = type.class === 'helicopter' ? 0 : type.id === 'B748' ? -0.2 : 0.175;
  const sections = Array.from({ length: 7 }, (_, i) =>
    modelSection(type, (from + i * 0.025) * lengthM)!,
  );
  const middle = (pick: (s: (typeof sections)[number]) => number) =>
    sections.map(pick).sort((a, b) => a - b)[3]!;
  return {
    lengthM,
    cabin: [middle((s) => s.y), middle((s) => s.height), middle((s) => s.width)],
    fin,
    tipZ: tipZ ?? nowhere,
    nacelles,
    doors:
      // A business jet and a helicopter show their source's own doors.
      type.class === 'helicopter' || type.class === 'private'
        ? []
        : layout.doors.flatMap(({ x, sillM, widthM, heightM, upper }) => {
            // The 747's upper deck is the hump over the forward fuselage.
            if (upper && type.id === 'B748' && x < 0.2 * lengthM) return [];
            // The overwing exits' sills stand above the floor (`aircraftLayout`).
            const lift = upper ? 0 : sillM - cabinFloor(type, layout.bodyAt(x), false);
            const sill = upper ? sillM : cabinFloor(type, modelSection(type, x)!, false) + lift;
            return [{ x, half: widthM / 2, sill, top: sill + heightM }];
          }),
    doorsBothSides: type.class !== 'propeller',
  };
}

/** The half widths, in shares of the cabin's half width, that bound the fuselage beside the wing,
 * the fin (`finParts`: of fin and fuselage triangles, which the coarse level thickens), a
 * tailplane's middle piece inside the tail cone, and the face doors are on. */
const reach = { wingRoot: 1.12, fin: 0.25, finParts: 0.5, tailplane: 0.25, door: 0.7 };
/** The wing's stretch of the length (fractions), outside which a wing part is tailplane or nose. */
const wingStretch = { aft: -0.25, fore: 0.3 };

/** The crown's height under the fin at `x`. */
export function finRoot({ fin }: PaintPlan, x: number) {
  const f = Math.min(7, Math.max(0, ((fin.fore - x) / (fin.fore - fin.aft)) * 7));
  const i = Math.min(6, Math.floor(f));
  return fin.root[i]! + (fin.root[i + 1]! - fin.root[i]!) * (f - i);
}

/** The colour (0xrrggbb) at a point of a part, or null where the part keeps its own; `door` marks
 * a door panel there. The rule the fragment shader follows. */
export function paintAt(
  livery: AircraftLivery,
  plan: PaintPlan,
  part: PaintPart,
  x: number,
  y: number,
  z: number,
): { color: number; door: boolean } | null {
  if (part === paintPart.own) return null;
  const { lengthM, cabin, fin } = plan;
  const side = Math.abs(z);
  const paint = (color: number, door = false) => ({ color, door });

  if (part === paintPart.engine) return paint(livery.engines);
  if (part === paintPart.tip) return paint(livery.wingtips);

  let finColor = livery.fin;
  const base = finRoot(plan, fin.lead);
  const height = (y - base) / (fin.top - base);
  const chord = (fin.lead - x) / (fin.top - base);
  for (const { color, from, to, lean } of livery.finBands) {
    const at = height + lean * chord;
    if (at > from && at < to) finColor = color;
  }
  if (part === paintPart.fin) return paint(finColor);

  const along = x / lengthM;
  const up = (y - cabin[0]) / cabin[1];
  let color = livery.body;
  if (livery.belly && up < livery.belly.top) color = livery.belly.color;
  for (const stripe of livery.stripes)
    if (
      up > stripe.up[0] &&
      up < stripe.up[1] &&
      along > stripe.along[0] &&
      along < stripe.along[1]
    )
      color = stripe.color;
  if (livery.rear && along < livery.rear.at + livery.rear.lean * up) color = livery.rear.color;
  if (part === paintPart.body || part === paintPart.door)
    return paint(color, part === paintPart.door);

  let door =
    side > reach.door * cabin[2] &&
    (z < 0 || plan.doorsBothSides) &&
    plan.doors.some((d) => Math.abs(x - d.x) < d.half && y > d.sill && y < d.top);
  const bare = (when: boolean) => {
    if (when) [color, door] = [wingGrey, false];
  };
  const aft = along < wingStretch.aft;
  bare(!aft && along < wingStretch.fore && side > reach.wingRoot * cabin[2]);
  bare(aft && part === paintPart.wing && side > reach.tailplane * cabin[2]);
  if (x < fin.fore && y > finRoot(plan, x)) {
    const half = (part === paintPart.wing ? reach.fin : reach.finParts) * cabin[2];
    bare(side > half);
    if (side < half) [color, door] = [finColor, false];
  }
  if (part === paintPart.wing)
    for (const [end, middle, half, top] of plan.nacelles)
      if (x > end && Math.abs(side - middle) < half && y < top) color = livery.engines;
  if (part !== paintPart.hull && side > plan.tipZ) color = livery.wingtips;
  return paint(color, door);
}

const width = 32;
const rows = 256;
const maxStripes = 3;
const texel = {
  body: 0,
  belly: 1,
  fin: 2,
  engines: 3,
  tips: 4,
  rear: 5,
  rearLine: 6,
  stripes: 7,
  finBands: 16,
  // A type's row.
  size: 0,
  edges: 1,
  finPlace: 2,
  root: 3,
  counts: 5,
  nacelles: 6,
  doors: 8,
} as const;

/** How far a band painted over the edge `at` reaches past it, up or down: an edge under a later
 * band is drawn that much further, or the colour below would show through both edges' blending. */
function room(at: number, over: readonly (readonly [number, number])[], direction: 1 | -1) {
  let most = 0;
  for (const [low, high] of over)
    if (direction > 0 ? low <= at && at < high : low < at && at <= high)
      most = Math.max(most, direction > 0 ? high - at : at - low);
  return most;
}

/** Schemes and types as rows of a float texture, added as aircraft first need them. */
export class PaintTable {
  private readonly data = new Float32Array(width * rows * 4);
  readonly texture = new DataTexture(this.data, width, rows, RGBAFormat, FloatType);
  private readonly taken = new Map<string, number>();

  private row(key: string, write: (set: (at: number, values: number[]) => void) => void) {
    let row = this.taken.get(key);
    if (row === undefined) {
      row = this.taken.size;
      this.taken.set(key, row);
      write((at, values) => this.data.set(values, (row! * width + at) * 4));
      this.texture.needsUpdate = true;
    }
    return row;
  }

  scheme(livery: AircraftLivery) {
    return this.row(`scheme ${livery.id}`, (set) => {
      const color = (at: number, hex: number, a = 0) => set(at, [...new Color(hex).toArray(), a]);
      const { belly, rear, stripes, finBands } = livery;
      const ups = stripes.map((s) => s.up);
      color(texel.body, livery.body, belly?.top ?? -nowhere);
      color(texel.belly, belly?.color ?? livery.body, belly ? room(belly.top, ups, 1) : 0);
      color(texel.fin, livery.fin);
      color(texel.engines, livery.engines);
      color(texel.tips, livery.wingtips);
      color(texel.rear, rear?.color ?? livery.body);
      set(texel.rearLine, [rear?.at ?? -nowhere, rear?.lean ?? 0]);
      for (let i = 0; i < maxStripes; i++) {
        const stripe = stripes[i];
        const over = ups.slice(i + 1);
        const at = texel.stripes + 3 * i;
        color(at, stripe?.color ?? 0);
        set(at + 1, stripe ? [...stripe.up, ...stripe.along] : [nowhere, nowhere, 0, 0]);
        if (stripe) set(at + 2, [room(stripe.up[0], over, -1), room(stripe.up[1], over, 1)]);
      }
      for (let i = 0; i < maxStripes; i++) {
        const band = finBands[i];
        const at = texel.finBands + 3 * i;
        color(at, band?.color ?? 0);
        set(at + 1, band ? [band.from, band.to, band.lean] : [nowhere, nowhere, 0]);
        if (!band) continue;
        const over = finBands
          .slice(i + 1)
          .filter((b) => b.lean === band.lean)
          .map((b) => [b.from, b.to] as const);
        set(at + 2, [room(band.from, over, -1), room(band.to, over, 1)]);
      }
    });
  }

  type(type: AircraftType, model: boolean) {
    return this.row(`${model ? 'model' : 'mesh'} ${type.id}`, (set) => {
      const plan = paintPlan(type, model);
      const { cabin, fin, nacelles, doors, lengthM } = plan;
      set(texel.size, [lengthM, ...cabin]);
      set(texel.edges, [wingStretch.aft * lengthM, wingStretch.fore * lengthM, plan.tipZ, 0]);
      set(texel.finPlace, [fin.fore, fin.aft, fin.lead, fin.top]);
      set(texel.root, [...fin.root]);
      set(texel.counts, [
        finRoot(plan, fin.lead),
        nacelles.length,
        doors.length,
        plan.doorsBothSides ? 1 : 0,
      ]);
      nacelles.forEach((n, i) => set(texel.nacelles + i, [...n]));
      doors.forEach((d, i) => set(texel.doors + i, [d.x, d.half, d.sill, d.top]));
    });
  }
}

const glsl = (value: number) => value.toFixed(6);
const glslColor = (hex: number) => `vec3(${new Color(hex).toArray().map(glsl).join(', ')})`;

/** `paintAt` for the fragment shader. `over` is a colour's share of the pixel: the signed distance
 * inside its edge in pixels, from the edge's gradient `g` in model space. */
const paintGlsl = `
  uniform highp sampler2D paintTable;
  varying vec3 vPaintPlace;
  flat varying vec2 vPaintRows;
  flat varying float vPaintPart;
  vec3 paintDx, paintDy;
  vec4 paintRow(float row, int at) { return texelFetch(paintTable, ivec2(at, int(row + 0.5)), 0); }
  float paintPixel(vec3 g) {
    return max(length(vec2(dot(g, paintDx), dot(g, paintDy))), 1e-6);
  }
  float over(float inside, float pixel) { return clamp(0.5 + inside / pixel, 0.0, 1.0); }
  // A band's share; its edges reach past 'low' and 'high' by up to a pixel of 'room'.
  float within(float v, float low, float high, vec2 room, float pixel) {
    vec2 more = min(room, pixel);
    return max(0.0, over(v - low + more.x, pixel) - over(v - high - more.y, pixel));
  }
  vec3 aircraftPaint(vec3 own) {
    int part = int(vPaintPart + 0.5);
    if (part == ${paintPart.own}) return own;
    float scheme = vPaintRows.x, plan = vPaintRows.y;
    float x = vPaintPlace.x, y = vPaintPlace.y, z = vPaintPlace.z, side = abs(z);
    vec3 engines = paintRow(scheme, ${texel.engines}).rgb;
    vec3 tips = paintRow(scheme, ${texel.tips}).rgb;
    if (part == ${paintPart.engine}) return engines;
    if (part == ${paintPart.tip}) return tips;
    vec4 size = paintRow(plan, ${texel.size});
    vec4 edges = paintRow(plan, ${texel.edges});
    vec4 finPlace = paintRow(plan, ${texel.finPlace});
    vec4 counts = paintRow(plan, ${texel.counts});

    vec3 fin = paintRow(scheme, ${texel.fin}).rgb;
    float finHeight = finPlace.w - counts.x;
    for (int i = 0; i < ${maxStripes}; i++) {
      vec4 band = paintRow(scheme, ${texel.finBands} + 3 * i + 1);
      float at = (y - counts.x + band.z * (finPlace.z - x)) / finHeight;
      fin = mix(fin, paintRow(scheme, ${texel.finBands} + 3 * i).rgb,
        within(at, band.x, band.y, paintRow(scheme, ${texel.finBands} + 3 * i + 2).xy,
          paintPixel(vec3(-band.z, 1.0, 0.0) / finHeight)));
    }
    if (part == ${paintPart.fin}) return fin;

    float along = x / size.x, up = (y - size.y) / size.z;
    float px = paintPixel(vec3(1.0, 0.0, 0.0)), py = paintPixel(vec3(0.0, 1.0, 0.0));
    float pz = paintPixel(vec3(0.0, 0.0, 1.0));
    float pAlong = px / size.x, pUp = py / size.z;
    vec4 body = paintRow(scheme, ${texel.body});
    vec4 belly = paintRow(scheme, ${texel.belly});
    vec3 color = mix(body.rgb, belly.rgb, over(body.a + min(belly.a, pUp) - up, pUp));
    for (int i = 0; i < ${maxStripes}; i++) {
      vec4 stripe = paintRow(scheme, ${texel.stripes} + 3 * i + 1);
      color = mix(color, paintRow(scheme, ${texel.stripes} + 3 * i).rgb,
        within(up, stripe.x, stripe.y, paintRow(scheme, ${texel.stripes} + 3 * i + 2).xy, pUp)
          * within(along, stripe.z, stripe.w, vec2(0.0), pAlong));
    }
    vec4 rear = paintRow(scheme, ${texel.rearLine});
    color = mix(color, paintRow(scheme, ${texel.rear}).rgb,
      over(rear.x + rear.y * up - along, paintPixel(vec3(-1.0 / size.x, rear.y / size.z, 0.0))));
    float door = part == ${paintPart.door} ? 1.0 : 0.0;
    if (part < ${paintPart.body}) {
      if (side > ${glsl(reach.door)} * size.w && (z < 0.0 || counts.w > 0.5))
        for (int i = 0; i < int(counts.z + 0.5); i++) {
          vec4 d = paintRow(plan, ${texel.doors} + i);
          door = max(door, within(x, d.x - d.y, d.x + d.y, vec2(0.0), px)
            * within(y, d.z, d.w, vec2(0.0), py));
        }
    }
    vec2 tone = mix(vec2(${doorTone.dark.map(glsl).join(', ')}), vec2(${doorTone.light.map(glsl).join(', ')}),
      smoothstep(${glsl(doorTone.from)}, ${glsl(doorTone.to)}, dot(color, vec3(0.2126, 0.7152, 0.0722))));
    color = mix(color, vec3(tone.x), tone.y * door);
    if (part >= ${paintPart.body}) return color;

    vec3 bare = ${glslColor(wingGrey)};
    bool aft = x < edges.x;
    if (!aft && x < edges.y)
      color = mix(color, bare, over(side - ${glsl(reach.wingRoot)} * size.w, pz));
    if (aft && part == ${paintPart.wing})
      color = mix(color, bare, over(side - ${glsl(reach.tailplane)} * size.w, pz));
    float f = clamp((finPlace.x - x) / (finPlace.x - finPlace.y) * 7.0, 0.0, 7.0);
    int i = min(6, int(f));
    vec4 low = paintRow(plan, ${texel.root}), high = paintRow(plan, ${texel.root} + 1);
    float a = i < 4 ? low[i] : high[i - 4], b = i < 3 ? low[i + 1] : high[i - 3];
    float slope = f > 0.0 && f < 7.0 ? 7.0 * (b - a) / (finPlace.x - finPlace.y) : 0.0;
    float finSide = over((part == ${paintPart.wing} ? ${glsl(reach.fin)} : ${glsl(reach.finParts)}) * size.w - side, pz);
    color = mix(color, mix(bare, fin, finSide), over(finPlace.x - x, px)
      * over(y - mix(a, b, f - float(i)), paintPixel(vec3(slope, 1.0, 0.0))));
    if (part == ${paintPart.wing})
      for (int n = 0; n < int(counts.y + 0.5); n++) {
        vec4 box = paintRow(plan, ${texel.nacelles} + n);
        color = mix(color, engines, over(x - box.x, px)
          * over(box.z - abs(side - box.y), pz) * over(box.w - y, py));
      }
    if (part != ${paintPart.hull}) color = mix(color, tips, over(side - edges.z, pz));
    return color;
  }`;

/** The material of every painted body drawn by the batches: each instance in its scheme by its
 * type's plan (`paintRows`), each vertex with its part (`paintPart`) and own colour. */
export function liveryMaterial(table: PaintTable) {
  const material = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
  material.customProgramCacheKey = () => 'aircraft-livery';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.paintTable = { value: table.texture };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec2 paintRows;
        attribute float paintPart;
        varying vec3 vPaintPlace;
        flat varying vec2 vPaintRows;
        flat varying float vPaintPart;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPaintPlace = position;
        vPaintRows = paintRows;
        vPaintPart = paintPart;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${paintGlsl}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        paintDx = dFdx(vPaintPlace);
        paintDy = dFdy(vPaintPlace);
        diffuseColor.rgb = aircraftPaint(diffuseColor.rgb);`,
      );
  };
  return material;
}
