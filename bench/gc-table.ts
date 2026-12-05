import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import {
  BARS,
  DEFAULT_BLOCKS,
  SCALE,
  acceptedOverBar,
  geometryReading,
  pooledGeometry,
  pooledSize,
  readBars,
  type Bars,
  type DefaultImport,
  type GcRow,
  type GeometryColumn,
  type GeometryRow,
} from './gc-gates';

// TASK-465: rules 1 to 6 judged over the rows of `bench/gc-gates.ts`, and the table. A verdict is
// 'off' where the command switched the rule off (`GcRow.off`), 'n/a' where it does not apply (a
// fixture has no generator; a size read over its seeds has no rule 3 a row), and 'not run' where
// it should have run and did not: that fails like a broken bar (review 2026-12-02).
// Correctness bars hold on each run; the failed share is read on the mean of a source's runs.
// Usage: npm run gc-gates -- ... writes it; `node ... bench/gc-table.ts <out dir>` rewrites it.

export type Verdict = { pass: boolean; why: string[] } | 'off' | 'n/a' | 'not run';

/** Rule 6's yardstick: Freiburg's cold import and, right after it, each default-size source's
 * import alone, each in a process of its own with nothing else running (`--worker import`). */
export interface Yardstick {
  freiburgS: number | null;
  imports: Record<string, DefaultImport>;
}

export const failing = (v: Verdict) => v === 'not run' || (typeof v === 'object' && !v.pass);

const verdict = (why: (string | false)[]): Verdict => {
  const failed = why.filter((w): w is string => !!w);
  return { pass: !failed.length, why: failed };
};

/** Gated columns: every column but the inventories, which count what exists, not what is wrong,
 * and those the owner accepted over the bar (`acceptedOverBar`). */
export const gatedColumns = () =>
  (Object.keys(geometryReading) as GeometryColumn[]).filter(
    (column) => geometryReading[column] !== 'inventory' && !acceptedOverBar.includes(column),
  );

/** Rule 3 on one city's geometry, or several cities' pooled. Forks: 0 "outside" roads
 * (`BARS.forkPer1000`), as the contract recommends; the worst German city's (Freiburg's 9.8 per
 * 1,000 roads) is printed beside it, not gated. */
export function judgeGeometry(g: GeometryRow, bars: Bars): Verdict {
  return verdict([
    ...gatedColumns().map(
      (c) =>
        g.perRoad[c] > bars.worst[c] && `${c} ${round(g.perRoad[c])} > ${round(bars.worst[c])}`,
    ),
    g.forkPer1000 > BARS.forkPer1000 &&
      `${g.forkRoads} fork-class roads, ${round(g.forkPer1000)} per 1,000 > ${BARS.forkPer1000}`,
  ]);
}

/** Rules 1 to 6 of one row (index 0 is rule 1); rule 4's failed share is judged over the source,
 * and so are rule 3 for a size read over its seeds together (`pooledSize`) and rule 6's import. */
export function judgeRow(row: GcRow, bars: Bars): Verdict[] {
  const off = row.off ?? [];
  const ran = (rule: number, measured: unknown, judged: () => Verdict): Verdict =>
    off.includes(rule) ? 'off' : measured ? judged() : 'not run';
  const i = row.import;
  const rule1 = verdict([
    i.errors.length > 0 && `errors ${i.errors.join(', ')}`,
    i.roadTooShort > 0 && `${i.roadTooShort} road_too_short`,
    i.components !== 1 && `${i.components} components`,
    i.disconnectedRoads > 0 && `${i.disconnectedRoads} disconnected roads`,
    i.unsupportedTags > 0 && `${i.unsupportedTags} unsupported-tag warnings`,
  ]);
  const rule2 = ran(2, row.repeat, () =>
    verdict([
      row.repeat!.xmlHash !== row.xmlHash && 'XML hash differs in a second process',
      row.repeat!.cityHash !== row.cityHash && 'City hash differs in a second process',
    ]),
  );
  const rule3 = ran(3, row.geometry, () =>
    pooledSize(row.options) ? 'n/a' : judgeGeometry(row.geometry!, bars),
  );
  // Rule 4 holds at 0.15; full demand is reported, no bar (a row at another scale has 4 off). A
  // stalled head (a queue head still for 300 s at the end) is a jam the failure counts miss, so it
  // fails as the bundled cities' test fails it; respawns are reported.
  const m = row.morning!;
  const rule4 = ran(4, row.morning && (m.scale ?? SCALE) === SCALE, () =>
    verdict([
      !(m.completed > 0) && 'no completed trips',
      m.gridlocked > 0 && `${m.gridlocked} gridlocked`,
      m.noRoute > 0 && `${m.noRoute} no route`,
      m.stalledHeads > 0 && `${m.stalledHeads} stalled heads`,
      m.worstVisitS >= BARS.worstVisitS &&
        `worst visit ${m.worstVisitS.toFixed(0)} s on ${m.worstVisitRoad}`,
    ]),
  );
  const r = row.reach!;
  const rule5 = ran(5, row.reach, () =>
    verdict([
      r.places === 0 && 'no places',
      !!r.busPlan && r.stops === 0 && 'no bus stops with the bus plan on',
      r.unreachableByCar.length > 0 && `${r.unreachableByCar.length} places not by car`,
      // Rows written before the compiler's place diagnostics were read have neither list.
      (r.placesNoConnector?.length ?? 0) > 0 &&
        `${r.placesNoConnector.length} places without connectors`,
      (r.placesNoExit?.length ?? 0) > 0 && `${r.placesNoExit.length} places without a car exit`,
      r.walkOutside.length > 0 && `${r.walkOutside.length} places outside the walk core`,
      r.stopsOff.length > 0 && `${r.stopsOff.length} stops off a routable lane`,
    ]),
  );
  const { generateS } = row.time;
  const rule6 =
    generateS === null
      ? 'n/a'
      : verdict([generateS >= BARS.generateS && `generate ${generateS.toFixed(2)} s`]);
  return [rule1, rule2, rule3, rule4, rule5, rule6];
}

/** Rule 6's import of a default-size source: its import alone right after Freiburg's, on the same
 * machine with nothing else running; the rows' imports run `--jobs` at once and are reported only. */
export function judgeImport(source: string, rows: GcRow[], yard: Yardstick): string | false {
  if (rows[0]!.options?.blocks !== DEFAULT_BLOCKS) return false;
  const alone = yard.imports[source];
  if (!alone || !yard.freiburgS) return 'no import alone after Freiburg on this run';
  const ratio = alone.importS / yard.freiburgS;
  return ratio > BARS.importRatio && `import alone ${ratio.toFixed(2)} of Freiburg's`;
}

const meanShare = (rows: GcRow[]) => {
  const runs = rows.flatMap((r) =>
    r.morning && (r.morning.scale ?? SCALE) === SCALE ? [r.morning.failedShare] : [],
  );
  return runs.length ? runs.reduce((a, b) => a + b, 0) / runs.length : null;
};

/** A source's geometry pooled over its rows, where its size is read so; else null. */
export function sourceGeometry(rows: GcRow[]): GeometryRow | null {
  const measured = rows.flatMap((r) => (r.geometry ? [r.geometry] : []));
  return measured.length && pooledSize(rows[0]!.options) ? pooledGeometry(measured) : null;
}

/** Each source's rules over its rows: all rows must pass, and a row that did not run a rule fails
 * it ('not run' where none ran it); 'off' or 'n/a' where no row judged it; rule 4 also needs the
 * mean failed share under 2%; rule 3 of a pooled size is the pooled one; rule 6 adds the import
 * alone (`judgeImport`). */
export function judge(rows: GcRow[], bars: Bars, yard: Yardstick) {
  const verdicts = rows.map((row) => judgeRow(row, bars));
  const sources: Record<string, Verdict[]> = {};
  for (const source of new Set(rows.map((r) => r.source))) {
    const own = rows.filter((r) => r.source === source);
    const mine = rows.flatMap((r, k) => (r.source === source ? [verdicts[k]!] : []));
    const pooled = sourceGeometry(own);
    sources[source] = [0, 1, 2, 3, 4, 5].map((rule): Verdict => {
      if (rule === 2 && pooled) return judgeGeometry(pooled, bars);
      const all = mine.map((v) => v[rule]!);
      if (all.every((v) => v === 'not run')) return 'not run';
      const run = all.flatMap((v) => (typeof v === 'object' ? [v] : []));
      const why = [
        ...new Set([
          ...run.flatMap((v) => v.why),
          ...own.flatMap((r, k) => (all[k] === 'not run' ? [`not run on seed ${r.seed}`] : [])),
        ]),
      ];
      const share = rule === 3 ? meanShare(own) : null;
      if (share !== null && share >= BARS.failedShare)
        why.push(`failed ${(100 * share).toFixed(2)}% of local arrivals on the mean`);
      const alone = rule === 5 && run.length ? judgeImport(source, own, yard) : false;
      if (alone) why.push(alone);
      if (!run.length && !why.length) return all.includes('off') ? 'off' : 'n/a';
      return { pass: !why.length, why };
    });
  }
  return { rows: verdicts, sources };
}

const round = (n: number) => +n.toFixed(3);
const cell = (v: Verdict) =>
  typeof v === 'string' ? v : v.pass ? 'pass' : `FAIL: ${v.why.join('; ')}`;
const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
const table = (header: string[], rows: (string | number)[][]) =>
  [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n') + '\n';
const fixed = (n: number | null | undefined, digits = 2) =>
  n === null || n === undefined ? '-' : n.toFixed(digits);
const clock = (s: number) =>
  `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;

export function gcTable(rows: GcRow[], bars: Bars, yard: Yardstick): string {
  const { rows: verdicts, sources } = judge(rows, bars, yard);
  const freiburgImportS = yard.freiburgS;
  const id = (r: GcRow) => [r.source, r.seed];
  const geometry = Object.keys(sources).flatMap((source) => {
    const mine = rows.filter((r) => r.source === source && r.geometry);
    if (!mine.length) return [];
    const pooled = sourceGeometry(mine);
    const g = mine.map((r) => r.geometry!);
    const max = (pick: (g: GeometryRow) => number) => Math.max(...g.map(pick));
    return [
      pooled
        ? {
            label: `${source} (${mine.length} pooled)`,
            size: `${pooled.roads}, ${pooled.junctions}`,
            perRoad: pooled.perRoad,
            forkPer1000: pooled.forkPer1000,
            forkRoads: pooled.forkRoads,
          }
        : {
            label:
              mine.length > 1
                ? `${source} (worst of ${mine.length})`
                : `${source} ${mine[0]!.seed}`,
            size: `${max((x) => x.roads)}, ${max((x) => x.junctions)}`,
            perRoad: Object.fromEntries(
              Object.keys(geometryReading).map((c) => [
                c,
                max((x) => x.perRoad[c as GeometryColumn]),
              ]),
            ) as Record<GeometryColumn, number>,
            forkPer1000: max((x) => x.forkPer1000),
            forkRoads: max((x) => x.forkRoads),
          },
    ];
  });
  const ratio = (r: GcRow) =>
    r.time.importS !== null && freiburgImportS ? fixed(r.time.importS / freiburgImportS) : '-';
  return [
    `Freiburg's cold import on this run: ${fixed(freiburgImportS)} s. Bars: ${JSON.stringify(BARS)}.`,
    '',
    ...(Object.keys(yard.imports).length
      ? [
          "Rule 6's import: the default size alone, right after Freiburg's (the rows' imports run",
          '`--jobs` at once and are reported only).',
          '',
          table(
            ['Source', 'Seed', 'Generate s', 'Import s', 'Of Freiburg'],
            Object.entries(yard.imports).map(([source, x]) => [
              source,
              x.seed,
              fixed(x.generateS),
              fixed(x.importS),
              freiburgImportS ? fixed(x.importS / freiburgImportS) : '-',
            ]),
          ),
        ]
      : []),
    '## Rules by source',
    '',
    table(
      ['Source', 'Rows', 'Failed share (mean)', ...[1, 2, 3, 4, 5, 6].map((n) => `Rule ${n}`)],
      Object.entries(sources).map(([source, v]) => {
        const mine = rows.filter((r) => r.source === source);
        const share = meanShare(mine);
        return [
          source,
          mine.length,
          share === null ? '-' : `${(100 * share).toFixed(2)}%`,
          ...v.map(cell),
        ];
      }),
    ),
    '## Rules by row',
    '',
    table(
      ['Source', 'Seed', ...[1, 2, 3, 4, 5, 6].map((n) => `Rule ${n}`)],
      rows.map((r, k) => [...id(r), ...verdicts[k]!.map(cell)]),
    ),
    '## Import, repeat and time',
    '',
    table(
      [
        ...['Source', 'Seed', 'Roads', 'Nodes', 'Junctions', 'Errors', 'Too short', 'Components'],
        ...['Disconnected roads', 'Unsupported tags', 'XML hash', 'City hash', 'Repeat'],
        ...['Generate s', 'Import s (parallel)', 'Of Freiburg (reported)', 'Compile s'],
        ...['Audit s', 'Morning s', 'Row s'],
      ],
      rows.map((r) => [
        ...[...id(r), r.import.roads, r.import.nodes, r.geometry?.junctions ?? '-'],
        ...[r.import.errors.length, r.import.roadTooShort, r.import.components],
        ...[r.import.disconnectedRoads, r.import.unsupportedTags],
        ...[r.xmlHash?.slice(0, 12) ?? '-', r.cityHash?.slice(0, 12) ?? '-'],
        r.repeat
          ? r.repeat.xmlHash === r.xmlHash && r.repeat.cityHash === r.cityHash
            ? 'same'
            : 'differs'
          : '-',
        ...[fixed(r.time.generateS), fixed(r.time.importS), ratio(r), fixed(r.time.compileS)],
        ...[fixed(r.geometry?.auditS, 1), fixed(r.morning?.morningS, 1), fixed(r.time.rowS, 1)],
      ]),
    ),
    '## Morning, 07:00 to 10:00 (demand seed = city seed; rule 4 at 0.15, full demand reported)',
    '',
    table(
      [
        ...['Source', 'Seed', 'Scale', 'Persons', 'Completed', 'Failed', 'Gridlocked'],
        'No route',
        ...['No parking', 'Local arrivals', 'Failed share', 'Stalled heads', 'Respawns'],
        'Mean delay s',
        ...['Worst visit s (road)', 'State hash'],
      ],
      rows.flatMap((r) => {
        const m = r.morning;
        if (!m) return [];
        return [
          [
            ...[...id(r), m.scale ?? SCALE, m.persons, m.completed, m.failed, m.gridlocked],
            ...[m.noRoute, m.noParking, m.localArrivals, `${(100 * m.failedShare).toFixed(2)}%`],
            ...[m.stalledHeads, m.respawns ?? '-', m.meanDelayS.toFixed(1)],
            `${m.worstVisitS.toFixed(0)} (${m.worstVisitRoad || '-'}${m.worstVisitAtS ? ` at ${clock(m.worstVisitAtS)}` : ''})`,
            m.stateHash,
          ],
        ];
      }),
    ),
    '## Reach',
    '',
    table(
      [
        'Source',
        'Seed',
        'Places',
        'By car',
        'Outside the walk core',
        'Not on the walk graph',
        'Stops',
        'Stops off',
      ],
      rows.flatMap((r) => {
        const x = r.reach;
        if (!x) return [];
        return [
          [
            ...id(r),
            x.places,
            x.placesByCar,
            x.walkOutside.length,
            x.walkUnattached,
            x.stops,
            x.stopsOff.length,
          ],
        ];
      }),
    ),
    '## Geometry per 1,000 roads or junctions (maxima as they are)',
    '',
    'A size read over its seeds together shows the pooled reading; any other the worst seed on each',
    'measure.',
    '',
    table(
      ['Measure', 'Read', 'Bar (worst German)', ...geometry.map((g) => g.label)],
      [
        ['roads, junctions', '', '', ...geometry.map((g) => g.size)],
        ...(Object.keys(geometryReading) as GeometryColumn[]).map((c) => [
          c,
          acceptedOverBar.includes(c)
            ? `${geometryReading[c]}, reported, accepted over bar (owner 2026-12-02)`
            : geometryReading[c],
          round(bars.worst[c]),
          ...geometry.map((g) => round(g.perRoad[c])),
        ]),
        [
          'fork-lanes outside 2 m',
          'road',
          `${BARS.forkPer1000} bar (worst German ${round(bars.worst.forkPer1000)})`,
          ...geometry.map((g) => `${round(g.forkPer1000)} (${g.forkRoads})`),
        ],
      ],
    ),
  ].join('\n');
}

/** The table over every row in `out` (and rule 6's imports there), written to `out/table.md`;
 * `failed` when any source fails any rule or did not run one it should have. */
export function writeTable(out: string): { text: string; failed: boolean } {
  const files = readdirSync(out);
  const read = <T>(f: string) => JSON.parse(readFileSync(join(out, f), 'utf8')) as T;
  const rows = files
    .filter((f) => /-s\d+\.json$/.test(f))
    .map((f) => read<GcRow>(f))
    .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : a.seed - b.seed));
  const yard: Yardstick = {
    freiburgS: existsSync(join(out, 'freiburg-import.json'))
      ? read<{ importS: number }>('freiburg-import.json').importS
      : null,
    imports: Object.fromEntries(
      files
        .filter((f) => /^import-.*\.json$/.test(f))
        .map((f) => read<DefaultImport>(f))
        .map((x) => [x.source, x]),
    ),
  };
  const bars = readBars();
  const text = gcTable(rows, bars, yard);
  writeFileSync(join(out, 'table.md'), text);
  const { sources } = judge(rows, bars, yard);
  return { text, failed: Object.values(sources).some((v) => v.some(failing)) };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/gc-table.ts')) {
  if (!process.argv[2]) throw new Error('Usage: gc-table <out dir>');
  const { text, failed } = writeTable(process.argv[2]);
  console.info(text);
  if (failed) process.exitCode = 1;
}
