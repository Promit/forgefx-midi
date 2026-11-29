/**
 * Layouts report (`scripts/layouts-report.ts`) — one end-to-end case on the
 * committed data: the FM3 Amp block at firmware 12.00 with the type-0 model and
 * the `DISTORT_EQTYPE=0` page alternatives. It checks that the report selects
 * the same pages the server serves, resolves their source geometry and renders
 * both outputs (markdown with one occurrence table per page, one SVG per page).
 */
import { buildReport, controlsOf, pageSvg } from '../../scripts/layouts-report.js';
import { FM3_LAYOUTS } from '../../src/gen3/fm3/layouts.generated.js';
import { FM3_EDITOR_GEOMETRY } from '../../src/gen3/fm3/editorGeometry.generated.js';
import { resolvePageGeometry } from '../../src/editorGeometry.js';
import type { EditorLayoutPage } from '../../src/editorLayouts.js';

const fail = (msg: string): never => {
  throw new Error(`[scripts/layouts-report] ${msg}`);
};

const eq = (what: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${what}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
};

/** The markdown section of one page (from its `## n. Name` heading to the next). */
function section(markdown: string, name: string): string {
  const heading = new RegExp(`^## \\d+\\. ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm');
  const found = heading.exec(markdown) ?? fail(`markdown has no section for ${name}`);
  const start = found.index;
  const next = /\n## \d+\. /g;
  next.lastIndex = start + 1;
  const end = next.exec(markdown);
  return markdown.slice(start, end ? end.index : undefined);
}

const REPORT = buildReport({
  device: 'fm3',
  family: 'DISTORT',
  fw: '12.00',
  selectors: { DISTORT_TYPE: 0, DISTORT_EQTYPE: 0 },
  svg: true,
});

const cases: Array<[string, () => void]> = [
  ['the header reports the device, editor, family, firmware, selectors and pinned variant', () => {
    eq('device', [REPORT.device, REPORT.deviceLabel], ['fm3', 'FM3']);
    eq('editor', [REPORT.editor, REPORT.editorVersion], ['FM3-Edit', '1.07.15']);
    eq('family', [REPORT.family, REPORT.editorName], ['DISTORT', 'Amp']);
    eq('revision', REPORT.revision, FM3_LAYOUTS.DISTORT?.revision);
    eq('firmware', [REPORT.requestedFw, REPORT.fw], [12000, 12000]);
    eq('variant', [REPORT.variant.name, REPORT.variant.value, REPORT.variant.pinned], ['Amp GTE 8.00', null, true]);
    eq('selectors', REPORT.selectors, [['DISTORT_EQTYPE', 0], ['DISTORT_TYPE', 0]]);
  }],
  ['ten pages in source (tab) order', () => {
    eq('page count', REPORT.pages.length, 10);
    eq('page names', REPORT.pages.map((p) => p.name), [
      'Authentic', 'Ideal', 'Preamp', 'Power Amp', 'Pwr Tubes + CF',
      'Power Supply', 'Speaker', 'Input EQ', 'Output EQ', 'Dynamics',
    ]);
  }],
  ['every page carries its resolved geometry', () => {
    for (const page of REPORT.pages) {
      const geometry = page.geometry ?? fail(`${page.name}: no geometry`);
      if (geometry.status !== 'complete') fail(`${page.name}: status ${geometry.status}`);
    }
    eq('Ideal canvas', REPORT.pages[1]!.geometry!.canvas, FM3_EDITOR_GEOMETRY.canvas);
  }],
  ['the Ideal Boost knob keeps its source rect', () => {
    const ideal = REPORT.pages.find((p) => p.name === 'Ideal') ?? fail('no Ideal page');
    const boost = controlsOf(ideal).find((c) => c.paramName === 'DISTORT_BOOST') ?? fail('no DISTORT_BOOST');
    eq('boost rect', boost.geo?.rect, { x: 305, y: 162, w: 83, h: 55 });
  }],
  ['the markdown has one occurrence table per page, the Ideal one included', () => {
    const header = '| oid | label | paramName | rawWidget | placement | rect | how | region | issue |';
    eq('table headers', REPORT.markdown.split(header).length - 1, REPORT.pages.length);
    const ideal = section(REPORT.markdown, 'Ideal');
    if (!ideal.includes(header)) fail('the Ideal section has no occurrence table');
    if (!ideal.includes('DISTORT_BOOST')) fail('the Ideal table has no Boost row');
    if (!ideal.includes('305,162,83,55')) fail('the Ideal table has no Boost rect');
    const speaker = section(REPORT.markdown, 'Speaker');
    if (!speaker.includes('DISTORT_SPKRMODEL')) fail('the Speaker table has no speaker-model row');
  }],
  ['--svg renders one SVG per page', () => {
    eq('svg count', REPORT.svgs.length, 10);
    for (const { id, svg } of REPORT.svgs) {
      if (!id) fail('an SVG has no file stem');
      if (!svg.includes('<rect')) fail(`${id}: no <rect>`);
      if (!svg.includes('<svg')) fail(`${id}: no <svg>`);
    }
    eq('unique file stems', new Set(REPORT.svgs.map((s) => s.id)).size, 10);
  }],
  ['the SVG draws the canvas, the regions and every occurrence rect', () => {
    const page: EditorLayoutPage = REPORT.pages.find((p) => p.name === 'Ideal') ?? fail('no Ideal page');
    const svg = pageSvg(page);
    if (!svg.includes('parameters')) fail('no parameters region label');
    if (!svg.includes('mixer')) fail('no mixer region label');
    const rects = controlsOf(page).filter((c) => c.geo?.rect != null).length;
    const drawn = svg.split('<rect ').length - 1;
    // canvas + parameters box + mixer box + divider + one rect per occurrence
    eq('rect count', drawn, rects + 4);
  }],
  ['the SVG marks side rects dashed and issue rects highlighted', () => {
    // CABINET Align: the zoom switch is a side occurrence (no issue).
    const cabinet = buildReport({ device: 'fm3', family: 'CABINET', fw: '12.00', selectors: { CABINET_MODE: 0 }, svg: true });
    const align = cabinet.pages.find((p) => p.name === 'Align') ?? fail('no CABINET Align page');
    const zoom = controlsOf(align).find((c) => c.paramName === 'CABINET_ZOOM') ?? fail('no CABINET_ZOOM');
    if (zoom.geo?.region !== 'side') fail('CABINET_ZOOM is not a side occurrence');
    if (!pageSvg(align).includes('stroke-dasharray="4 3"')) fail('no dashed side rect');
    // PEQ band buttons sit past the canvas bottom: they carry outside-canvas and get the highlight fill.
    const peqPage = (FM3_LAYOUTS.PEQ?.variants[0]?.pages ?? []).find((p) => p.name === 'PEQ') ?? fail('no PEQ page');
    const resolved = resolvePageGeometry(peqPage, FM3_EDITOR_GEOMETRY);
    if (!resolved.geometry!.issues.some((i) => i.issue === 'outside-canvas')) fail('PEQ has no outside-canvas issue');
    if (!pageSvg(resolved).includes('tomato')) fail('no issue highlight');
  }],
  ['a family without a selection fails loudly', () => {
    let message = '';
    try {
      buildReport({ device: 'fm3', family: 'NO_SUCH_FAMILY' });
    } catch (e) {
      message = (e as Error).message;
    }
    if (!message.includes('NO_SUCH_FAMILY')) fail(`unexpected error: ${message}`);
  }],
];

export const LAYOUTS_REPORT_CASE_COUNT = cases.length;

export function runLayoutsReportTests(): void {
  for (const [name, run] of cases) {
    try {
      run();
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`);
    }
  }
}
