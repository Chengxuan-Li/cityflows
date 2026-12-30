import type { Whose } from '../page/whose';

/** Whose the rules on screen are, in the words of the rules panel: what a file says of itself stays
 * a claim. Plain text, for `textContent`. */
export const creditLine = ({ title, line }: Whose) => [title, line].filter(Boolean).join('\n');
