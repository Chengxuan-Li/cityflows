import {
  CanvasTexture,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Texture,
  Vector2,
  Vector3,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { tramStopPos, type LabelLayers, type Occupancy } from '../render/labels';
import { style, type MapPalette } from '../render/style';
import type { CityGeometry } from '../render/types';
import { Projector, visibleSpot, type LabelView, type Occluders, type Spot } from './labels';

/**
 * Plan v2, step 3 (owner, 2026-12-19): in 3D, stations and stops are icons, not names. Each is
 * a square chip in the interface's map-chip style (a scrim fill, a 1 px border, a 1.5 px glyph on
 * a 16 px grid, as in `src/ui/icons.tsx`), facing the screen at a fixed size in pixels. A stop
 * is one chip per name, its platforms, halts and both sides of the road merged; a stop served by
 * trams and buses carries both glyphs. Close up, a station's platforms show their refs ("1",
 * "4") as text chips. Icons are placed before the names, on the same screen grid, so names keep
 * clear of them; zooming out hides stops, then stations, where their chips would crowd the map.
 */

export type IconGlyph = 'train' | 'tram' | 'bus';

/** The glyphs, drawn like the toolbar's: a 16 px grid, 1.5 px round strokes, no fills. */
export const iconPaths: Record<IconGlyph, string> = {
  train:
    'M5 1.75h6a2 2 0 0 1 2 2V10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3.75a2 2 0 0 1 2-2ZM3 6.75h10M5.75 9.25h.01M10.25 9.25h.01M5.5 12l-1.75 2.25M10.5 12l1.75 2.25',
  tram: 'M5.5 1.75h5M8 1.75v2.25M4.75 4h6.5a1.5 1.5 0 0 1 1.5 1.5V12H3.25V5.5A1.5 1.5 0 0 1 4.75 4ZM3.25 8.25h9.5M5 12l-1.25 2.25M11 12l1.25 2.25',
  bus: 'M4.75 2h6.5a1.5 1.5 0 0 1 1.5 1.5V12H3.25V3.5A1.5 1.5 0 0 1 4.75 2ZM3.25 7.25h9.5M5.25 12v1.75M10.75 12v1.75M5.5 9.75h.01M10.5 9.75h.01',
};

/** The label layers, and the airport refs' overlay (plan v2 step 7, off by default). */
export type IconLayers = LabelLayers & { airportOverlay?: boolean };

export interface IconCandidate {
  kind: 'station' | 'stop' | 'platform' | 'airport';
  /** The label layer whose switch shows it. */
  layer: keyof IconLayers;
  key: string;
  /** The station's or stop's name. */
  name: string;
  /** A station's or stop's glyphs; none on a platform's ref chip. */
  glyphs: IconGlyph[];
  /** A platform's ref. */
  text?: string;
  pos: Vec2;
  /** Metres above the ground at `pos`: a platform's level. */
  liftM?: number;
  /** A station's outline: where its point is hidden, the icon moves to a seen spot inside. */
  area?: readonly Vec2[];
  /** Hidden where the ground at its point is more than this many metres to a pixel. */
  maxMpp: number;
}

export interface PlacedIcon {
  candidate: IconCandidate;
  anchor: Spot;
  width: number;
  height: number;
}

export const iconRules = {
  /** A glyph chip's height, and its glyph's size, in pixels. */
  chipPx: 18,
  glyphPx: 12,
  /** Between two glyphs on one chip. */
  gapPx: 2,
  /** A platform ref's chip: its height, and its width per character and around the text. */
  textChipPx: 16,
  charPx: 6.5,
  textPadPx: 5,
  fontPx: 10,
  /** Kept clear around a chip, for other chips and for names. */
  paddingPx: 3,
  /** Stops of one name within this distance are one stop. */
  mergeM: 250,
  maxMpp: { station: 20, stop: 2.5, platform: 0.3, runway: 8, gate: 1.2, stand: 0.5 },
};

/** A chip's size in pixels, from its glyphs or its text alone. */
export function iconSize(c: Pick<IconCandidate, 'glyphs' | 'text'>) {
  const r = iconRules;
  if (c.text !== undefined)
    return {
      width: 2 * Math.round(r.textPadPx + (c.text.length * r.charPx) / 2),
      height: r.textChipPx,
    };
  const n = Math.max(1, c.glyphs.length);
  return { width: r.chipPx + (n - 1) * (r.glyphPx + r.gapPx), height: r.chipPx };
}

const mean = (points: readonly Vec2[]): Vec2 => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
});
const glyphOrder: IconGlyph[] = ['train', 'tram', 'bus'];
/** A layer's height, as the stations' furniture stands (`stations.ts`). */
const levelM = 5;

/** Every icon the city can show, in placement order: stations, their platform refs, stops. */
export function iconCandidates(city: CompiledCity, source: CityGeometry): IconCandidate[] {
  const stations: IconCandidate[] = [];
  for (const place of city.places) {
    const named = source.places[place.id];
    if (place.kind !== 'station' || !named || named.name.toLowerCase() === place.kind) continue;
    stations.push({
      kind: 'station',
      layer: 'stationNames',
      key: `station/${place.id}`,
      name: named.name,
      glyphs: ['train'],
      pos: place.centroid,
      ...(named.shape.kind === 'polygon' && { area: named.shape.ring }),
      maxMpp: iconRules.maxMpp.station,
    });
  }
  // One chip per station and ref, at the middle of its platforms of that ref; a platform a level
  // down (often one under a station's bridge) at its height, deeper ones not at all.
  const refs = new Map<string, { layer: number; ref: string; points: Vec2[] }>();
  for (const platform of city.rail?.platforms ?? []) {
    if (platform.mode !== 'rail' || !platform.ref || !platform.station || platform.layer < -1)
      continue;
    const { shape } = platform;
    const at =
      shape.kind === 'point' ? shape.pos : mean(shape.kind === 'polygon' ? shape.ring : shape.line);
    const key = `${platform.station}/${platform.ref}`;
    const entry = refs.get(key);
    if (entry) entry.points.push(at);
    else refs.set(key, { layer: platform.layer, ref: platform.ref, points: [at] });
  }
  const platforms = [...refs.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, { layer, ref, points }]): IconCandidate => ({
      kind: 'platform',
      layer: 'stationNames',
      key: `platform/${key}`,
      name: ref,
      glyphs: [],
      // "8;9": the platform of tracks 8 and 9.
      text: ref.split(';').join('/'),
      pos: mean(points),
      liftM: layer * levelM,
      maxMpp: iconRules.maxMpp.platform,
    }));
  // Stops: tram stops and the road's bus stops, merged by name where they lie close together.
  const points: { name: string; glyph: IconGlyph; pos: Vec2; id: string }[] = [];
  for (const stop of city.rail?.tramStops ?? []) {
    if (stop.layer < 0) continue;
    const pos = tramStopPos(city, stop);
    if (pos) points.push({ name: stop.name, glyph: 'tram', pos, id: stop.id });
  }
  for (const stop of city.transit?.stops ?? [])
    if (stop.kind === 'road' && stop.pos && stop.name)
      points.push({ name: stop.name, glyph: 'bus', pos: stop.pos, id: stop.id });
  const groups: (typeof points)[] = [];
  for (const point of points) {
    const group = groups.find(
      (g) =>
        g[0]!.name === point.name &&
        Math.hypot(g[0]!.pos.x - point.pos.x, g[0]!.pos.y - point.pos.y) <= iconRules.mergeM,
    );
    if (group) group.push(point);
    else groups.push([point]);
  }
  const stops = groups
    .map((group): IconCandidate => ({
      kind: 'stop',
      layer: 'stopNames',
      key: `stop/${group[0]!.name}/${group.map((p) => p.id).sort()[0]}`,
      name: group[0]!.name,
      glyphs: glyphOrder.filter((g) => group.some((p) => p.glyph === g)),
      pos: mean(group.map((p) => p.pos)),
      maxMpp: iconRules.maxMpp.stop,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [...stations, ...platforms, ...stops, ...airportRefs(source)];
}

/** Plan v2 step 7: the airport's runway designators at their thresholds, then its gate and stand
 * refs, as text chips. */
export function airportRefs(source: CityGeometry): IconCandidate[] {
  const airport = source.airport;
  if (!airport) return [];
  const chip = (key: string, text: string, pos: Vec2, maxMpp: number): IconCandidate => ({
    kind: 'airport',
    layer: 'airportOverlay',
    key: `airport/${key}`,
    name: text,
    glyphs: [],
    text,
    pos,
    maxMpp,
  });
  const byKey = <T>(record: Record<string, T>) =>
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const { maxMpp } = iconRules;
  return [
    ...byKey(airport.runways).flatMap(([id, runway]) =>
      runway.ends.map((end) =>
        chip(`runway/${id}/${end.designator}`, end.designator, end.threshold.pos, maxMpp.runway),
      ),
    ),
    ...byKey(airport.gates).flatMap(([id, gate]) =>
      gate.ref ? [chip(`gate/${id}`, gate.ref, gate.pos, maxMpp.gate)] : [],
    ),
    ...byKey(airport.stands).flatMap(([id, stand]) =>
      stand.ref ? [chip(`stand/${id}`, stand.ref, stand.pos, maxMpp.stand)] : [],
    ),
  ];
}

/** Places the icons for a camera, in order: each in view, near enough for its kind, not hidden
 * behind a building, and clear of the chips placed before it. Their boxes go into `occupied`. */
export function placeIcons(
  candidates: readonly IconCandidate[],
  view: LabelView,
  pointHeight: (p: Vec2) => number,
  hidden: readonly Occluders[],
  occupied: Occupancy,
): PlacedIcon[] {
  const p = new Projector(view);
  const pad = iconRules.paddingPx;
  const result: PlacedIcon[] = [];
  for (const c of candidates) {
    const anchor = seenPoint(c, p, view, pointHeight, hidden);
    if (!anchor) continue;
    const { width, height } = iconSize(c);
    const box = [
      p.sx - width / 2 - pad,
      p.sy - height / 2 - pad,
      p.sx + width / 2 + pad,
      p.sy + height / 2 + pad,
    ];
    if (!occupied.free(box)) continue;
    occupied.add(box);
    result.push({ candidate: c, anchor, width, height });
  }
  return result;
}

/** Where a point shows for the projector's camera: the point itself, or where something hides
 * it a seen spot inside its area; null out of view, hidden, or where the ground there is more than
 * `maxMpp` metres to a pixel. The projector is left on the returned point. */
export function seenPoint(
  c: { pos: Vec2; liftM?: number; area?: readonly Vec2[]; maxMpp: number },
  p: Projector,
  view: LabelView,
  pointHeight: (p: Vec2) => number,
  hidden: readonly Occluders[],
): Spot | null {
  let { x, y } = c.pos;
  let h = pointHeight(c.pos) + (c.liftM ?? 0);
  if (!p.project(x, y, h)) return null;
  if (p.depth / p.focal > c.maxMpp) return null;
  if (hidden.some((o) => o.blocked(p.eye, x, y, h, true))) {
    const spot = c.area ? visibleSpot(c.area, c.pos, p, [...hidden], pointHeight) : null;
    if (!spot) return null;
    ({ x, y, h } = spot);
    p.project(x, y, h);
  }
  if (p.sx < 0 || p.sx > view.width || p.sy < 0 || p.sy > view.height) return null;
  return { x, y, h };
}

/** Sprites are drawn at this many texels per pixel. */
const spriteScale = 3;

/** Each chip's sprite: its body in red, its border in green and its glyphs or text in blue, so
 * the shader colours them for the appearance. */
class IconAtlas {
  readonly canvas = document.createElement('canvas');
  readonly texture: CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  private readonly cells = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  private x = 0;
  private y = 0;
  private row = 0;
  dirty = false;

  constructor() {
    this.canvas.width = 512;
    this.canvas.height = 256;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true })!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.magFilter = LinearFilter;
  }

  /** Forgets every sprite, to draw them again (once the ref font has loaded). */
  reset() {
    this.cells.clear();
    this.x = this.y = this.row = 0;
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.dirty = true;
  }

  cell(c: Pick<IconCandidate, 'glyphs' | 'text'>) {
    const key = c.text !== undefined ? `text:${c.text}` : c.glyphs.join('+');
    let cell = this.cells.get(key);
    if (cell) return cell;
    const { width, height } = iconSize(c);
    const w = width * spriteScale,
      h = height * spriteScale;
    if (this.x + w > this.canvas.width) {
      this.x = 0;
      this.y += this.row + 2;
      this.row = 0;
    }
    if (this.y + h > this.canvas.height) this.grow();
    cell = { x: this.x, y: this.y, width: w, height: h };
    this.x += w + 2;
    this.row = Math.max(this.row, h);
    this.draw(c, cell);
    this.cells.set(key, cell);
    this.dirty = true;
    return cell;
  }

  private grow() {
    const old = this.context.getImageData(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.height *= 2;
    this.context.putImageData(old, 0, 0);
    this.texture.dispose();
  }

  private draw(
    c: Pick<IconCandidate, 'glyphs' | 'text'>,
    cell: { x: number; y: number; width: number; height: number },
  ) {
    const s = spriteScale;
    const scratch = document.createElement('canvas');
    scratch.width = cell.width;
    scratch.height = cell.height;
    const g = scratch.getContext('2d', { willReadFrequently: true })!;
    const layer = (paint: () => void) => {
      g.clearRect(0, 0, cell.width, cell.height);
      g.save();
      paint();
      g.restore();
      return g.getImageData(0, 0, cell.width, cell.height).data;
    };
    const body = layer(() => {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, cell.width, cell.height);
    });
    const border = layer(() => {
      g.strokeStyle = '#fff';
      g.lineWidth = s;
      g.strokeRect(s / 2, s / 2, cell.width - s, cell.height - s);
    });
    const ink = layer(() => {
      g.fillStyle = g.strokeStyle = '#fff';
      if (c.text !== undefined) {
        g.font = `600 ${iconRules.fontPx * s}px "Geist Mono", Consolas, monospace`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(c.text, cell.width / 2, cell.height / 2 + 0.5 * s);
        return;
      }
      const r = iconRules;
      const inset = (r.chipPx - r.glyphPx) / 2;
      c.glyphs.forEach((glyph, i) => {
        g.save();
        g.translate((inset + i * (r.glyphPx + r.gapPx)) * s, inset * s);
        g.scale((r.glyphPx / 16) * s, (r.glyphPx / 16) * s);
        g.lineWidth = 1.5 * (16 / r.glyphPx);
        g.lineCap = g.lineJoin = 'round';
        g.stroke(new Path2D(iconPaths[glyph]));
        g.restore();
      });
    });
    const out = this.context.createImageData(cell.width, cell.height);
    for (let i = 0; i < out.data.length; i += 4) {
      out.data[i] = body[i + 3]!;
      out.data[i + 1] = border[i + 3]!;
      out.data[i + 2] = ink[i + 3]!;
      // Opaque, so no premultiplication touches the channels.
      out.data[i + 3] = 255;
    }
    this.context.putImageData(out, cell.x, cell.y);
  }
}

const vertexShader = /* glsl */ `
attribute vec3 anchor;
attribute vec4 box;
attribute vec4 cell;
attribute vec2 tone;
uniform vec2 viewport;
uniform vec3 inks[2];
varying vec2 vUv;
varying vec3 vInk;
varying float vAlpha;
void main() {
  vec4 clip = projectionMatrix * viewMatrix * vec4(anchor, 1.0);
  // Facing the screen at its size in pixels, its middle on a whole pixel so the border is sharp.
  vec2 centre = floor((clip.xy / clip.w * 0.5 + 0.5) * viewport + 0.5);
  vec2 pixel = centre + box.xy + position.xy * box.zw;
  gl_Position = clip.w > 0.0 ? vec4(pixel / viewport * 2.0 - 1.0, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  vUv = mix(cell.xy, cell.zw, position.xy + 0.5);
  vInk = inks[int(tone.x)];
  vAlpha = tone.y;
}`;
const fragmentShader = /* glsl */ `
uniform sampler2D map;
uniform vec3 fill;
uniform vec3 edge;
uniform float fillAlpha;
varying vec2 vUv;
varying vec3 vInk;
varying float vAlpha;
void main() {
  vec3 t = texture2D(map, vUv).rgb;
  vec3 colour = mix(mix(fill, edge, t.g), vInk, t.b);
  float a = max(max(t.r * fillAlpha, t.g), t.b) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(colour, a);
}`;

const rgb = (hex: number) =>
  new Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);

/** The icon layer: placed with the labels when the camera settles, drawn as one instanced mesh. */
export class MapIcons {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private candidates: readonly IconCandidate[] = [];
  private shown: readonly IconCandidate[] = [];
  private layers: IconLayers | undefined;
  private placedIcons: PlacedIcon[] = [];
  private atlas: IconAtlas | undefined;
  private capacity = 0;
  private readonly uniforms = {
    map: { value: new Texture() },
    viewport: { value: new Vector2(1, 1) },
    inks: { value: [new Vector3(), new Vector3()] },
    fill: { value: new Vector3() },
    edge: { value: new Vector3() },
    fillAlpha: { value: 0.92 },
  };

  constructor() {
    const material = new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new Mesh(new InstancedBufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1e6 + 2;
    this.setColours(style.label);
    if (typeof document !== 'undefined' && typeof Path2D !== 'undefined') {
      this.atlas = new IconAtlas();
      // Platform refs are set in Geist Mono: drawn again once it has loaded.
      void document.fonts?.load(`600 ${iconRules.fontPx * spriteScale}px "Geist Mono"`).then(() => {
        this.atlas!.reset();
        this.fill();
      });
    }
  }

  setCity(city: CompiledCity, source: CityGeometry) {
    this.candidates = iconCandidates(city, source);
    this.shown = this.filter();
    this.placedIcons = [];
    this.fill();
  }

  setLayers(layers: IconLayers) {
    this.layers = { ...layers };
    this.shown = this.filter();
  }

  private filter() {
    const layers = this.layers;
    return this.candidates.filter((c) =>
      layers ? Boolean(layers[c.layer]) : c.layer !== 'airportOverlay',
    );
  }

  setColours(label: MapPalette['label']) {
    const fill = rgb(label.halo),
      ink = rgb(label.street);
    this.uniforms.fill.value.copy(fill);
    this.uniforms.edge.value.copy(fill).lerp(ink, 0.22);
    this.uniforms.inks.value[0]!.copy(rgb(label.station));
    this.uniforms.inks.value[1]!.copy(ink);
  }

  /** Places the shown icons for `view` ahead of the names; their boxes go into `occupied`. */
  place(
    view: LabelView,
    pointHeight: (p: Vec2) => number,
    hidden: readonly Occluders[],
    occupied: Occupancy,
  ) {
    this.uniforms.viewport.value.set(view.width, view.height);
    this.placedIcons = placeIcons(this.shown, view, pointHeight, hidden, occupied);
    this.fill();
  }

  setViewport(width: number, height: number) {
    this.uniforms.viewport.value.set(width, height);
  }

  /** Hides every icon until the next placement. */
  clear() {
    this.placedIcons = [];
    this.fill();
  }
  /** Without a city, as before the first. */
  clearCity() {
    this.candidates = this.shown = [];
    this.clear();
  }

  get placed(): readonly PlacedIcon[] {
    return this.placedIcons;
  }

  get counts() {
    let station = 0,
      stop = 0;
    for (const { candidate } of this.placedIcons)
      if (candidate.kind === 'station') station++;
      else if (candidate.kind === 'stop') stop++;
    return { station, stop };
  }

  private fill() {
    const icons = this.placedIcons;
    if (icons.length > this.capacity) {
      this.capacity = Math.max(64, 2 * icons.length);
      const quad = new PlaneGeometry(1, 1);
      const geometry = new InstancedBufferGeometry();
      geometry.index = quad.index;
      geometry.setAttribute('position', quad.getAttribute('position'));
      for (const [name, size] of [
        ['anchor', 3],
        ['box', 4],
        ['cell', 4],
        ['tone', 2],
      ] as const)
        geometry.setAttribute(
          name,
          new InstancedBufferAttribute(new Float32Array(this.capacity * size), size),
        );
      this.mesh.geometry.dispose();
      this.mesh.geometry = geometry;
    }
    const geometry = this.mesh.geometry;
    if (this.capacity) {
      const atlas = this.atlas;
      // Every cell first: the atlas may grow, which moves the texture coordinates.
      const cells = atlas ? icons.map(({ candidate }) => atlas.cell(candidate)) : [];
      const attribute = (name: string) => geometry.getAttribute(name) as InstancedBufferAttribute;
      const anchor = attribute('anchor'),
        box = attribute('box'),
        cell = attribute('cell'),
        tone = attribute('tone');
      icons.forEach((icon, k) => {
        anchor.setXYZ(k, icon.anchor.x, icon.anchor.h, icon.anchor.y);
        box.setXYZW(k, 0, 0, icon.width, icon.height);
        const c = cells[k];
        if (c && atlas) {
          const w = atlas.canvas.width,
            h = atlas.canvas.height;
          // The texture is flipped: a canvas row y is at v = 1 - y / height.
          cell.setXYZW(k, c.x / w, 1 - (c.y + c.height) / h, (c.x + c.width) / w, 1 - c.y / h);
        } else cell.setXYZW(k, 0, 0, 0, 0);
        tone.setXY(
          k,
          icon.candidate.kind === 'stop' || icon.candidate.kind === 'airport' ? 1 : 0,
          1,
        );
      });
      for (const a of [anchor, box, cell, tone]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, icons.length * a.itemSize);
        a.needsUpdate = true;
      }
      if (atlas?.dirty) {
        atlas.texture.needsUpdate = true;
        atlas.dirty = false;
      }
      if (atlas) this.uniforms.map.value = atlas.texture;
    }
    geometry.instanceCount = icons.length;
    this.mesh.visible = icons.length > 0;
  }

  destroy() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.atlas?.texture.dispose();
  }
}
