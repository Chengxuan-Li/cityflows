import { CanvasTexture, Group, InstancedMesh, Mesh, MeshBasicMaterial } from 'three';
import type { RailGraph } from '../network/rail';
import type { TrainTimetable } from '../network/trains';
import { liveries } from '../render/rail-brands';
import {
  departureDisplay,
  furnitureCounts,
  type DisplaySource,
  type FurnitureBox,
  type PlatformFurniture,
  type StationFurniture,
} from '../render/station-furniture';
import type { cityHeights } from './heights';
import { Platforms3D, platformLevel } from './platforms';
import {
  canopy,
  Parts,
  Signs,
  canvasTexture,
  documentCanvas,
  faces,
  hex,
  shift,
  type CreateCanvas,
  type Pose,
} from './station-parts';
import { Equipment, type PlatformClocks } from './station-amenities';
import { nameBoard, rect, screen, symbol, text, wayfinding } from './station-signs';

export { canvasTexture, documentCanvas, hex, type CreateCanvas } from './station-parts';
export const displayRefreshS = 30;

export class Stations3D {
  readonly group = new Group();
  readonly platforms: Platforms3D;
  readonly panels: InstancedMesh[];
  readonly displays: StationDisplay[] = [];
  readonly furnitureCounts: ReturnType<typeof furnitureCounts>;
  drawCount = 0;
  private readonly clocks: PlatformClocks;
  private bucket = 0;
  private source: DisplaySource;
  constructor(
    furniture: StationFurniture,
    private readonly rail: RailGraph,
    private readonly table: TrainTimetable,
    heights: ReturnType<typeof cityHeights>,
    create: CreateCanvas = documentCanvas,
  ) {
    this.furnitureCounts = furnitureCounts(furniture);
    this.platforms = new Platforms3D(furniture.slabs ?? [], heights.terrain.groundAt);
    this.group.add(this.platforms.group);
    const parts = new Parts(),
      lights = new Parts(),
      signs = new Signs();
    const equipment = new Equipment(parts, lights, signs);
    this.clocks = equipment.clocks;
    const screens = furniture.platforms.filter((p) => p.display);
    const n = 4;
    let sheet: CanvasTexture;
    const base = (p: PlatformFurniture, b: FurnitureBox): Pose => {
      const slab = this.platforms.byId.get(p.platform);
      return {
        ...b,
        z:
          heights.terrain.groundAt(b.x, b.y) + (slab ? platformLevel(slab, b) : p.layer * 5 + 0.06),
      };
    };
    for (const p of furniture.platforms) {
      const brand = p.brand ?? 'generic',
        { plate, metal } = liveries[brand];
      const post = (b: Pose, x: number, h: number) => {
        parts.box(b, x, h / 2, 0, 0.084, h, 0.088, metal);
        parts.box(b, x, 0.085, 0, 0.14, 0.17, 0.14, 0x878d90);
        parts.box(b, x, 0.018, 0, 0.26, 0.036, 0.22, 0x525957);
      };
      for (const box of p.boards) {
        const b = base(p, box);
        for (const s of [-1, 1]) post(b, s * (box.length / 2 - 0.32), 2.35);
        parts.box(b, 0, 2.08, 0, box.length + 0.06, 0.795, 0.126, 0x414a55);
        parts.box(b, 0, 2.49, 0, box.length + 0.12, 0.036, 0.19, 0xadb6ba);
        signs.add(brand + p.name, shift(b, 0, 2.08), box.length, 0.755, 0.134, 1024, 176, (g) =>
          nameBoard(g, brand, p.name),
        );
      }
      const a = p.amenities;
      for (const [i, box] of (a?.sections ?? []).entries()) {
        const b = base(p, box),
          ch = String.fromCharCode(65 + i);
        const low = p.shelters.some(
          (s) => Math.hypot(s.box.x - b.x, s.box.y - b.y) < s.box.length / 2 + 0.6,
        );
        const level = low ? 2.78 : 3.19;
        post(b, 0, level);
        const cross = { ...b, heading: b.heading + Math.PI / 2 };
        if (p.ref) {
          const ref = p.ref.replaceAll(';', ' / ');
          parts.box(b, 0, level - 0.73, 0, 1.08, 0.61, 0.104, metal);
          signs.add(
            'ref' + brand + ref,
            shift(b, 0, level - 0.73),
            1.04,
            0.58,
            0.115,
            260,
            145,
            (g) => {
              rect(g, hex(plate), 0, 0, 260, 145);
              text(g, ref, 130, 80, 231, 111);
            },
          );
        }
        parts.box(cross, 0, level, 0, 0.73, 0.76, 0.11, metal);
        signs.add(brand + ch, shift(cross, 0, level), 0.7, 0.73, 0.119, 160, 166, (g) => {
          rect(g, hex(plate), 0, 0, 160, 166);
          text(g, ch, 80, 91, 134, 140);
        });
      }
      if (a?.wayfinding) {
        const b = base(p, a.wayfinding);
        for (const s of [-1, 1]) post(b, s * 1.47, 2.83);
        parts.box(b, 0, 2.63, 0, 3.56, 0.62, 0.13, metal);
        signs.add('exit' + p.platform, shift(b, 0, 2.63), 3.5, 0.565, 0.14, 896, 144, (g) =>
          wayfinding(g, brand, p),
        );
      }
      let previous: Pose | undefined;
      for (const { box, mapped, soffitM } of p.shelters) {
        const b = base(p, box);
        const roofHeight =
          soffitM === undefined ? 3 : heights.terrain.groundAt(b.x, b.y) + soffitM - b.z;
        const start = shift(b, -box.length / 2, 0);
        const shared = !!previous && Math.hypot(start.x - previous.x, start.y - previous.y) < 0.6;
        canopy(
          parts,
          lights,
          b,
          box.length,
          box.width,
          metal,
          mapped ? Math.max(0.2, roofHeight) : undefined,
          shared,
        );
        previous = mapped ? shift(b, box.length / 2, 0) : undefined;
      }
      for (const box of p.benches) equipment.bench(base(p, box), brand);
      for (const box of p.bins) equipment.bin(base(p, box));
      if (a) {
        for (const box of a.lamps) equipment.lamp(base(p, box));
        for (const box of a.windscreens) equipment.windscreen(base(p, box), brand);
        if (a.clock) equipment.clock(base(p, a.clock));
        if (a.poster) equipment.case(base(p, a.poster), p);
        for (const kind of ['machine', 'validator', 'help'] as const) {
          const box = a[kind];
          if (box) equipment.point(base(p, box), brand, kind);
        }
      }
      if (!p.display) continue;
      const b = base(p, p.display);
      const width = p.display.length,
        centre = 2.98,
        height = 1.72;
      for (const s of [-1, 1]) post(b, s * (width / 2 - 0.38), centre);
      parts.box(b, 0, centre, 0, width + 0.1, height + 0.105, 0.27, 0x252c38);
      parts.box(b, 0, centre + height / 2 + 0.07, 0, width + 0.18, 0.055, 0.41, 0x59616a);
      parts.box(b, 0, centre - height / 2 - 0.045, 0, width + 0.08, 0.05, 0.295, 0x89939a);
      const index = this.displays.length,
        slot = index % n;
      if (!slot) sheet = canvasTexture(create(1024, 384 * Math.min(n, screens.length - index)));
      const map = sheet!;
      const geometry = faces(),
        uv = geometry.getAttribute('uv');
      for (let i = 0; i < uv.count; i++)
        uv.setY(i, 1 - (slot * 384 + 2 + (1 - uv.getY(i)) * 380) / map.image.height);
      const mesh = new Mesh(geometry, new MeshBasicMaterial({ map }));
      mesh.scale.set(width, height, 0.281);
      mesh.position.set(b.x, b.z + centre, b.y);
      mesh.rotation.y = -b.heading;
      const display = new StationDisplay(this, map, p, mesh, slot);
      mesh.onBeforeRender = () => display.refresh(this.bucket);
      this.displays.push(display);
      this.group.add(mesh);
    }
    for (const e of furniture.entrances) {
      const slab = this.platforms.at(e, e.layer);
      const b = {
        ...e,
        heading: e.facing - Math.PI / 2,
        z: heights.terrain.groundAt(e.x, e.y) + (slab ? platformLevel(slab, e) : e.layer * 5),
      };
      const brand = e.brand ?? 'generic',
        { plate, metal } = liveries[brand];
      const marks =
        brand === 'generic'
          ? ['train']
          : brand === 'vgf'
            ? ['U']
            : ['DB', ...(e.sbahn ? ['S'] : []), ...(e.metro ? ['U'] : [])];
      parts.box(b, 0, 0.086, 0, 0.65, 0.172, 0.56, 0x8a929a);
      parts.box(b, 0, 1.88, 0, 0.35, 3.64, 0.26, metal);
      for (const side of [-1, 1]) parts.box(b, side * 0.177, 1.72, 0, 0.049, 3.31, 0.31, 0xbac3c6);
      parts.box(b, 0, 2.67, 0, 2.74, 0.66, 0.325, metal);
      signs.add('entrance' + brand + e.name, shift(b, 0, 2.67), 2.69, 0.61, 0.34, 768, 174, (g) => {
        rect(g, hex(plate), 0, 0, 768, 174);
        text(g, e.name, 384, 93, 707, 98);
      });
      const width = marks.length * 1.05 + (brand === 'db' ? 0.36 : 0);
      parts.box(b, 0, 3.74, 0, width + 0.06, 1.11, 0.35, metal);
      parts.box(b, 0, 4.328, 0, width + 0.12, 0.061, 0.424, 0x9fa8ae);
      const px = Math.round(width * 240);
      signs.add('marks' + marks.join(), shift(b, 0, 3.74), width, 1.05, 0.369, px, 252, (g) => {
        rect(g, brand === 'generic' ? hex(plate) : '#fff', 0, 0, px, 252);
        marks.forEach((id, i) =>
          symbol(
            g,
            id,
            126 + 252 * i + (brand === 'db' ? (i ? 86 : 43) : 0),
            126,
            id === 'DB' ? 218 : 229,
          ),
        );
      });
      if (brand === 'vgf')
        signs.add('vgf', shift(b, 0, 1.75), 0.34, 0.25, 0.29, 192, 140, (g) => {
          rect(g, '#fff', 0, 0, 192, 140);
          text(g, 'VGF', 96, 76, 165, 84, '#007579');
        });
    }
    equipment.build(this.group, create);
    parts.build(this.group);
    lights.build(this.group, 'light');
    this.panels = signs.build(this.group, create);
  }
  private reported = '';
  report(canvas: HTMLCanvasElement, visible: boolean) {
    const text = JSON.stringify([visible ? this.displays.map((d) => d.text) : [], this.drawCount]);
    if (text === this.reported) return;
    this.reported = text;
    canvas.dataset.stationDisplays = JSON.stringify(
      visible ? this.displays.map((d) => d.text) : [],
    );
    canvas.dataset.stationDisplayDraws = String(this.drawCount);
  }
  update(timeS: number, source?: DisplaySource) {
    if (Array.isArray(source) !== Array.isArray(this.source))
      for (const display of this.displays) display.stale();
    this.clocks.update(timeS);
    this.source = source;
    this.bucket = Math.floor(timeS / displayRefreshS);
  }
  get counts() {
    return this.furnitureCounts;
  }
  content(platform: string, bucket: number) {
    return departureDisplay(
      this.rail,
      this.table,
      platform,
      bucket * displayRefreshS,
      this.source,
      true,
    );
  }
}

export class StationDisplay {
  private drawn = NaN;
  private last = '';
  text = '';
  constructor(
    private readonly owner: Stations3D,
    readonly texture: CanvasTexture,
    private readonly p: PlatformFurniture,
    readonly mesh: Mesh,
    private readonly slot: number,
  ) {}
  get platform() {
    return this.p.platform;
  }
  stale() {
    this.drawn = NaN;
  }
  refresh(bucket: number) {
    if (bucket === this.drawn) return;
    this.drawn = bucket;
    const data = this.owner.content(this.platform, bucket);
    const key = JSON.stringify(data);
    if (key === this.last) return;
    this.last = key;
    this.text = [data.header, ...data.rows].join('\n');
    const ctx = (this.texture.image as HTMLCanvasElement).getContext('2d')!;
    ctx.save();
    ctx.translate(0, this.slot * 384);
    screen(ctx, this.p, data);
    ctx.restore();
    this.texture.needsUpdate = true;
    this.owner.drawCount++;
  }
}
