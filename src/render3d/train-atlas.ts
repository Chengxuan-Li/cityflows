import { CanvasTexture, SRGBColorSpace } from 'three';

/** Four columns of 256 px. The first four 64 px rows hold printed markings,
 * the rest hold 32 px LED displays. Slot zero is the unlettered display. */
export const marks = {
  db: 0,
  ice: 1,
  sbahn: 2,
  doubledeck: 3,
  intercity: 4,
  vgf: 5,
  nightjet: 6,
  flixtrain: 7,
  hlb: 8,
  vias: 9,
  second: 10,
  first: 11,
};
const family = 'Arimo, Arial, sans-serif';
const capacity = ((2048 - 256) / 32) * 4;

export class TrainAtlas {
  readonly texture: CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly slots = new Map<string, number>();
  private readonly labels: string[] = [];
  private readonly used = new Uint32Array(capacity);
  private frame = 1;
  private next = 1;

  constructor() {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 2048;
    const ctx = (this.ctx = canvas.getContext('2d')!);
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this.paintMarks();
    // Canvas retains the fallback glyphs even after the bundled face becomes available.
    void document.fonts.load('bold 54px Arimo', 'DB Ł').then(() => {
      this.paintMarks();
      this.labels.forEach((label, slot) => this.paintDisplay(slot, label));
      this.texture.needsUpdate = true;
    });
  }

  private paintMarks() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, 1024, 256);
    const print = (id: number, word: string, color: string, font = 'bold 54px') => {
      ctx.fillStyle = color;
      ctx.font = font + ' ' + family;
      ctx.fillText(word, 128 + 256 * (id % 4), 34 + 64 * Math.floor(id / 4), 245);
    };
    // Typeset the signs here, with no images or external typefaces.
    ctx.fillStyle = '#e50019';
    ctx.beginPath();
    ctx.roundRect(79, 3, 98, 58, 8);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillRect(85, 9, 86, 46);
    print(marks.db, 'DB', '#df001a', '900 45px');
    print(marks.ice, 'ICE', '#676b70', 'italic 900 65px');
    print(marks.sbahn, 'S-Bahn', '#fff', 'bold 46px');
    print(marks.doubledeck, 'DB Regio', '#fff', 'bold 46px');
    print(marks.intercity, 'Intercity', '#494c50', 'italic bold 49px');
    print(marks.vgf, 'VGF', '#fff', 'italic 900 63px');
    print(marks.nightjet, 'nightjet', '#fff', 'bold 55px');
    print(marks.flixtrain, 'FLIXTRAIN', '#fff', 'bold 48px');
    print(marks.hlb, 'HLB', '#bd1728', 'italic 900 62px');
    print(marks.vias, 'VIAS', '#184676', 'italic 900 62px');
    print(marks.second, '2', '#fff');
    print(marks.first, '1', '#fff');
  }

  private paintDisplay(slot: number, label: string) {
    const ctx = this.ctx,
      x = 256 * (slot % 4),
      y = 256 + 32 * Math.floor(slot / 4);
    ctx.clearRect(x, y, 256, 32);
    ctx.font = 'bold 26px ' + family;
    ctx.fillStyle = '#ffcb55';
    ctx.fillText(label, x + 128, y + 17, 248);
  }

  beginFrame() {
    this.frame++;
  }

  /** Called once per visible train. Only replacing a label dirties the texture.
   * A slot used earlier in this frame cannot be reassigned under another train. */
  display(line: string | null, destination: string | null) {
    if (!line && !destination) return 0;
    const label = line && destination ? line + '  ' + destination : (line || destination)!;
    let slot = this.slots.get(label);
    if (slot === undefined) {
      for (let i = 1; i < capacity; i++) {
        const index = this.next;
        this.next = index + 1 === capacity ? 1 : index + 1;
        if (this.used[index] !== this.frame) {
          slot = index;
          break;
        }
      }
      if (slot === undefined) return 0;
      const old = this.labels[slot];
      if (old !== undefined) this.slots.delete(old);
      this.labels[slot] = label;
      this.slots.set(label, slot);
      this.paintDisplay(slot, label);
      this.texture.needsUpdate = true;
    }
    this.used[slot] = this.frame;
    return slot;
  }
}
