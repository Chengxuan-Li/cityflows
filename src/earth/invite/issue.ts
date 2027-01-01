/** The prefilled GitHub issues that the invitations open. The page sends nothing: the visitor's own
 * browser opens the address, and the visitor reads and submits the issue there.
 *
 * The addresses give a title and a body, not a form (.github/ISSUE_TEMPLATE): GitHub takes these
 * whether or not the repository's default branch has the forms yet. */
import type { Rules } from '../contract';
import type { Place } from '../page/address';
import { coordinates, nameToTell } from '../page/place-words';

export const REPOSITORY = 'https://github.com/Chengxuan-Li/cityflows';
/** GitHub refuses addresses over about 8,000 characters. */
export const MAX_URL = 7800;

const issue = (title: string, body: string) =>
  `${REPOSITORY}/issues/new?${new URLSearchParams({ title, body }).toString()}`;

/** The terms of a proposal, in the issue and in the dialog; the form (rules.yml) says the same. */
export const RULES_OFFER =
  'By opening this issue I offer these rules under CC BY 4.0, credited to the name above.';

/** A text of someone else's as code in the issue: no markup, link or mention in it is followed. */
const inert = (text: string) => `\`${text.replace(/\s+/g, ' ').replaceAll('`', "'").trim()}\``;

/** The rules as a file: the known fields alone, a colour to a line. */
export function rulesFile(rules: Rules): string {
  const { name, author, source, licence, credit } = rules;
  const { defaultHeightM, apartmentHeightM, roofShapes, apartmentRoofShapes, roofPitchDeg } = rules;
  const { roofColours, flatRoofColours, wallColours } = rules;
  const file = {
    ...{ name, author, source, licence, credit },
    ...{ defaultHeightM, apartmentHeightM, roofShapes, apartmentRoofShapes, roofPitchDeg },
    roofColours,
    // As rules/validate.ts reads it: an empty list would take `roofColours`.
    flatRoofColours: flatRoofColours?.length === 0 ? null : flatRoofColours,
    wallColours,
  };
  return JSON.stringify(file, null, 2).replace(
    /\{\n\s+("colour": "#\w+"),\n\s+("share": [\d.e+-]+)\n\s+\}/g,
    '{ $1, $2 }',
  );
}

export interface Proposal {
  /** Undefined where the visitor chose no named place. */
  place?: Place;
  /** The middle of the view. */
  at: { lon: number; lat: number };
  rules: Rules;
  /** What the prompt's rules were made from, if they were of the library (rules/origin.ts). */
  basis?: string;
  /** The page's address with this view and these rules. */
  link: string;
}

/** The issue that proposes rules for a place. Where they are too long for an address, `paste` is the
 * body, and the address asks for it. */
export function rulesIssue({ place, at, rules, basis, link }: Proposal): {
  url: string;
  paste?: string;
} {
  const where = coordinates(at);
  const name = nameToTell(place);
  const title = `Rules for ${name ?? where}`;
  const land =
    place?.country && /^[A-Z]{2}$/.test(place.country)
      ? new Intl.DisplayNames('en', { type: 'region', fallback: 'none' }).of(place.country)
      : undefined;
  const codes = [land && `${land} (${place!.country})`, !land && place?.country, place?.subdivision]
    .filter(Boolean)
    .join(', ');
  const body = [
    `Place: ${name ? inert(name) : 'not named'}`,
    `Country and subdivision: ${codes || 'not known'}`,
    `Latitude, longitude: ${where}`,
    `Your name (as it should be credited): ${rules.author ? inert(rules.author) : ''}`,
    ...(basis ? [basis] : []),
    '',
    // Each line of the file starts with a bracket or a quote, so none can end the block.
    '```json',
    rulesFile(rules),
    '```',
    '',
    // Without a name to tell, the link has none either; the page finds the country by the view.
    `This view with these rules: <${name ? link : link.replace(/&(name|in|region)=[^&]*/g, '')}>`,
    '',
    RULES_OFFER,
  ].join('\n');
  const url = issue(title, body);
  return url.length <= MAX_URL
    ? { url }
    : { url: issue(title, 'Paste the copied text here, in place of this line.'), paste: body };
}

/** What we ask of someone who offers a reconstruction; the form asks the same. */
export const reconstructionQuestions = [
  'Project',
  'Where it is',
  'What it covers',
  'Format',
  'Size',
  'Link to the files or to a viewer',
  'How it was made',
  'Authors, as they should be credited',
  'Publication',
  'Licence',
  'Who should prepare it for the page',
  'Contact',
] as const;

export const reconstructionIssue = () =>
  issue(
    'Reconstruction: ',
    reconstructionQuestions.map((question) => `### ${question}\n\n`).join('\n'),
  );
