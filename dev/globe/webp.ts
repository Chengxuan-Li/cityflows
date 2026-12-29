// Prototype (not for main): reads a lossless WebP picture, for the baker (bake.ts): Mapterhorn's height
// tiles are such pictures, and node cannot read them. A browser can, and the page does not use this. As
// RFC 9649, section 3, tells the form. The other, lossy one is refused: heights in colours bear no loss.
//
// A file has no checksum. What no encoder may write is refused, and so is a file of another length than it
// says. But a damaged one can be a picture of other pixels all the same, and nothing here can tell that.

/** A picture's pixels, four bytes each (red, green, blue, alpha), as a canvas gives them. */
export interface Picture {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

/** A canonical prefix code: how many codes there are of each length, and the symbols in order. */
interface Code {
  counts: Uint16Array;
  symbols: Uint16Array;
  /** The one symbol of a code that has no other, and takes no bits. */
  only?: number;
}
const wrongCode = (what: string) => new Error(`a WebP picture with a code that is ${what}`);
const beyondAlphabet = 'beyond its alphabet';
/** Throws unless the lengths are those of a whole code: every row of bits means one symbol. One with a
 * single symbol takes no bits, whatever length it is given, and one with none is read as the symbol 0. */
function codeOf(lengths: Uint8Array): Code {
  const counts = new Uint16Array(16);
  for (const length of lengths) counts[length]!++;
  counts[0] = 0;
  const at = new Uint16Array(17);
  for (let n = 1; n < 16; n++) at[n + 1] = at[n]! + counts[n]!;
  const symbols = new Uint16Array(at[16]!);
  const taken = counts.reduce((sum, count, length) => sum + count * 2 ** (15 - length), 0);
  if (symbols.length > 1 && taken !== 2 ** 15) throw wrongCode('not complete');
  lengths.forEach((length, symbol) => {
    if (length) symbols[at[length]!++] = symbol;
  });
  return { counts, symbols, ...(symbols.length < 2 && { only: symbols[0] ?? 0 }) };
}

/** The places that the 120 short distances mean, `[left, up]` of the pixel, the nearest first. */
const nearPlaces = Array.from({ length: 128 }, (_, i) => [8 - (i % 16), i >> 4] as const)
  .filter(([x, y]) => y > 0 || x > 0)
  .sort(([ax, ay], [bx, by]) => ax * ax + ay * ay - bx * bx - by * by || by - ay || bx - ax);
const lengthOrder = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

const average = (a: number, b: number) => (((a ^ b) & 0xfefefefe) >>> 1) + (a & b);
const plus = (a: number, b: number) =>
  ((((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00) |
    (((a & 0xff00ff) + (b & 0xff00ff)) & 0xff00ff)) >>>
  0;
/** A colour of which each byte is made of those of three others. */
const byBytes = (
  a: number,
  b: number,
  c: number,
  f: (a: number, b: number, c: number) => number,
) => {
  let out = 0;
  for (let s = 0; s < 32; s += 8)
    out |= Math.max(0, Math.min(255, f((a >>> s) & 255, (b >>> s) & 255, (c >>> s) & 255))) << s;
  return out;
};
const apart = (a: number, b: number) => {
  let sum = 0;
  for (let s = 0; s < 32; s += 8) sum += Math.abs(((a >>> s) & 255) - ((b >>> s) & 255));
  return sum;
};
/** The predictors, by number, from the pixels to the left, above, above right and above left. */
const predictors: ((l: number, t: number, tr: number, tl: number) => number)[] = [
  () => 0xff000000,
  (l) => l,
  (_l, t) => t,
  (_l, _t, tr) => tr,
  (_l, _t, _tr, tl) => tl,
  (l, t, tr) => average(average(l, tr), t),
  (l, _t, _tr, tl) => average(l, tl),
  (l, t) => average(l, t),
  (_l, t, _tr, tl) => average(tl, t),
  (_l, t, tr) => average(t, tr),
  (l, t, tr, tl) => average(average(l, tl), average(t, tr)),
  (l, t, _tr, tl) => (apart(t, tl) < apart(l, tl) ? l : t),
  (l, t, _tr, tl) => byBytes(l, t, tl, (a, b, c) => a + b - c),
  (l, t, _tr, tl) => byBytes(average(l, t), tl, 0, (a, b) => a + Math.trunc((a - b) / 2)),
];

/** The longest side of a picture that is read: twice that of a height tile. */
const MOST_PX = 1024;

/** A lossless WebP picture. Throws where the bytes are none, or can be told to be damaged. */
export function readWebp(file: Uint8Array): Picture {
  const name = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  if (name(0) !== 'RIFF' || name(8) !== 'WEBP') throw new Error('not a WebP picture');
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const cutOff = 'a WebP picture that is cut off';
  /** The end of the chunk at a place. An odd size is followed by a byte of nothing. */
  const endOf = (at: number) => {
    const size = at + 8 <= file.length ? view.getUint32(at + 4, true) : Infinity;
    if (at + 8 + size > file.length) throw new Error(cutOff);
    return at + 8 + size + (size % 2);
  };
  if (file.length < 12) throw new Error(cutOff);
  const told = 8 + view.getUint32(4, true);
  if (told > file.length) throw new Error(cutOff);
  const leftOver = 'a WebP picture with bytes left over';
  // An odd length is made even by some.
  if (file.length > told + (told % 2)) throw new Error(leftOver);
  let start = 12;
  while (endOf(start) < file.length && name(start) !== 'VP8L') start = endOf(start);
  if (file[start + 8] !== 0x2f) throw new Error('not a lossless WebP picture');

  let at = (start + 9) * 8;
  const end = (start + 8 + view.getUint32(start + 4, true)) * 8;
  const bit = () => {
    if (at >= end) throw new Error(cutOff);
    const value = (file[at >> 3]! >> (at & 7)) & 1;
    at++;
    return value;
  };
  const bits = (count: number) => {
    let value = 0;
    for (let i = 0; i < count; i++) value |= bit() << i;
    return value;
  };
  const symbolOf = ({ counts, symbols, only }: Code) => {
    if (only !== undefined) return only;
    let code = 0,
      first = 0,
      index = 0;
    for (let length = 1; length < 16; length++) {
      code |= bit();
      const count = counts[length]!;
      if (code - first < count) return symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw wrongCode('not there');
  };
  const readCode = (size: number): Code => {
    const lengths = new Uint8Array(size);
    if (bit()) {
      const two = bit();
      const symbols = [bits(bit() ? 8 : 1), ...(two ? [bits(8)] : [])];
      if (symbols.some((symbol) => symbol >= size)) throw wrongCode(beyondAlphabet);
      for (const symbol of symbols) lengths[symbol] = 1;
      return codeOf(lengths);
    }
    const ofLengths = new Uint8Array(19);
    const count = 4 + bits(4);
    for (let i = 0; i < count; i++) ofLengths[lengthOrder[i]!] = bits(3);
    const code = codeOf(ofLengths);
    let left = bit() ? 2 + bits(2 + 2 * bits(3)) : size;
    if (left > size) throw wrongCode(beyondAlphabet);
    for (let i = 0, before = 8; i < size && left > 0; left--) {
      const length = symbolOf(code);
      if (length < 16) {
        lengths[i++] = length;
        if (length) before = length;
      } else {
        const times = length === 16 ? 3 + bits(2) : length === 17 ? 3 + bits(3) : 11 + bits(7);
        if (i + times > size) throw wrongCode(beyondAlphabet);
        lengths.fill(length === 16 ? before : 0, i, i + times);
        i += times;
      }
    }
    return codeOf(lengths);
  };
  /** The number a prefix stands for, of a length or of a distance. */
  const numberOf = (prefix: number) => {
    if (prefix < 4) return prefix + 1;
    const extra = (prefix - 2) >> 1;
    return ((2 + (prefix & 1)) << extra) + bits(extra) + 1;
  };

  /** A picture as its codes say it, a colour (ARGB) a pixel. Only the outermost has several sets of
   * codes, told by a picture of its own. */
  const image = (width: number, height: number, outermost = false): Uint32Array => {
    const hasCache = bit(),
      cacheBits = hasCache ? bits(4) : 0;
    if (hasCache && (cacheBits < 1 || cacheBits > 11))
      throw new Error(`a WebP picture with a cache of ${cacheBits} bits`);
    const cache = new Uint32Array(cacheBits ? 1 << cacheBits : 0);
    let setBits = 0,
      setOf: Uint32Array | undefined,
      sets = 1;
    if (outermost && bit()) {
      setBits = bits(3) + 2;
      setOf = tiles(width, height, setBits).map((colour) => (colour >>> 8) & 0xffff);
      sets = setOf.reduce((most, set) => Math.max(most, set), 0) + 1;
    }
    const codes = Array.from({ length: sets }, () =>
      [280 + cache.length, 256, 256, 256, 40].map(readCode),
    );
    const across = (width + (1 << setBits) - 1) >> setBits;
    const out = new Uint32Array(width * height);
    let i = 0;
    const put = (colour: number) => {
      out[i++] = colour;
      if (cacheBits) cache[Math.imul(0x1e35a7bd, colour) >>> (32 - cacheBits)] = colour;
    };
    while (i < out.length) {
      const set = setOf
        ? setOf[(Math.floor(i / width) >> setBits) * across + ((i % width) >> setBits)]!
        : 0;
      const [green, red, blue, alpha, distance] = codes[set]! as [Code, Code, Code, Code, Code];
      const symbol = symbolOf(green);
      if (symbol < 256) {
        const r = symbolOf(red),
          b = symbolOf(blue);
        put(((symbolOf(alpha) << 24) | (r << 16) | (symbol << 8) | b) >>> 0);
      } else if (symbol < 280) {
        const length = numberOf(symbol - 256),
          far = numberOf(symbolOf(distance));
        const place = nearPlaces[far - 1];
        const back = place ? Math.max(1, place[0] + place[1] * width) : far - nearPlaces.length;
        if (back > i) throw new Error('a WebP picture that copies from before its start');
        const last = i + length;
        if (last > out.length) throw new Error('a WebP picture that copies to beyond its end');
        while (i < last) put(out[i - back]!);
      } else put(cache[symbol - 280]!);
    }
    return out;
  };
  /** A small picture of which each pixel says something of a square of a larger one. */
  const tiles = (width: number, height: number, size: number) =>
    image((width + (1 << size) - 1) >> size, (height + (1 << size) - 1) >> size);

  const width = bits(14) + 1,
    height = bits(14) + 1;
  if (Math.max(width, height) > MOST_PX)
    throw new Error(`a WebP picture of ${width} by ${height} pixels is too large`);
  // Whether it has an alpha, which a canvas would tell in the pixels.
  bit();
  const version = bits(3);
  if (version) throw new Error(`a WebP picture of version ${version}`);
  /** What undoes each change that was made to the colours, in the order they were made. */
  const undo: ((colours: Uint32Array) => Uint32Array)[] = [];
  let packedWidth = width;
  const changed = new Set<number>();
  while (bit()) {
    const kind = bits(2);
    if (changed.has(kind)) throw new Error('a WebP picture whose colours are changed twice alike');
    changed.add(kind);
    if (kind === 2)
      undo.push((colours) =>
        colours.map((c) => plus(c, (((c >>> 8) & 255) << 16) | ((c >>> 8) & 255))),
      );
    else if (kind === 3) {
      const palette = image(bits(8) + 1, 1);
      for (let i = 1; i < palette.length; i++) palette[i] = plus(palette[i]!, palette[i - 1]!);
      const { length } = palette;
      const shift = length > 16 ? 0 : length > 4 ? 1 : length > 2 ? 2 : 3;
      const across = (packedWidth + (1 << shift) - 1) >> shift,
        each = 8 >> shift;
      packedWidth = across;
      undo.push((colours) =>
        new Uint32Array(width * height).map((_, i) => {
          const x = i % width;
          const packed = colours[Math.floor(i / width) * across + (x >> shift)]! >>> 8;
          const entry = (packed >> ((x & ((1 << shift) - 1)) * each)) & ((1 << each) - 1);
          return palette[entry] ?? 0;
        }),
      );
    } else {
      const size = bits(3) + 2;
      const across = (packedWidth + (1 << size) - 1) >> size,
        line = packedWidth;
      const says = tiles(line, height, size);
      const saysOf = (i: number) =>
        says[(Math.floor(i / line) >> size) * across + ((i % line) >> size)]!;
      if (kind === 0)
        undo.push((colours) => {
          for (let i = 0; i < colours.length; i++) {
            const left = colours[i - 1]!,
              up = colours[i - line]!;
            const guess = !i
              ? 0xff000000
              : i < line
                ? left
                : i % line === 0
                  ? up
                  : (predictors[(saysOf(i) >>> 8) & 15] ?? predictors[0]!)(
                      left,
                      up,
                      colours[i - line + 1]!,
                      colours[i - line - 1]!,
                    );
            colours[i] = plus(colours[i]!, guess);
          }
          return colours;
        });
      else
        undo.push((colours) => {
          const signed = (byte: number) => (byte << 24) >> 24;
          const change = (by: number, of: number) => (signed(by) * signed(of)) >> 5;
          return colours.map((c, i) => {
            const by = saysOf(i),
              green = (c >>> 8) & 255;
            const red = (((c >>> 16) & 255) + change(by & 255, green)) & 255;
            const blue =
              ((c & 255) + change((by >>> 8) & 255, green) + change((by >>> 16) & 255, red)) & 255;
            return ((c & 0xff00ff00) | (red << 16) | blue) >>> 0;
          });
        });
    }
  }
  const coded = image(packedWidth, height, true);
  // Its last byte may have bits that say nothing.
  if (end - at >= 8) throw new Error(leftOver);
  const colours = undo.reduceRight((made, step) => step(made), coded);
  const pixels = new Uint8ClampedArray(4 * colours.length);
  colours.forEach((c, i) => {
    pixels[4 * i] = (c >>> 16) & 255;
    pixels[4 * i + 1] = (c >>> 8) & 255;
    pixels[4 * i + 2] = c & 255;
    pixels[4 * i + 3] = c >>> 24;
  });
  return { width, height, pixels };
}
