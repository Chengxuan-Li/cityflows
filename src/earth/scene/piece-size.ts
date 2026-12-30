/** The sides of the piece of ground that stands in full, metres: it opens small, and grows while the visitor
 * looks. Each is a network of its own, whole, so that no street is cut inside it. */
export const PIECE_SIDES_M = [1600, 2400, 3200] as const;
export const PIECE_M: number = PIECE_SIDES_M[0];
