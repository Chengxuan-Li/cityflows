/** The page "Bring your reconstruction" (earth-bring.html): text, and two links. */
import skillUrl from '../../../docs/skills/import-reconstruction.md?url&no-inline';
import { reconstructionIssue } from '../invite/issue';

const link = (id: string) => document.getElementById(id) as HTMLAnchorElement;
link('offer').href = reconstructionIssue();
link('skill').href = skillUrl;
