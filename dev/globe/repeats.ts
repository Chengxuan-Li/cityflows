// Prototype (not for main): rows of numbers that come again, found by their bits.

/** The distinct rows in the order they come, and for each row 0 if it is the next of them, else how
 * many distinct rows ago it came. */
export function repeats(values: Int32Array, stride: number) {
  const count = values.length / stride;
  const codes = new Uint32Array(count),
    kept = new Int32Array(values.length);
  // Open addressing: a slot holds a distinct row's number, plus one.
  const size = 2 ** Math.ceil(Math.log2(count * 2 + 2)),
    slots = new Uint32Array(size);
  let distinct = 0;
  for (let row = 0; row < count; row++) {
    const from = row * stride;
    let hash = 0;
    for (let c = 0; c < stride; c++) {
      hash = Math.imul(hash ^ values[from + c]!, 0x9e3779b1);
      hash ^= hash >>> 15;
    }
    let slot = hash & (size - 1);
    for (;;) {
      const found = slots[slot]!;
      if (!found) {
        slots[slot] = distinct + 1;
        for (let c = 0; c < stride; c++) kept[distinct * stride + c] = values[from + c]!;
        distinct++;
        break;
      }
      let c = 0;
      while (c < stride && kept[(found - 1) * stride + c] === values[from + c]) c++;
      if (c === stride) {
        codes[row] = distinct - found + 1;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  return { codes, distinct: kept.subarray(0, distinct * stride) };
}
