import { BufferAttribute, type BufferGeometry } from 'three';

/** The diorama's curved facades (docs/decisions/2026-12-08-map-styles.md). The buildings give each
 * wall segment its own flat normal, so a round tower reads as a ring of facets. A `smoothNormal`
 * attribute averages the wall normals that meet at a corner shallower than `creaseDeg`, so the light
 * rolls round the curve while real corners stay sharp. Added once per geometry; the geometry's
 * own normals are untouched, so the other styles keep their facets. */
/** The vertical corner line a wall vertex at (x, z) stands on: a key per 5 cm cell. */
export const facadeCell = (x: number, z: number) =>
  Math.round(x * 20) * 4194304 + Math.round(z * 20);

export function smoothFacadeNormals(geometry: BufferGeometry, creaseDeg = 32) {
  if (geometry.getAttribute('smoothNormal')) return;
  const normal = geometry.getAttribute('normal');
  const position = geometry.getAttribute('position');
  if (!(normal.array instanceof Float32Array) || !(position.array instanceof Float32Array))
    throw new Error('smoothFacadeNormals: the buildings carry float positions and normals');
  const n = normal.array,
    p = position.array;
  const out = n.slice();
  const crease = Math.cos((creaseDeg * Math.PI) / 180);
  // Wall vertices on the same vertical corner line, whatever their height: a key per 5 cm cell.
  const corners = new Map<number, number[]>();
  for (let i = 0; i < normal.count; i++) {
    if (Math.abs(n[i * 3 + 1]!) > 0.3) continue;
    const key = facadeCell(p[i * 3]!, p[i * 3 + 2]!);
    const list = corners.get(key);
    if (list) list.push(i);
    else corners.set(key, [i]);
  }
  for (const list of corners.values()) {
    if (list.length < 2) continue;
    for (const i of list) {
      let x = 0,
        z = 0;
      for (const j of list) {
        if (n[i * 3]! * n[j * 3]! + n[i * 3 + 2]! * n[j * 3 + 2]! < crease) continue;
        x += n[j * 3]!;
        z += n[j * 3 + 2]!;
      }
      const l = Math.hypot(x, z);
      if (!l) continue;
      const ny = n[i * 3 + 1]!,
        h = Math.sqrt(Math.max(0, 1 - ny * ny));
      out[i * 3] = (x / l) * h;
      out[i * 3 + 2] = (z / l) * h;
    }
  }
  geometry.setAttribute('smoothNormal', new BufferAttribute(out, 3));
}
