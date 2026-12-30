/** TASK-593: the `ref` of a context feature, the map object it was made from:
 * `osm:way/288924186`, `osm:node/4401`. A ring made from a relation names the relation and the
 * ring's lowest node id (`osm:relation/17368390#node/4401`), whether the relation gave one ring
 * or several: an extract that lacks some member ways gives fewer rings, and the rings it still
 * gives keep their refs. An id of zero or less (an object not yet uploaded, in a file) is
 * `local`. A generated town's refs are relabelled `gen` (`labelGenerated`). */
export function osmRef(
  type: 'node' | 'way' | 'relation',
  id: number,
  ring?: readonly number[],
): string {
  const ref = `${id > 0 ? 'osm' : 'local'}:${type}/${id}`;
  if (type !== 'relation' || !ring?.length) return ref;
  let lowest = ring[0]!;
  for (const node of ring) if (node < lowest) lowest = node;
  return `${ref}#node/${lowest}`;
}
